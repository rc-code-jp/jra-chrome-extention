// 監視の進行状況と結果をタブごとに保存する。ブラウザ再起動後は再開しない。
const storage = chrome.storage.session;
const unknownResult = "クリック結果を確認できません。再試行せず、画面を手動で確認してください。";

function starting(eventId) {
  return {
    phase: "starting", id: crypto.randomUUID(), eventId, token: crypto.randomUUID(),
    message: "監視を開始するため、対象ページを更新します。"
  };
}

function checking({ id, eventId }, documentId) {
  return {
    phase: "checking", id, eventId, documentId, token: crypto.randomUUID(),
    message: "発売スケジュールを確認中です。"
  };
}

async function save(tabId, state) {
  if (isMonitoring(state)) state.expiresAt = Date.now() + MONITOR_TIMEOUT_MS;
  await storage.set({ [tabId]: state });
  await updateBadge(tabId, state);
}

async function updateBadge(tabId, state) {
  const text = isMonitoring(state) ? "ON" : state.phase === "stopped" ? "" :
    ["done", "amountClicked"].includes(state.phase) ? "済" : "!";
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

async function clearTab(tabId) {
  await storage.remove(String(tabId));
  await chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
}

async function fail(tabId, message) {
  const previous = (await storage.get(String(tabId)))[tabId];
  await save(tabId, { id: crypto.randomUUID(), phase: "error", message });
  if (isMonitoring(previous)) {
    chrome.tabs.sendMessage(tabId, { type: "cancel", id: previous.id }).catch(() => {});
  }
}

function sendPageAlert(tabId, alert) {
  // クリック直後の遷移で宛先が消えても、同じタブの次のページには ready で渡す。
  chrome.tabs.sendMessage(tabId, { type: "pageAlert", alert }, { frameId: 0 }).catch(() => {});
}

function dismissPageAlert(tabId, id) {
  chrome.tabs.sendMessage(tabId, { type: "dismissAlert", id }).catch(() => {});
}

// 監視ごとに受付の結果だけを通知する。以後の進捗や席数選択の結果はポップアップに残す。
async function finish(tabId, id, phase, message, seat) {
  const title = "残席監視を終了しました";
  const alertId = `${id}-entry`;
  const pageAlert = phase === "done"
    ? { id: alertId, title: "残席発売をクリックしました", message: "指定席の確保状況はサイトでご確認ください。" }
    : { id: alertId, title, message };
  const state = { id, phase, message, pageAlert };
  if (seat) state.seat = seat;
  // 通知中にワーカーが終了しても、復旧時に同じ監視を再通知しない。
  await storage.set({ [tabId]: state });
  sendPageAlert(tabId, pageAlert);
  const [, { error }] = await Promise.all([
    updateBadge(tabId, state),
    sendTicketNotification(alertId, title, message)
  ]);
  if (error) {
    await storage.set({ [tabId]: { ...state, notificationErrors: [`【受付時】${error}`] } });
  }
}

function leaveSeat(tabId, state) {
  // 「1席」の送信後は通常の画面遷移でも一覧を離れる。確保の成否は判定しない。
  if (state.seat.step === "result") return endSeat(tabId, state);
  return cancelSeat(tabId, state, "座席一覧が再読み込みされたか、別の画面に移動しました。");
}

function endSeat(tabId, state) {
  if (state.seat?.step === "amount" || state.seat?.step === "result") {
    chrome.tabs.sendMessage(tabId, { type: "cancelAmount" }, { documentId: state.seat.documentId }).catch(() => {});
  }
  return save(tabId, { ...state, seat: null });
}

function cancelSeat(tabId, state, reason) {
  if (reason) {
    console.warn("[JRA 1席] ワーカー", reason);
    return endSeat(tabId, { ...state, phase: "amountFailed", message: reason });
  }
  const message = state.seat?.step === "result"
    ? "「1席」クリック後の再試行を中止しました。確保状況はサイトで確認してください。"
    : state.seat?.step === "amount"
    ? "席数の自動選択を中止しました。席数は手動で選んでください。"
    : state.message + " おまかせ席選択を中止しました。";
  return endSeat(tabId, { ...state, message });
}

// ワーカーが処理途中で終了しても、次のメッセージで状態を照合する。
// タイムアウトした操作を自動再開したり、クリックを再送したりしない。
async function snapshot() {
  const states = await storage.get(null);
  for (const [key, state] of Object.entries(states)) {
    const tabId = Number(key);
    if (state.seat?.step === "result" && state.seat.expiresAt <= Date.now()) {
      await endSeat(tabId, { ...state, phase: "unknown",
        message: "「1席」の送信後に待機期限が切れました。再試行せず、確保状況をサイトで確認してください。" });
    } else if (state.seat && state.seat.expiresAt <= Date.now()) {
      const reason = state.seat.siteBusy
        ? "サイトの処理待ちのまま「1席」の選択期限が切れました。"
        : state.seat.step === "amount"
        ? "待機時間内に「1席」を選択できる状態になりませんでした。"
        : "待機時間内に座席一覧を確認できませんでした。";
      await cancelSeat(tabId, state, reason);
    } else if (state.phase === "clicking") {
      // 通常は同じキュー内で結果まで保存される。送信途中で終了した場合だけここに来る。
      await finish(tabId, state.id, "unknown", unknownResult);
    } else if (isMonitoring(state) && state.expiresAt <= Date.now()) {
      await fail(tabId, "監視の応答が途切れたため停止しました。画面を確認してください。");
    } else {
      continue;
    }
    states[key] = (await storage.get(key))[key];
  }
  return states;
}
