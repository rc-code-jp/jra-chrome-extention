// 監視の進行状況はタブ単位。クリック後の保護だけはタブ消失・再起動をまたいで保持する。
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
  const text = isMonitoring(state) ? "ON" : ["done", "amountClicked"].includes(state.phase) ? "済" : "!";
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

async function saveAndNotify(tabId, state, step) {
  const titles = {
    entry: "残席監視を終了しました",
    reminder: "座席選択の注意事項を確認してください",
    amount: state.phase === "amountFailed" ? "「1席」を選択できませんでした" : "席数選択の結果"
  };
  const id = `${state.id}-${step}`;
  if (step === "entry" && state.phase === "done") {
    state.pageAlert = { id, title: "残席発売をクリックしました", message: "指定席の確保状況はサイトでご確認ください。" };
  } else if (step === "reminder") {
    state.pageAlert = { id, title: "注意事項が閉じていません", message: `「${state.seat.name}」の注意事項を確認し、「次へ進む」を押してください。` };
  } else if (state.phase === "amountClicked") {
    state.pageAlert = { id, title: "「1席」をクリックしました", message: "この先の申込・購入は手動で進めてください。" };
  } else {
    state.pageAlert = { id, title: titles[step], message: state.message };
  }
  sendPageAlert(tabId, state.pageAlert);
  // バッジの更新を待たずに通知を開始し、画面通知と再生依頼の結果まで確認する。
  const [, { error }] = await Promise.all([
    save(tabId, state),
    sendTicketNotification(id, titles[step], state.message)
  ]);
  if (error) {
    // 座席一覧へすぐ遷移しても、受付時の通知エラーをポップアップで確認できるようにする。
    const stage = { entry: "受付時", reminder: "確認待ち", amount: "席数選択時" }[step];
    const notificationErrors = [...(state.notificationErrors ?? []), `【${stage}】${error}`];
    await storage.set({ [tabId]: { ...state, notificationErrors } });
  }
}

async function finish(tabId, id, phase, message, seat) {
  const state = { id, phase, message };
  if (seat) state.seat = seat;
  await saveAndNotify(tabId, state, "entry");
}

function cancelSeat(tabId, state, reason) {
  const selectingAmount = state.seat?.step === "amount";
  if (selectingAmount) {
    // 確認を中止した後のページに「次へ進む」の案内を持ち越さない。
    const reminderId = state.seat.reminded && state.pageAlert?.id;
    if (reminderId) state.pageAlert = null;
    chrome.tabs.sendMessage(tabId, { type: "cancelAmount", reminderId }, { documentId: state.seat.documentId }).catch(() => {});
  }
  // 自動選択の失敗時だけ理由を通知する。利用者が中止したときは通知しない。
  if (reason) {
    return saveAndNotify(tabId, { ...state, seat: null, phase: "amountFailed", message: reason }, "amount");
  }
  const message = selectingAmount
    ? "注意事項の確認と席数選択の自動操作を中止しました。以降は手動で操作してください。"
    : state.message + " おまかせ席選択を中止しました。";
  return save(tabId, { ...state, seat: null, message });
}

// ワーカーが処理途中で終了しても、次のメッセージで状態を照合する。
// タイムアウトした操作を自動再開したり、クリックを再送したりしない。
async function snapshot() {
  const [states, { manualGuard }] = await Promise.all([
    storage.get(null), chrome.storage.local.get("manualGuard")
  ]);
  for (const [key, state] of Object.entries(states)) {
    const tabId = Number(key);
    if (state.seat && state.seat.expiresAt <= Date.now()) {
      const reason = state.seat.step === "amount"
        ? "待機時間内に「1席」を選択できる状態になりませんでした。"
        : "待機時間内に座席一覧を確認できませんでした。";
      await cancelSeat(tabId, state, reason);
    } else if (!isMonitoring(state)) {
      continue;
    } else if (manualGuard === state.id) {
      await finish(tabId, state.id, "unknown", unknownResult);
    } else if (state.expiresAt <= Date.now()) {
      await fail(tabId, "監視の応答が途切れたため停止しました。画面を確認してください。");
    } else {
      continue;
    }
    states[key] = (await storage.get(key))[key];
  }
  return { states, manualGuard };
}
