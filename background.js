importScripts("settings.js", "policy.js", "notifications.js", "monitor-state.js", "seat-submit.js");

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

async function openSeatOnce(tabId, state, sender, message) {
  const seat = state.seat;
  const retry = seat.step === "result";
  // 初回の遷移または前回のエラーに対する操作許可を、送信前に消費する。
  const consumed = { ...state, seat: null };
  await save(tabId, consumed);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (interrupted(state.id)) return cancelSeat(tabId, state);
  const allowed = retry ? canRetrySeat(seat, sender, message.token, Date.now())
    : canOpenSeat(seat, sender, message.navigate, Date.now());
  if (!allowed || tab?.url !== sender.url || tab.pendingUrl || tab.discarded) {
    return cancelSeat(tabId, state, "受付に対応する座席一覧への移動を確認できませんでした。");
  }
  const amount = {
    step: "amount", eventId: seat.eventId, reception: seat.reception, documentId: sender.documentId,
    token: crypto.randomUUID(), expiresAt: retry ? seat.expiresAt : Date.now() + SEAT_AMOUNT_TIMEOUT_MS
  };
  const result = await sendToTab(tabId, {
    type: "openSeat", amount,
    seat: { ...seat, expiresAt: Math.min(seat.expiresAt, Date.now() + CLICK_TIMEOUT_MS) }
  }, sender.documentId);
  if (result?.clicked && result.waiting) {
    const next = { ...state, phase: "done", seat: { ...amount, name: result.name } };
    if (interrupted(state.id)) return cancelSeat(tabId, next);
    const prefix = retry ? "購入できなかったため、空席を再確認しました。" : state.message;
    await save(tabId, { ...next, message: prefix + ` 「${result.name}」を開きました。注意事項を自動で確認し、「1席」を待ちます。` });
    return { ok: true };
  }
  const outcome = result?.clicked
    ? `「${result.name}」の席数選択画面が開いたことを確認できませんでした。`
    : result?.error || "おまかせ席選択の結果を確認できません。再試行しません。";
  return cancelSeat(tabId, state, outcome);
}

async function canContinueSeat(tabId, state, sender) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return !interrupted(state.id) && tab?.url === sender.url && !tab.pendingUrl && !tab.discarded &&
    Date.now() < state.seat.expiresAt;
}

async function waitForSite(tabId, state) {
  const message = "サイトの処理が完了するまで「1席」のクリックを待っています。";
  if (!state.seat.siteBusy) console.info("[JRA 1席] ワーカー", message);
  const seat = { ...state.seat, noticeWaiting: false, siteBusy: true };
  await storage.set({ [tabId]: { ...state, seat, message } });
  return { busy: true };
}

async function selectAmountOnce(tabId, state, sender, requestId) {
  const seat = state.seat;
  const prefix = "[JRA 1席] ワーカー";
  const unknown = "「1席」の実行結果が届きませんでした。自動で再送しません。";
  // 遷移で応答が失われても再度送信しない。
  const consumed = { ...state, seat: null, phase: "unknown", message: unknown };
  await storage.set({ [tabId]: consumed });
  async function abort() {
    const reason = interrupted(state.id) ? undefined : "座席一覧から移動したか、選択期限が切れました。";
    await cancelSeat(tabId, state, reason);
    return { error: reason || "席数の自動選択を中止しました。" };
  }
  if (!await canContinueSeat(tabId, state, sender)) return abort();

  let result;
  try {
    const results = await withClickTimeout(() => chrome.scripting.executeScript({
      target: { tabId, documentIds: [seat.documentId] },
      world: "MAIN",
      func: submitOneSeat,
      args: [requestId, Math.min(seat.expiresAt, Date.now() + CLICK_TIMEOUT_MS)]
    }));
    result = results === null ? { outcome: "timeout" } : results?.[0]?.result;
  } catch (error) {
    // 例外の本文にはURLなどが含まれることがあるため、分類だけを記録する。
    const denied = /permission|cannot access|not allowed/i.test(error?.message);
    result = denied ? { error: "座席一覧でのスクリプト実行が許可されていません。" } : { outcome: "execution-error" };
  }
  if (result?.error) {
    await cancelSeat(tabId, state, result.error);
    return { error: result.error };
  }
  // クリック処理に入っていないことが明確な場合に限り、同じ席・同じ期限で待機に戻す。
  if (result?.busy === true && !result.started && !result.outcome && !result.clicked) {
    if (!await canContinueSeat(tabId, state, sender)) return abort();
    return waitForSite(tabId, state);
  }
  if (["request", "progress"].includes(result?.started)) {
    const message = `「${seat.name}」の「1席」をクリックし、サイトの処理開始を確認しました。申込・購入は手動で進めてください。`;
    // 同じ許可での再送は認めず、対象エラーを閉じた報告と中止だけを受け付ける。
    const waiting = { ...seat, step: "result", noticeWaiting: false, siteBusy: false };
    await save(tabId, { ...consumed, seat: waiting, phase: "amountClicked", message });
    console.info(prefix, "「1席」の処理開始を記録しました。", result.started);
    return { started: result.started, message };
  }
  const reason = {
    "execution-error": "座席一覧でのスクリプト実行中にエラーが発生しました。",
    timeout: "座席一覧でのスクリプト実行結果が時間内に届きませんでした。",
    "click-error": "「1席」のクリック中にエラーが発生しました。",
    "no-event": "「1席」のクリック処理を呼び出しましたが、クリックイベントを確認できませんでした。",
    prevented: "「1席」のクリック後にリンクの既定の動作が取り消されました。",
    "no-request": "「1席」のクリックを確認しましたが、2秒以内に送信開始を確認できませんでした。"
  }[result?.outcome];
  const message = reason ? reason + "自動で再送しません。" : unknown;
  console.warn(prefix, message);
  await save(tabId, { ...consumed, message });
  return { message };
}

async function handle(message, sender, popup) {
  if (!popup && (!sender.tab || sender.frameId !== 0 || !sender.documentId)) return;
  const states = await snapshot();
  if (popup) return control(message, states);

  const tabId = sender.tab.id;
  const state = states[tabId];
  if (message.type === "logout") {
    for (const [key, item] of Object.entries(states)) {
      if (isMonitoring(item)) await fail(Number(key), "ログアウト操作を検出したため停止しました。");
      if (item.pageAlert) dismissPageAlert(Number(key), item.pageAlert.id);
      if (item.seat) {
        await cancelSeat(Number(key), { ...item, pageAlert: null });
      } else if (item.pageAlert) {
        await storage.set({ [key]: { ...item, pageAlert: null } });
      }
    }
    return;
  }
  if (message.type === "dismissAlert" && state?.pageAlert && state.pageAlert.id === message.id) {
    await storage.set({ [tabId]: { ...state, pageAlert: null } });
    return { ok: true };
  }

  const seat = state?.seat;
  if (message.type === "ready") {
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

  if (canRetrySeat(seat, sender, message.token, Date.now())) {
    if (message.type === "amountCancel") return cancelSeat(tabId, state, message.reason);
    if (message.type === "retrySeat") return openSeatOnce(tabId, state, sender, message);
    return;
  }

  if (canSelectAmount(seat, sender, message.token, Date.now())) {
    if (message.type === "noticeWaiting" && !seat.noticeWaiting && await canContinueSeat(tabId, state, sender)) {
      await save(tabId, {
        ...state, seat: { ...seat, noticeWaiting: true, siteBusy: false },
        message: `「${seat.name}」の注意事項が閉じていません。内容を確認し、「次へ進む」を押してください。`
      });
    }
    if (message.type === "siteBusy" && !seat.siteBusy && await canContinueSeat(tabId, state, sender)) {
      return waitForSite(tabId, state);
    }
    if (message.type === "amountCancel") await cancelSeat(tabId, state, message.reason);
    if (message.type === "amountReady") return selectAmountOnce(tabId, state, sender, message.requestId);
    return;
  }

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
