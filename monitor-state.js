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
  await updateBadge(tabId, state);
}

async function updateBadge(tabId, state) {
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

async function saveSeatResult(tabId, state, seat) {
  // 受付の帯が残っているときだけ、表示を変えずに同じ受付の注意事項を確認できるようにする。
  if (!state.pageAlert) return save(tabId, state);
  const { eventId, reception } = seat;
  const pageAlert = { ...state.pageAlert, seat: { eventId, reception } };
  await save(tabId, { ...state, pageAlert });
  chrome.tabs.sendMessage(tabId, {
    type: "allowSeatNotice", id: pageAlert.id, seat: pageAlert.seat
  }, { frameId: 0 }).catch(() => {});
}

function cancelSeat(tabId, state, reason) {
  const selectingAmount = state.seat?.step === "amount";
  if (selectingAmount) {
    chrome.tabs.sendMessage(tabId, { type: "cancelAmount" }, { documentId: state.seat.documentId }).catch(() => {});
  }
  if (reason) {
    return saveSeatResult(tabId, { ...state, seat: null, phase: "amountFailed", message: reason }, state.seat);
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
