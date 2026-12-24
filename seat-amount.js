// 自動で開いた行とモーダルを保持し、別の行や開き直した画面には引き継がない。
const seatAmount = (() => {
  const { only, normalize, label, visible, disabled, blocked, loggedIn, hitTest } = jraPage;
  const noticeSelector = ':scope > [x-data="confirmPopup"] > .page_popup';
  let pending;
  let timer;

  function cancel() {
    clearTimeout(timer);
    pending = null;
  }

  function stop() {
    if (!pending) return;
    const { token } = pending.seat;
    cancel();
    extensionContext.send({ type: "amountCancel", token }).catch(() => {});
  }

  function sameModal({ seat, row, radio, radioId, button, modal, name }) {
    return Date.now() < seat.expiresAt && isSeatDestination(seat, location.href) &&
      row.isConnected && radio.id === radioId && radio.checked && radio.closest("li") === row &&
      button.control === radio && only(document, "input.modal_open:checked") === radio &&
      modal.isConnected && modal.closest("li") === row && radio.parentElement.contains(modal) &&
      seatSelection.eligibleName(row) === name;
  }

  function oneSeatLink(modal) {
    const panel = only(modal, ":scope > .seat_select_modal");
    const heading = panel && only(panel, ":scope > h3");
    if (!heading || normalize(heading.textContent) !== "おまかせ席選択") return null;
    const list = only(panel, ".seat_select > ul.seat_select_li");
    if (!list) return null;
    const links = [...list.querySelectorAll(":scope > li > a")].filter(link => normalize(link.textContent) === "1席");
    return links.length === 1 ? links[0] : null;
  }

  function sameLink(target) {
    const { modal, radio, link } = target;
    if (oneSeatLink(modal) !== link || link.getAttribute("href") !== target.href ||
        link.matches("[onclick], [download], [target], [ping]") || document.querySelector("base[target]")) return false;
    const amount = only(link.parentElement, ':scope > input[type="hidden"][name$="$HdnAmount"]');
    return !!amount && !amount.disabled && isOneSeatLink({
      text: label(link), value: amount.value, radioId: radio.id,
      name: amount.name, href: link.getAttribute("href")
    });
  }

  function amountState(target) {
    const { modal, notice, link } = target;
    if (!link.isConnected || !sameModal(target) || only(modal, noticeSelector) !== notice) return "stop";
    // 「1席」は注意事項の背後にもある。is_show が外れた後も閉じる演出が終わるまで待つ。
    if (notice?.classList.contains("is_show")) return "notice";
    if (visible(notice) || !visible(modal) || !visible(link)) return "wait";
    if (!sameLink(target) || blocked() || loggedIn(label(document.body)) === false) return "stop";
    return disabled(link) ? "wait" : "ready";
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
    if (!target.reminded && Date.now() - target.noticeSince >= SEAT_NOTICE_REMINDER_MS) {
      target.reminded = true;
      extensionContext.send({ type: "seatReminder", token: seat.token }).catch(() => {});
    }
    if (target.manual || !sameLink(target)) return;
    const expected = seatNotice(notice);
    if (!expected?.action || !sameControls(target, expected)) return;
    const until = Date.now() + CLICK_TIMEOUT_MS;
    const result = await extensionContext.send({ type: "seatNotice", token: seat.token });
    if (pending !== target || target.manual || !result?.ok || Date.now() >= until ||
        amountState(target) !== "notice" || !sameLink(target)) return;
    advanceNotice(seatNotice(notice), expected);
  }

  async function check() {
    const target = pending;
    if (!target) return;
    if (!extensionContext.active()) return cancel();
    try {
      target.notice ??= only(target.modal, noticeSelector);
      const state = amountState(target);
      if (state === "stop") return stop();
      if (state === "notice" && visible(target.notice)) {
        await confirmNotice(target);
        if (!extensionContext.active()) return cancel();
      } else if (state === "ready") {
        // 許可は一度しか使えない。リンクが押せる位置に出てから依頼する。
        target.link.scrollIntoView({ block: "center", behavior: "instant" });
        if (hitTest(target.link)) {
          await extensionContext.send({ type: "amountReady", token: target.seat.token });
          if (pending === target) cancel();
          return;
        }
      }
      if (pending === target) timer = setTimeout(check, 250);
    } catch {
      if (pending === target) stop();
    }
  }

  function begin(opened, seat) {
    const { radio } = opened;
    const modal = only(radio.parentElement, ":scope > .entry_modal > .modal_wrap > .modal_content");
    const link = modal && oneSeatLink(modal);
    if (!link || !radio.checked) return false;
    const notice = only(modal, noticeSelector);
    pending = { ...opened, seat, modal, link, notice, radioId: radio.id, href: link.getAttribute("href") };
    timer = setTimeout(check, 250);
    return true;
  }

  function click({ token, expiresAt }) {
    const target = pending;
    const error = { error: "「1席」を安全に確認できなかったためクリックしませんでした。" };
    if (!target || target.seat.token !== token) return error;
    cancel();
    if (amountState(target) !== "ready" || !hitTest(target.link) || !(Date.now() < expiresAt)) return error;
    target.link.click();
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
  return { begin, click, cancel, userAction };
})();
