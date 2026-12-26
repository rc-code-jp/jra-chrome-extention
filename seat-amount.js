// 自動で開いた行とモーダルを保持し、別の行や開き直した画面には引き継がない。
const seatAmount = (() => {
  const { only, normalize, label, visible, disabled, blocked, loggedIn, hitTest } = jraPage;
  const modalSelector = ":scope > .entry_modal > .modal_wrap > .modal_content";
  const noticeSelector = ':scope > [x-data="confirmPopup"] > .page_popup';
  const settling = "注意事項が閉じたため0.5秒待機します。";
  const unavailable = "指定された公演は購入することができません。";
  let pending;
  let timer;

  // 繰り返し確認する間は状態の変化だけを記録する。URLや操作許可の値は出力しない。
  function trace(target, message, warning = false) {
    if (target.lastLog === message) return;
    target.lastLog = message;
    const now = Date.now();
    const prefix = `[JRA 1席] ${formatLocalTime(now)} ${target.radioId} +${now - target.beganAt}ms`;
    if (warning) console.warn(prefix, message);
    else console.info(prefix, message);
  }

  function cancel() {
    clearTimeout(timer);
    pending = null;
  }

  function stop(reason) {
    if (!pending) return;
    trace(pending, reason || "手動操作を検出したため中止しました。", true);
    const { token } = pending.seat;
    cancel();
    extensionContext.send({ type: "amountCancel", token, reason }).catch(() => {});
  }

  function busy() {
    return !!document.querySelector("#mouse-cursor.page-wrapper") ||
      visible(document.querySelector('[role="status"] > .close-when-bfc'));
  }

  function sameSeat({ row, radio, radioId, button, name }) {
    return row.isConnected && radio.id === radioId && radio.checked && radio.closest("li") === row &&
      button.control === radio && only(document, "input.modal_open:checked") === radio &&
      seatSelection.eligibleName(row) === name;
  }

  function oneSeatLinks(modal) {
    const panel = only(modal, ":scope > .seat_select_modal");
    const heading = panel && only(panel, ":scope > h3");
    if (!heading || normalize(heading.textContent) !== "おまかせ席選択") return [];
    const list = only(panel, ".seat_select > ul.seat_select_li");
    if (!list) return [];
    return [...list.querySelectorAll(":scope > li > a")].filter(link => normalize(link.textContent) === "1席");
  }

  function resolveLink(target) {
    const links = oneSeatLinks(target.modal);
    if (links.length > 1) return { error: "「1席」が複数あり、選択先を特定できません。" };
    const [link] = links;
    if (!link?.isConnected) return {};
    const href = link.getAttribute("href");
    if (link.matches("[onclick], [download], [target], [ping]") || document.querySelector("base[target]")) {
      return { error: "「1席」のリンクに想定外の動作が指定されています。" };
    }
    // 再描画時も最初の送信先を保持し、リンクと席数の両方がそろうまで待つ。
    if (!href) return {};
    const destination = seatPostBackTarget(href);
    if (target.destination && target.destination !== destination) return { error: "「1席」の送信先が変わりました。" };
    if (!destination) return { error: "「1席」の送信先を確認できません。" };
    target.destination ??= destination;
    const amount = only(link.parentElement, ':scope > input[type="hidden"][name$="$HdnAmount"]');
    if (!amount || amount.disabled) return {};
    if (!isOneSeatLink({
      text: normalize(link.textContent), value: amount.value, radioId: target.radioId, name: amount.name, href
    })) return { error: "「1席」の席数または送信先が一致しません。" };
    return { link };
  }

  function amountState(target, confirming = false) {
    const { seat, row, radio } = target;
    if (Date.now() >= seat.expiresAt) return { error: "「1席」の選択が時間切れになりました。" };
    if (!isSeatDestination(seat, location.href) || !sameSeat(target)) {
      return { error: "選択した席種または空席状況が変わりました。" };
    }
    const modal = only(radio.parentElement, modalSelector);
    target.modal ??= modal;
    if (!target.modal) return { status: "wait", reason: "席数選択画面の表示待ち" };
    if (target.modal !== modal || !modal.isConnected || modal.closest("li") !== row) {
      return { error: "席数選択画面が閉じられたか、別の画面に変わりました。" };
    }
    // 同じ席種のモーダル内で複数の注意事項が順に表示される場合もある。
    const notice = only(modal, noticeSelector);
    target.notice = notice;
    const { link, error } = resolveLink(target);
    if (error) return { error };
    if (link && !target.detected) {
      target.detected = true;
      trace(target, "「1席」を検出し、席種・席数・送信先の一致を確認しました。");
    }
    // 「1席」は注意事項の背後にもある。is_show が外れた後も閉じる演出が終わるまで待つ。
    if (confirming || notice?.classList.contains("is_show") || visible(notice)) {
      target.closedAt = null;
      return { status: "notice" };
    }
    // 閉じた後に注意事項が再表示された場合は、最後に閉じた時点から待ち直す。
    // 注意事項がない席は待たない。要素が削除された場合も閉じた後の待機は続ける。
    if (notice || target.closedAt !== undefined) {
      target.closedAt ??= Date.now();
      const remaining = target.closedAt + SEAT_NOTICE_SETTLE_MS - Date.now();
      if (remaining > 0) return {
        status: "wait", reason: settling, delay: Math.min(250, remaining)
      };
    }
    if (busy()) {
      return { status: "busy", reason: "サイトの処理中表示が消えるまで待機します。" };
    }
    if (!link || !visible(modal) || !visible(link)) return { status: "wait", reason: "「1席」の表示待ち" };
    if (label(link) !== "1席") return { error: "ボタンの表示が「1席」と一致しません。" };
    if (blocked()) return { error: "席数選択画面に別の画面が重なっています。" };
    if (loggedIn(label(document.body)) === false) return { error: "ログイン状態を確認できません。" };
    return disabled(link) ? { status: "wait", reason: "「1席」が有効になるまで待機します。" } : { status: "ready", link };
  }

  function waitForNotice(target) {
    target.noticeSince ??= Date.now();
    if (!target.noticeWaiting && Date.now() - target.noticeSince >= SEAT_NOTICE_WAIT_MS) {
      target.noticeWaiting = true;
      extensionContext.send({ type: "noticeWaiting", token: target.seat.token }).catch(() => {});
    }
  }

  // サイトはログアウトなどにも同じダイアログを使う。自動送信後に表示された指定の文言だけを閉じる。
  function retryButton(dialog) {
    const content = only(dialog, "#messageDialogContent");
    const button = only(dialog, "#messageDialogCloseButton");
    if (!visible(content) || label(content) !== unavailable || !visible(button) ||
        !button.matches('button[type="button"]') || label(button) !== "閉じる" ||
        disabled(button) || !hitTest(button)) return null;
    return button;
  }

  async function checkResult(target) {
    const { seat } = target;
    if (Date.now() >= seat.expiresAt) return stop("「1席」の結果待ちの期限が切れました。");
    if (!isSeatDestination(seat, location.href)) return cancel();
    if (busy()) {
      timer = setTimeout(check, 250);
      return;
    }
    const dialog = only(document, "#messageDialog");
    if (blocked(dialog) || loggedIn(label(document.body)) === false) {
      return stop("別の画面またはログアウトを検出したため、再試行を中止しました。");
    }
    if (visible(dialog)) {
      if (target.closedError) return stop("エラー画面が閉じなかったため再試行を中止しました。");
      const button = retryButton(dialog);
      if (!button) return stop("対象のエラーと「閉じる」を確認できないため、画面をそのまま残しました。");
      target.closedError = true;
      trace(target, "購入できない旨のエラーを閉じ、座席一覧の更新を待ちます。");
      button.click();
    } else if (target.closedError && document.querySelector("input.modal_open:checked")) {
      if (target.closedModal || !seatSelection.closePrevious(target)) {
        return stop("元の席数選択画面を閉じられないため、再試行を中止しました。");
      }
      target.closedModal = true;
      trace(target, "元の席数選択画面を閉じました。");
    } else if (target.closedError) {
      // 後続の画面遷移や通信がなく、閉じる操作が反映された場合だけ一覧を選び直す。
      target.retrying = true;
      trace(target, "最新の空席から「おまかせ席選択」をやり直します。");
      await extensionContext.send({ type: "retrySeat", token: seat.token });
      if (pending === target) cancel();
      return;
    }
    if (pending === target) timer = setTimeout(check, 250);
  }

  function takeRetry(token) {
    if (!pending?.retrying || pending.seat.token !== token || busy() || blocked() ||
        !isSeatDestination(pending.seat, location.href) || Date.now() >= pending.seat.expiresAt) return false;
    cancel();
    return true;
  }

  async function check() {
    const target = pending;
    if (!target) return;
    if (!extensionContext.active()) {
      trace(target, "拡張機能が無効になったため中止しました。", true);
      return cancel();
    }
    try {
      if (target.submitted) return await checkResult(target);
      const confirming = confirmationModals.check();
      if (pending !== target) return;
      const { status, link, error, reason, delay = 250 } = amountState(target, confirming);
      if (error) return stop(error);
      if (status === "notice") {
        trace(target, "注意事項が完全に閉じるまで待機します。");
        waitForNotice(target);
      } else if (status === "busy") {
        trace(target, reason);
        if (!target.progressReported) {
          target.progressReported = true;
          extensionContext.send({ type: "siteBusy", token: target.seat.token }).catch(() => {});
        }
      } else if (status === "ready") {
        link.scrollIntoView({ block: "center", behavior: "instant" });
        if (hitTest(link)) return await requestClick(target);
        trace(target, "「1席」に重なっている要素が消えるまで待機します。");
      } else {
        trace(target, reason);
      }
      if (pending === target) timer = setTimeout(check, delay);
    } catch {
      if (pending === target) stop("席数選択画面の確認中にエラーが発生しました。");
    }
  }

  function begin(opened, seat) {
    const { radio } = opened;
    if (pending || !radio.checked) return false;
    const modal = only(radio.parentElement, modalSelector);
    const notice = modal && only(modal, noticeSelector);
    const links = modal ? oneSeatLinks(modal) : [];
    const destination = links.length === 1 ? seatPostBackTarget(links[0].getAttribute("href")) : undefined;
    pending = { ...opened, seat, modal, notice, radioId: radio.id, destination, beganAt: Date.now() };
    trace(pending, "自動で開いた席の確認を開始しました。エリアは変更しません。");
    if (notice) pending.closedAt = null;
    timer = setTimeout(check, 250);
    return true;
  }

  async function requestClick(target) {
    // ワーカーが同じ文書に注入した処理へ、最終確認した要素そのものを同期的に渡す。
    // 監視トークンはページに渡さず、この操作限りのイベント名を使う。
    if (!target.siteBusy) trace(target, "ページ側にクリック処理を依頼します。");
    const requestId = crypto.randomUUID();
    const respond = () => {
      if (pending !== target || !extensionContext.active()) return;
      const current = amountState(target);
      const reply = requestId + "-result";
      if (current.status === "busy") {
        document.dispatchEvent(new CustomEvent(reply, { detail: "busy" }));
        return;
      }
      if (current.status !== "ready" || !hitTest(current.link)) {
        cancel();
        const reason = current.error || (current.link ? "「1席」に別の要素が重なっています。" :
          "クリック直前に「1席」が選択できなくなりました。");
        trace(target, reason, true);
        document.dispatchEvent(new CustomEvent(reply, { detail: reason }));
        return;
      }
      target.submitted = true;
      target.notice = null;
      trace(target, "クリック直前の再確認を通過しました。");
      current.link.dispatchEvent(new CustomEvent(reply, { detail: target.destination }));
    };
    document.addEventListener(requestId, respond, { once: true });
    let result;
    try {
      result = await extensionContext.send({ type: "amountReady", token: target.seat.token, requestId });
    } catch {
      const reason = "拡張機能との通信に失敗しました。再送しません。";
      if (pending === target) stop(reason);
      else trace(target, reason, true);
      return;
    } finally {
      document.removeEventListener(requestId, respond);
    }
    // ページ側が要素を受け取る前に処理中と返した場合だけ、元の期限内で再確認する。
    if (pending === target && !target.submitted && result?.busy) {
      target.siteBusy = true;
      trace(target, "サイトの別の通信が完了するまで待機します。");
      timer = setTimeout(check, 500);
      return;
    }
    if (result?.message || result?.error) trace(target, result.message || result.error, !result.started);
    else if (!result) trace(target, "拡張機能から結果が届きませんでした。再送しません。", true);
    if (pending === target && target.submitted && ["request", "progress"].includes(result?.started)) {
      timer = setTimeout(check, 250);
      return;
    }
    if (pending === target) cancel();
  }

  function userAction(event) {
    if (!pending || !event.isTrusted || event.target === seatSelection.activating) return;
    // 自動チェックでも change が発生する。手動で外した場合は席数選択も中止する。
    if (event.type === "change" && confirmationModals.isCheckbox(event.target)) {
      if (!event.target.checked) stop();
      return;
    }
    if (!pending.notice?.contains(event.target)) stop();
  }
  document.addEventListener("change", userAction, true);
  // 0.25秒ごとの確認の合間に閉じた場合も、演出の終了時刻から0.5秒を計る。
  document.addEventListener("transitionend", ({ target }) => {
    if (pending?.notice === target && pending.closedAt == null && !target.classList.contains("is_show") && !visible(target)) {
      pending.closedAt = Date.now();
      trace(pending, settling);
    }
  }, true);
  return { begin, cancel, userAction, takeRetry };
})();
