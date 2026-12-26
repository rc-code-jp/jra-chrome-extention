importScripts("settings.js", "policy.js", "notifications.js", "monitor-state.js", "seat-submit.js", "seat-worker.js");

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

async function withClickTimeout(run) {
  let timer;
  try {
    return await Promise.race([
      run(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), CLICK_TIMEOUT_MS); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function sendToTab(tabId, message, documentId) {
  return withClickTimeout(() => chrome.tabs.sendMessage(tabId, message, documentId ? { documentId } : {}))
    .catch(() => null);
}

async function control({ type, tabId, id, eventId }, states) {
  const running = Object.values(states).find(isMonitoring);
  // 座席選択は別タブからも中止できる。終了後は表示中のタブの結果だけを返す。
  const pending = Object.entries(states).find(([, item]) => item.seat);
  const state = pending?.[1] ?? states[tabId];
  if (type === "status") {
    return { state, elsewhere: !!running && running !== state };
  }

  // 古いポップアップから別の監視を操作させない。
  if ((id ?? null) !== (state?.id ?? null)) {
    return { error: "状態が変わりました。表示を確認してください。" };
  }
  if (type === "stop") {
    if (pending) {
      await cancelSeat(Number(pending[0]), state);
      return { ok: true };
    }
    if (!isMonitoring(state)) return { error: "監視は終了しています。" };
    await clearTab(tabId);
    await sendToTab(tabId, { type: "cancel", id }, state.documentId);
    return { ok: true };
  }

  if (type !== "start") return { error: "操作を確認できません。" };
  if (running || pending) return { error: "監視または座席選択が進行中です。" };
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || !isTargetTab(tab, eventId)) {
    return { error: "イベント詳細ページを開き、読み込み後に開始してください。" };
  }

  const next = starting(eventId);
  // ページが開始を受け付けてから、前回の監視結果と通知を片付ける。
  const response = await sendToTab(tabId, { type: "start", ...next });
  if (!response?.ok) return { error: "対象ページを再読み込みしてから開始してください。" };
  await save(tabId, next);
  for (const [key, previous] of Object.entries(states)) {
    if (previous.pageAlert) dismissPageAlert(Number(key), previous.pageAlert.id);
    if (Number(key) !== tabId) await clearTab(Number(key));
  }
  return { ok: true };
}

async function clickOnce(tabId, documentId, state) {
  const { id, token, eventId } = state;
  // 送信前に監視トークンを消費する。途中でワーカーが終了しても再送しない。
  await storage.set({ [tabId]: { id, phase: "clicking" } });
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (interrupted(id)) {
    // まだ送信していないので、キューにある停止・ログアウト処理に元の監視を渡す。
    return storage.set({ [tabId]: state });
  }
  if (!isTargetTab(tab, eventId)) return fail(tabId, "クリック前にページが移動したため停止しました。");
  const result = await sendToTab(tabId, {
    type: "click", token, expiresAt: Date.now() + CLICK_TIMEOUT_MS
  }, documentId);
  if (result?.clicked) {
    // ページ遷移後もワーカーで、タブ側の検出・クリック時刻を確認できるようにする。
    if (Number.isFinite(result.foundAt) && Number.isFinite(result.clickedAt)) {
      console.info("[JRA 受付] ワーカー", "検出", formatLocalTime(result.foundAt),
        "クリック", formatLocalTime(result.clickedAt));
    }
    const reception = receptionFromUrl(result.href, eventId);
    const seat = reception && !interrupted(id) ? {
      step: "open", eventId, reception, sourceDocumentId: documentId, expiresAt: Date.now() + SEAT_TRANSITION_TIMEOUT_MS
    } : null;
    await finish(tabId, id, "done", "指定席の「残席発売」をクリックしました。", seat);
  } else if (result?.error) {
    await finish(tabId, id, "error", result.error);
  } else {
    await finish(tabId, id, "unknown", unknownResult);
  }
}

async function handleLogout(states) {
  for (const [key, item] of Object.entries(states)) {
    if (isMonitoring(item)) await fail(Number(key), "ログアウト操作を検出したため停止しました。");
    if (item.pageAlert) dismissPageAlert(Number(key), item.pageAlert.id);
    if (item.seat) {
      await cancelSeat(Number(key), { ...item, pageAlert: null });
    } else if (item.pageAlert) {
      await storage.set({ [key]: { ...item, pageAlert: null } });
    }
  }
}

async function handleReady(tabId, state, sender, message) {
  const seat = state?.seat;
  if (seat?.step === "open") {
    await openSeatOnce(tabId, state, sender, message);
  } else if (seat && seat.documentId !== sender.documentId) {
    await leaveSeat(tabId, state);
  }
  if (!isMonitoring(state)) return { ok: true, pageAlert: state?.pageAlert ?? undefined };
  if (interrupted(state.id)) return { ok: true };
  if (!canResume(state, sender, message.reload)) {
    await fail(tabId, "監視による更新以外の画面遷移を検出しました。");
    return { ok: true };
  }
  if (state.phase === "checking") return { ok: true, watch: state };
  const next = checking(state, sender.documentId);
  await save(tabId, next);
  return { ok: true, watch: next };
}

async function handleMonitorReport(tabId, state, sender, message) {
  if (!acceptsReport(state, message, sender.documentId) || interrupted(state.id)) return;
  if (message.type === "manual") {
    return finish(tabId, state.id, "stopped", "手動操作を検出し、自動クリックを取り消しました。");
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
      if (state.phase !== "starting" && state.phase !== "waiting") return;
      await save(tabId, { ...current, phase: "reloading", message: "対象ページを更新中です。" });
      return { ok: !interrupted(state.id) };
    case "found":
      return clickOnce(tabId, sender.documentId, state);
  }
}

async function handle(message, sender, popup) {
  if (!popup && (!sender.tab || sender.frameId !== 0 || !sender.documentId)) return;
  const states = await snapshot();
  if (popup) return control(message, states);
  if (message.type === "logout") return handleLogout(states);

  const tabId = sender.tab.id;
  const state = states[tabId];
  if (message.type === "dismissAlert" && state?.pageAlert && state.pageAlert.id === message.id) {
    await storage.set({ [tabId]: { ...state, pageAlert: null } });
    return { ok: true };
  }
  if (message.type === "ready") return handleReady(tabId, state, sender, message);
  if (state?.seat) return handleSeatReport(tabId, state, sender, message);
  return handleMonitorReport(tabId, state, sender, message);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const popup = sender.url === chrome.runtime.getURL("popup.html");
  // テスト通知は監視状態を読み書きせず、監視操作の順番にも影響させない。
  if (message.type === "testNotification") {
    if (!popup) return;
    const id = `test-notification-${crypto.randomUUID()}`;
    const title = "テスト通知";
    const body = "これは動作確認用のテスト通知です。";
    if (Number.isInteger(message.tabId)) {
      sendPageAlert(message.tabId, { id, title, message: body, test: true });
    }
    sendTicketNotification(id, title, body)
      .then(respond, () => respond({ error: "テスト通知を送信できませんでした。" }));
    return true;
  }
  if (message.type === "playNotificationSound") return;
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
    if (state?.seat && (change.discarded || !isSeatDestination(state.seat, tab.url))) {
      return leaveSeat(tabId, state);
    }
    if (!isMonitoring(state)) return;
    if (change.discarded || eventIdFromUrl(tab.url) !== state.eventId) {
      await fail(tabId, "対象ページを離れたか、タブが破棄されました。");
    }
  });
});

chrome.tabs.onReplaced.addListener((added, removed) => enqueue(async () => {
  const previous = (await storage.get(String(removed)))[removed];
  if (isMonitoring(previous) || previous?.seat) {
    await fail(added, "タブが置き換わったため、自動操作を停止しました。");
  }
  await storage.remove(String(removed));
}));
chrome.tabs.onRemoved.addListener(tabId => enqueue(() => storage.remove(String(tabId))));

// 旧バージョンが端末に残した識別子を更新時に削除する。
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "update") return chrome.storage.local.remove("manualGuard");
});
