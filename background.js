importScripts("settings.js");

// 開始、停止、再読み込み、クリック許可を直列化する。状態のキーはタブID。
const storage = chrome.storage.session;
let queue = Promise.resolve();
function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch(error => console.error("残席監視の処理に失敗しました", error));
  return result;
}

async function save(tabId, state) {
  await storage.set({ [tabId]: state });
  const text = isMonitoring(state) ? "ON" : state.phase === "done" ? "済" : "!";
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

function fail(tabId, message) {
  return save(tabId, { phase: "error", message });
}

function checking() {
  return { phase: "checking", token: crypto.randomUUID(), message: "発売スケジュールを確認中です。" };
}

async function control({ type, tabId }) {
  const states = await storage.get(null);
  const state = states[tabId];
  if (type === "stop" || type === "reset") {
    // クリック直後に届いた古い停止要求で、次画面の保護を解除しない。
    if (!state || state.phase === "locked" || (type === "stop") !== isMonitoring(state)) {
      return { error: "監視状態が変わりました。表示を確認してください。" };
    }
    await storage.remove(String(tabId));
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.tabs.sendMessage(tabId, { type: "cancel" }).catch(() => {});
    return { ok: true };
  }

  const tab = await chrome.tabs.get(tabId);
  if (type !== "start" || tab.url !== TARGET_URL || tab.status !== "complete" || !tab.active) {
    return { error: "対象ページを開き、読み込み後に開始してください。" };
  }
  if (state?.phase === "done") {
    return { error: "クリック済みです。再開する場合は、先に手動操作モードを解除してください。" };
  }
  if (Object.values(states).some(isMonitoring) || state?.phase === "locked") {
    return { error: "すでに監視中、またはクリック処理中です。" };
  }

  const next = checking();
  await save(tabId, next);
  const response = await chrome.tabs.sendMessage(tabId, { type: "start", token: next.token })
    .catch(() => null);
  if (!response?.ok) await fail(tabId, "対象ページを再読み込みしてから開始してください。");
  return { ok: true };
}

async function clickOnce(tabId, documentId, token) {
  // 先に監視を終了する。応答が失われても同じクリックを再送しない。
  await save(tabId, { phase: "locked", message: "クリック結果を確認中です。自動再試行はしません。" });
  const result = await chrome.tabs.sendMessage(tabId, { type: "click", token }, { documentId })
    .catch(() => null);
  if (!result?.clicked) {
    return fail(tabId, result?.error || "クリック結果を確認できません。画面を確認してください。");
  }

  const message = "指定席の「残席発売」を1回クリックしました。以降は手動で操作してください。";
  // Chrome 106～115 でも通知の成否を受け取れるようにコールバックを使う。
  const notified = await new Promise(resolve => {
    chrome.notifications.create({
      type: "basic",
      iconUrl: chrome.runtime.getURL("ticket.png"),
      title: "JRAチケット｜残席監視を終了しました",
      message
    }, () => resolve(!chrome.runtime.lastError));
  }).catch(() => false);
  await save(tabId, {
    phase: "done",
    message: notified ? message : "クリック済みです。通知に失敗しました。以降は手動で操作してください。"
  });
}

async function handle(message, sender) {
  if (sender.url === chrome.runtime.getURL("popup.html")) return control(message);
  if (!sender.tab || sender.frameId !== 0 || !sender.documentId) return;
  const { id: tabId, openerTabId } = sender.tab;
  const states = await storage.get(null);
  const state = states[tabId];

  if (message.type === "ready") {
    // 別タブが開かれた場合も、監視元からの遷移先では確認操作を抑止する。
    if (!state && states[openerTabId]?.phase === "done") {
      await save(tabId, { phase: "manual", message: "監視タブから開いたため手動操作にしています。" });
      return { manual: true };
    }
    if (!isMonitoring(state)) return { manual: !!state };
    if (state.phase !== "reloading" || !message.reload || sender.url !== TARGET_URL) {
      await fail(tabId, "監視による更新以外の画面遷移を検出しました。");
      return { manual: true };
    }
    const next = checking();
    await save(tabId, next);
    return { manual: true, token: next.token };
  }

  if (!isMonitoring(state) || state.token !== message.token) return;
  if (state.phase === "reloading" && message.type !== "error") return;
  const tab = await chrome.tabs.get(tabId);
  if (sender.url !== TARGET_URL || tab.url !== TARGET_URL || tab.pendingUrl) {
    return fail(tabId, "対象ページから移動しました。");
  }
  switch (message.type) {
    case "error":
      return fail(tabId, message.reason);
    case "wait":
      await save(tabId, { ...state, phase: "waiting", message: message.reason });
      return { ok: true };
    case "reload":
      if (state.phase !== "waiting") return;
      await save(tabId, { ...state, phase: "reloading", message: "対象ページを更新中です。" });
      return { ok: true };
    case "found":
      return clickOnce(tabId, sender.documentId, state.token);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  enqueue(() => handle(message, sender)).then(respond, () => respond({ error: "監視状態を確認できません。" }));
  return true;
});

// ログイン先など、コンテンツスクリプトが入らないページへの遷移も扱う。
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if ((!change.url && change.status !== "complete") || tab.url === TARGET_URL) return;
  enqueue(async () => {
    const state = (await storage.get(String(tabId)))[tabId];
    if (isMonitoring(state)) await fail(tabId, "対象ページを離れました。ログイン状態を確認してください。");
  });
});

chrome.tabs.onRemoved.addListener(tabId => enqueue(() => storage.remove(String(tabId))));
