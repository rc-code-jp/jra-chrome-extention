// 自動で開いた行とモーダルを保持し、別の行や開き直した画面には引き継がない。
const seatAmount = (() => {
  const { only, normalize, label, visible, disabled, blocked, loggedIn, hitTest } = jraPage;
  const modalSelector = ":scope > .entry_modal > .modal_wrap > .modal_content";
  const noticeSelector = ':scope > [x-data="confirmPopup"] > .page_popup';
  let pending;
  let timer;

  function cancel() {
    clearTimeout(timer);
    pending = null;
  }

  function stop(reason) {
    if (!pending) return;
    const { token } = pending.seat;
    cancel();
    extensionContext.send({ type: "amountCancel", token, reason }).catch(() => {});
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
    target.href ??= href;
    if (href !== target.href) return { error: "「1席」の送信先が変わりました。" };
    const amount = only(link.parentElement, ':scope > input[type="hidden"][name$="$HdnAmount"]');
    if (!amount || amount.disabled) return {};
    if (!isOneSeatLink({
      text: normalize(link.textContent), value: amount.value, radioId: target.radioId, name: amount.name, href
    })) return { error: "「1席」の席数または送信先が一致しません。" };
    return { link };
  }

  // 受付通知中に開いた席は注意事項だけを扱い、席数選択は開始しない。
  function noticeForAlert(seat) {
    if (pending) return null;
    const opened = seatSelection.openedSeat(seat);
    if (!opened) return null;
    const { radio, row } = opened;
    const modal = only(radio.parentElement, modalSelector);
    if (!visible(modal) || modal.closest("li") !== row) return null;
    const notice = only(modal, noticeSelector);
    if (!notice?.matches('.is_show[x-bind="popup"]') || !visible(notice)) return null;
    const title = only(notice, ":scope > .page_popup_inner > .tit_info > h2");
    if (!visible(title) || label(title) !== "お知らせ") return null;
    const controls = only(notice, ":scope > .page_popup_inner > .page_popup_close_btn");
    if (!visible(controls) || resolveLink({ modal, radioId: radio.id }).error) return null;
    return seatNotice(controls);
  }

  function amountState(target) {
    const { seat, row, radio } = target;
    if (Date.now() >= seat.expiresAt) return { error: "「1席」の選択が時間切れになりました。" };
    if (!isSeatDestination(seat, location.href) || !sameSeat(target)) {
      return { error: "選択した席種または空席状況が変わりました。" };
    }
    const modal = only(radio.parentElement, modalSelector);
    target.modal ??= modal;
    if (!target.modal) return { status: "wait" };
    if (target.modal !== modal || !modal.isConnected || modal.closest("li") !== row) {
      return { error: "席数選択画面が閉じられたか、別の画面に変わりました。" };
    }
    const notice = only(modal, noticeSelector);
    target.notice ??= notice;
    if (target.notice !== notice && (notice || target.notice?.isConnected)) {
      return { error: "席の注意事項が別の内容に切り替わりました。" };
    }
    const { link, error } = resolveLink(target);
    if (error) return { error };
    // 「1席」は注意事項の背後にもある。is_show が外れた後も閉じる演出が終わるまで待つ。
    if (notice?.classList.contains("is_show")) return { status: "notice" };
    if (!link || visible(notice) || !visible(modal) || !visible(link)) return { status: "wait" };
    if (label(link) !== "1席") return { error: "ボタンの表示が「1席」と一致しません。" };
    if (blocked()) return { error: "席数選択画面に別の画面が重なっています。" };
    if (loggedIn(label(document.body)) === false) return { error: "ログイン状態を確認できません。" };
    return disabled(link) ? { status: "wait" } : { status: "ready", link };
  }

  // 自動確認と手動チェックのどちらでも、最初に特定した確認欄とボタンだけを扱う。
  function sameControls(target, controls) {
    if (!controls) return false;
    target.controls ??= controls;
    return controls.input === target.controls.input && controls.button === target.controls.button;
  }

  async function confirmNotice(target) {
    const { notice, seat } = target;
    target.noticeSince ??= Date.now();
    if (!target.noticeWaiting && Date.now() - target.noticeSince >= SEAT_NOTICE_WAIT_MS) {
      target.noticeWaiting = true;
      extensionContext.send({ type: "noticeWaiting", token: seat.token }).catch(() => {});
    }
    // 注意事項を閉じてから席数のリンクが追加される場合もある。
    if (target.manual) return;
    const expected = seatNotice(notice);
    if (!expected?.action || !sameControls(target, expected)) return;
    const until = Date.now() + CLICK_TIMEOUT_MS;
    const result = await extensionContext.send({ type: "seatNotice", token: seat.token });
    if (pending !== target || target.manual || !result?.ok || Date.now() >= until) return;
    const current = amountState(target);
    if (current.error) return stop(current.error);
    if (current.status !== "notice") return;
    advanceNotice(seatNotice(notice), expected);
  }

  async function check() {
    const target = pending;
    if (!target) return;
    if (!extensionContext.active()) return cancel();
    try {
      const { status, link, error } = amountState(target);
      if (error) return stop(error);
      if (status === "notice" && visible(target.notice)) {
        await confirmNotice(target);
        if (!extensionContext.active()) return cancel();
      } else if (status === "ready") {
        // 許可は一度しか使えない。リンクが押せる位置に出てから依頼する。
        link.scrollIntoView({ block: "center", behavior: "instant" });
        if (hitTest(link)) {
          target.requested = true;
          await extensionContext.send({ type: "amountReady", token: target.seat.token });
          if (pending === target) cancel();
          return;
        }
      }
      if (pending === target) timer = setTimeout(check, 250);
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
    const href = links.length === 1 ? links[0].getAttribute("href") || null : null;
    pending = { ...opened, seat, modal, notice, radioId: radio.id, href };
    timer = setTimeout(check, 250);
    return true;
  }

  function click({ token, expiresAt }) {
    const target = pending;
    const error = { error: "「1席」を安全に確認できなかったためクリックしませんでした。" };
    if (!target?.requested || target.seat.token !== token) return error;
    cancel();
    const current = amountState(target);
    if (current.error) return { error: current.error };
    if (current.status !== "ready") return { error: "クリック直前に「1席」が選択できなくなりました。" };
    if (!hitTest(current.link)) return { error: "「1席」に別の要素が重なっています。" };
    if (!(Date.now() < expiresAt)) return { error: "「1席」のクリック許可が期限切れになりました。" };
    current.link.click();
    return { clicked: true };
  }

  function userAction(event) {
    if (!pending || !event.isTrusted) return;
    if (!pending.notice?.contains(event.target)) return stop();
    if (event.type !== "change") {
      pending.manual = true;
      return;
    }
    // 自動チェックでも change が発生する。チェックを外した場合は入れ直さず中止する。
    if (!event.target.checked) return stop();
    if (!pending.manual) return;
    const controls = seatNotice(pending.notice);
    if (!sameControls(pending, controls) || event.target !== controls.input) return stop();
    pending.manual = false;
  }
  document.addEventListener("change", userAction, true);
  return { begin, click, cancel, userAction, noticeForAlert };
})();
