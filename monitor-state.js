// 監視の進行状況はタブ単位。クリック後の保護だけはタブ消失・再起動をまたいで保持する。
const storage = chrome.storage.session;
const unknownResult = "クリック結果を確認できません。再試行せず、画面を手動で確認してください。";

function checking(eventId, id = crypto.randomUUID(), documentId) {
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

function notify(tabId, state, step = "entry") {
  // 通知の応答を待って停止・別タブの初期化を遅らせない。古い通知で新しい状態を上書きしない。
  function failed(reason) {
    enqueue(async () => {
      const current = (await storage.get(String(tabId)))[tabId];
      if (current?.id === state.id && current.phase === state.phase) {
        await save(tabId, { ...current, message: current.message + " 通知に失敗しました。" + (reason || "") });
      }
    });
  }
  try {
    chrome.notifications.create(`${state.id}-${step}`, {
      type: "basic",
      silent: false,
      iconUrl: chrome.runtime.getURL("ticket.png"),
      title: step === "amount" ? "JRAチケット｜席数選択の結果" : "JRAチケット｜残席監視を終了しました",
      message: state.message
    }, () => {
      if (chrome.runtime.lastError) failed(chrome.runtime.lastError.message);
    });
  } catch (cause) {
    failed(cause.message);
  }
}

async function finish(tabId, id, phase, message, seat) {
  const state = { id, phase, message };
  if (seat) state.seat = seat;
  await save(tabId, state);
  notify(tabId, state);
}

function cancelSeat(tabId, state) {
  if (state.seat?.step === "amount") {
    chrome.tabs.sendMessage(tabId, { type: "cancelAmount" }, { documentId: state.seat.documentId }).catch(() => {});
    return save(tabId, { ...state, seat: null, message: "「1席」の自動クリックを中止しました。以降は手動で操作してください。" });
  }
  return save(tabId, { ...state, seat: null, message: state.message + " おまかせ席選択を中止しました。" });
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
      await cancelSeat(tabId, state);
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
