// 座席一覧の操作許可を管理する。初回も再試行もワーカーの同じキューで処理する。
function sameSeatTab(tab, sender) {
  return tab?.url === sender.url && !tab.pendingUrl && !tab.discarded;
}

async function openSeatOnce(tabId, state, sender, message) {
  const seat = state.seat;
  const retry = seat.step === "result";
  // 初回の遷移または前回のエラーに対する操作許可を、送信前に消費する。
  await save(tabId, { ...state, seat: null });
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (interrupted(state.id)) return cancelSeat(tabId, state);
  const allowed = retry ? canRetrySeat(seat, sender, message.token, Date.now())
    : canOpenSeat(seat, sender, message.navigate, Date.now());
  if (!allowed || !sameSeatTab(tab, sender)) {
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
  return !interrupted(state.id) && sameSeatTab(tab, sender) && Date.now() < state.seat.expiresAt;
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

async function handleSeatReport(tabId, state, sender, message) {
  const { seat } = state;
  const { type, token } = message;
  const now = Date.now();
  const retry = canRetrySeat(seat, sender, token, now);
  if (!retry && !canSelectAmount(seat, sender, token, now)) return;
  if (type === "amountCancel") return cancelSeat(tabId, state, message.reason);
  // 結果待ちの許可では、同じ「1席」を再送できない。
  if (retry) {
    if (type === "retrySeat") return openSeatOnce(tabId, state, sender, message);
    return;
  }
  if (type === "amountReady") return selectAmountOnce(tabId, state, sender, message.requestId);
  if (type === "siteBusy" && !seat.siteBusy && await canContinueSeat(tabId, state, sender)) {
    return waitForSite(tabId, state);
  }
  if (type === "noticeWaiting" && !seat.noticeWaiting && await canContinueSeat(tabId, state, sender)) {
    return save(tabId, {
      ...state, seat: { ...seat, noticeWaiting: true, siteBusy: false },
      message: `「${seat.name}」の注意事項が閉じていません。内容を確認し、「次へ進む」を押してください。`
    });
  }
}
