importScripts("settings.js", "policy.js", "monitor-state.js");

// 状態変更は直列化し、停止とログアウトはキュー待ちの間も最終判定で参照する。
let queue = Promise.resolve();
const stopping = new Set();
let logoutPending = 0;

function interrupted(id) {
  return stopping.has(id) || logoutPending > 0;
}

function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch(error => console.error("残席監視の処理に失敗しました", error));
  return result;
}

async function sendToTab(tabId, message, documentId) {
  let timer;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, message, documentId ? { documentId } : {}),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), CLICK_TIMEOUT_MS); })
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function control({ type, tabId, id, eventId }, { states, manualGuard }) {
  const state = states[tabId];
  const running = Object.values(states).find(isMonitoring);
  if (type === "status") {
    const owner = manualGuard && Object.values(states).find(item => item.id === manualGuard);
    const fallback = { id: manualGuard, phase: "manual", message: "残席監視後の手動操作モードです。" };
    return {
      state: manualGuard ? owner || fallback : state,
      protected: !!manualGuard, elsewhere: !!running && running !== state
    };
  }

  if (type === "reset" && manualGuard && id === manualGuard) {
    for (const [key, item] of Object.entries(states)) {
      if (item.id === id) await clearTab(Number(key));
    }
    await chrome.storage.local.remove("manualGuard");
    return { ok: true };
  }
  if (manualGuard || (id ?? null) !== (state?.id ?? null)) {
    return { error: "状態が変わりました。表示を確認してください。" };
  }
  if (type === "stop" || type === "reset") {
    if (!state || (type === "stop") !== isMonitoring(state)) {
      return { error: "状態が変わりました。表示を確認してください。" };
    }
    await clearTab(tabId);
    await sendToTab(tabId, { type: "cancel", id }, state.documentId);
    return { ok: true };
  }

  const tab = await chrome.tabs.get(tabId);
  if (type !== "start" || !tab.active || !isTargetTab(tab, eventId)) {
    return { error: "イベント詳細ページを開き、読み込み後に開始してください。" };
  }
  if (running || state) return { error: "監視中または手動操作中です。" };

  const next = checking(eventId);
  await save(tabId, next);
  const response = await sendToTab(tabId, { type: "start", ...next });
  if (!response?.ok) await fail(tabId, "対象ページを再読み込みしてから開始してください。");
  return { ok: true };
}

async function clickOnce(tabId, documentId, state) {
  const { id, token, eventId } = state;
  // 送信前に保護を永続化する。途中でワーカーが終了しても次回は結果不明として扱う。
  await chrome.storage.local.set({ manualGuard: id });
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (interrupted(id) || !isTargetTab(tab, eventId)) {
    await chrome.storage.local.remove("manualGuard");
    if (!interrupted(id)) await fail(tabId, "クリック前にページが移動したため停止しました。");
    return;
  }
  const result = await sendToTab(tabId, {
    type: "click", token, expiresAt: Date.now() + CLICK_TIMEOUT_MS
  }, documentId);
  if (result?.clicked) {
    await finish(tabId, id, "done", "指定席の「残席発売」を1回クリックしました。以降は手動で操作してください。");
  } else if (result?.error) {
    await finish(tabId, id, "error", result.error);
  } else {
    await finish(tabId, id, "unknown", unknownResult);
  }
}

async function handle(message, sender, popup) {
  if (!popup && (!sender.tab || sender.frameId !== 0 || !sender.documentId)) return;
  const context = await snapshot();
  if (popup) return control(message, context);

  const { id: tabId, openerTabId } = sender.tab;
  const { states, manualGuard } = context;
  const state = states[tabId];
  if (manualGuard) return { manual: true };
  if (message.type === "logout") {
    for (const [key, item] of Object.entries(states)) {
      if (isMonitoring(item)) await fail(Number(key), "ログアウト操作を検出したため停止しました。");
    }
    return;
  }
  if (message.type === "ready") {
    if (!state && states[openerTabId]) {
      await save(tabId, { id: crypto.randomUUID(), phase: "manual", message: "監視タブから開いたため手動操作にしています。" });
      return { manual: true };
    }
    if (!isMonitoring(state)) return { manual: !!state };
    if (interrupted(state.id)) return { manual: true };
    if (!canResume(state, sender, message.reload)) {
      await fail(tabId, "監視による更新以外の画面遷移を検出しました。");
      return { manual: true };
    }
    if (state.phase === "checking") return { manual: true, watch: state };
    const next = checking(state.eventId, state.id, sender.documentId);
    await save(tabId, next);
    return { manual: true, watch: next };
  }

  if (!acceptsReport(state, message, sender.documentId) || interrupted(state.id)) return;
  if (message.type === "manual") {
    await chrome.storage.local.set({ manualGuard: state.id });
    return finish(tabId, state.id, "manual", "手動操作を検出し、自動クリックを取り消しました。");
  }
  if (message.type === "error") return fail(tabId, message.reason);
  const tab = await chrome.tabs.get(tabId);
  if (eventIdFromUrl(sender.url) !== state.eventId || !isTargetTab(tab, state.eventId)) {
    return fail(tabId, "対象ページから移動したか、読み込み中です。");
  }
  const current = { ...state, documentId: sender.documentId };
  switch (message.type) {
    case "wait":
      await save(tabId, { ...current, phase: "waiting", message: message.reason });
      return { ok: !interrupted(state.id) };
    case "reload":
      if (state.phase !== "waiting") return;
      await save(tabId, { ...current, phase: "reloading", message: "対象ページを更新中です。" });
      return { ok: !interrupted(state.id) };
    case "found":
      return clickOnce(tabId, sender.documentId, state);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const popup = sender.url === chrome.runtime.getURL("popup.html");
  const stop = popup && message.type === "stop" && message.id;
  const logout = !popup && message.type === "logout" && sender.frameId === 0;
  if (stop) stopping.add(stop);
  if (logout) logoutPending++;
  enqueue(() => handle(message, sender, popup))
    .finally(() => {
      if (stop) stopping.delete(stop);
      if (logout) logoutPending--;
    })
    .then(respond, () => respond({ error: "監視状態を確認できません。" }));
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!change.url && change.status !== "complete" && !change.discarded) return;
  enqueue(async () => {
    const state = (await storage.get(String(tabId)))[tabId];
    if (!isMonitoring(state)) return;
    if (change.discarded || eventIdFromUrl(tab.url) !== state.eventId) {
      await fail(tabId, "対象ページを離れたか、タブが破棄されました。");
    }
  });
});

chrome.tabs.onReplaced.addListener((added, removed) => enqueue(async () => {
  const previous = (await storage.get(String(removed)))[removed];
  if (previous) {
    await fail(added, "タブが置き換わったため、手動操作にしています。");
    await storage.remove(String(removed));
  }
}));
chrome.tabs.onRemoved.addListener(tabId => enqueue(() => storage.remove(String(tabId))));
