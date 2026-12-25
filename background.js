importScripts("settings.js", "policy.js", "notifications.js", "monitor-state.js");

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

async function releaseManualGuard(states, guardId, newWatchTabId) {
  for (const [key, item] of Object.entries(states)) {
    if (item.id === guardId && Number(key) !== newWatchTabId) await clearTab(Number(key));
  }
  await chrome.storage.local.remove("manualGuard");
}

async function control({ type, tabId, id, eventId }, { states, manualGuard }) {
  const state = states[tabId];
  const running = Object.values(states).find(isMonitoring);
  const owner = manualGuard && Object.values(states).find(item => item.id === manualGuard);
  if (type === "status") {
    const fallback = { id: manualGuard, phase: "manual", message: "残席監視後の手動操作モードです。" };
    return {
      state: manualGuard ? owner || fallback : state,
      protected: !!manualGuard, elsewhere: !!running && running !== state
    };
  }

  // ポップアップを開いた後に別の操作が始まっていたら、その保護を解除しない。
  if ((id ?? null) !== (manualGuard ?? state?.id ?? null)) {
    return { error: "状態が変わりました。表示を確認してください。" };
  }
  if (type === "reset" && manualGuard && !owner?.seat) {
    await releaseManualGuard(states, manualGuard);
    return { ok: true };
  }
  if (type === "stop" && manualGuard) {
    const pending = Object.entries(states).find(([, item]) => item.id === id && item.seat);
    if (pending) {
      await cancelSeat(Number(pending[0]), pending[1]);
      return { ok: true };
    }
  }
  if (type === "stop" || type === "reset") {
    if (manualGuard || !state || (type === "stop") !== isMonitoring(state)) {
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
  if (running || Object.values(states).some(item => item.seat)) {
    return { error: "監視または座席選択が進行中です。" };
  }

  const next = starting(eventId);
  // ページが開始を受け付けるまでは手動操作の保護を維持する。
  // ページからの更新依頼は、この処理の完了後にキューで受け付ける。
  const response = await sendToTab(tabId, { type: "start", ...next });
  if (!response?.ok) return { error: "対象ページを再読み込みしてから開始してください。" };
  await save(tabId, next);
  if (manualGuard) await releaseManualGuard(states, manualGuard, tabId);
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

async function openSeatOnce(tabId, state, sender, navigate) {
  const seat = state.seat;
  // 次の文書に渡す前に権限を消費する。応答喪失や再読み込みでも再送しない。
  const consumed = { ...state, seat: null };
  await save(tabId, consumed);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (interrupted(state.id)) return cancelSeat(tabId, state);
  if (!canOpenSeat(seat, sender, navigate, Date.now()) ||
      tab?.url !== sender.url || tab.pendingUrl || tab.discarded) {
    return cancelSeat(tabId, state, "受付に対応する座席一覧への移動を確認できませんでした。");
  }
  const amount = {
    step: "amount", eventId: seat.eventId, reception: seat.reception, documentId: sender.documentId,
    token: crypto.randomUUID(), expiresAt: Date.now() + SEAT_AMOUNT_TIMEOUT_MS
  };
  const result = await sendToTab(tabId, {
    type: "openSeat", amount,
    seat: { ...seat, expiresAt: Math.min(seat.expiresAt, Date.now() + CLICK_TIMEOUT_MS) }
  }, sender.documentId);
  if (result?.clicked && result.waiting) {
    const next = { ...state, seat: { ...amount, name: result.name } };
    if (interrupted(state.id)) return cancelSeat(tabId, next);
    return save(tabId, { ...next, message: state.message + ` 「${result.name}」を開きました。注意事項を自動で確認し、「1席」を待ちます。` });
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

async function selectAmountOnce(tabId, state, sender) {
  const seat = state.seat;
  const unknown = "「1席」のクリック結果を確認できません。再試行せず、画面を確認してください。";
  // 遷移で応答が失われても再度送信しない。確認操作の保護は維持する。
  const consumed = { ...state, seat: null, phase: "unknown", message: unknown };
  await save(tabId, consumed);
  if (!await canContinueSeat(tabId, state, sender)) {
    return cancelSeat(tabId, state, interrupted(state.id) ? undefined : "座席一覧から移動したか、選択期限が切れました。");
  }
  const result = await sendToTab(tabId, {
    type: "clickAmount", token: seat.token,
    expiresAt: Math.min(seat.expiresAt, Date.now() + CLICK_TIMEOUT_MS)
  }, sender.documentId);
  if (result?.error) return cancelSeat(tabId, state, result.error);
  if (!result?.clicked) return;
  await saveSeatResult(tabId, {
    ...consumed, phase: "amountClicked",
    message: `「${seat.name}」の「1席」をクリックしました。申込・購入は手動で進めてください。`
  }, seat);
}

async function handle(message, sender, popup) {
  if (!popup && (!sender.tab || sender.frameId !== 0 || !sender.documentId)) return;
  const context = await snapshot();
  if (popup) return control(message, context);

  const { id: tabId, openerTabId } = sender.tab;
  const { states, manualGuard } = context;
  let state = states[tabId];
  if (message.type === "logout") {
    for (const [key, item] of Object.entries(states)) {
      if (isMonitoring(item)) await fail(Number(key), "ログアウト操作を検出したため停止しました。");
      if (item.seat) await cancelSeat(Number(key), item);
      if (item.pageAlert?.seat) {
        // 再ログインして同じ受付を開いても、前の通知で自動確認しない。
        await storage.set({ [key]: { ...item, pageAlert: null } });
        chrome.tabs.sendMessage(Number(key), { type: "dismissAlert", id: item.pageAlert.id }).catch(() => {});
      }
    }
    return;
  }
  if (manualGuard) {
    if (message.type === "dismissAlert" && state?.id === manualGuard && state.pageAlert && state.pageAlert.id === message.id) {
      await storage.set({ [tabId]: { ...state, pageAlert: null } });
      return { ok: true };
    }
    if (state?.seat && state.id === manualGuard) {
      const seat = state.seat;
      if (message.type === "ready" && seat.step === "open") {
        await openSeatOnce(tabId, state, sender, message.navigate);
      } else if (message.type === "ready" && seat.documentId !== sender.documentId) {
        await cancelSeat(tabId, state, "座席一覧が再読み込みされたか、別の画面に移動しました。");
      } else if (canSelectAmount(seat, sender, message.token, Date.now())) {
        if (message.type === "seatNotice") {
          return { ok: await canContinueSeat(tabId, state, sender) };
        }
        if (message.type === "noticeWaiting" && !seat.noticeWaiting && await canContinueSeat(tabId, state, sender)) {
          await save(tabId, {
            ...state, seat: { ...seat, noticeWaiting: true },
            message: `「${seat.name}」の注意事項が閉じていません。内容を確認し、「次へ進む」を押してください。`
          });
        }
        if (message.type === "amountCancel") await cancelSeat(tabId, state, message.reason);
        if (message.type === "amountReady") await selectAmountOnce(tabId, state, sender);
      }
      // 初期化中に席数選択が終わった場合も、同じ受付通知に確認対象を引き継ぐ。
      if (message.type === "ready") state = (await storage.get(String(tabId)))[tabId];
    }
    if (message.type === "ready" && state?.id === manualGuard && state.pageAlert) {
      return { manual: true, pageAlert: state.pageAlert };
    }
    return { manual: true };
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
    const next = checking(state, sender.documentId);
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
    case "notice":
      // 更新画面のお知らせの各操作直前にも停止・移動・ログアウトを確認する。
      return { ok: !interrupted(state.id) };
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
  const stop = popup && ["stop", "reset"].includes(message.type) && message.id;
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
      return cancelSeat(tabId, state, "座席一覧から移動したか、タブが破棄されました。");
    }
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
