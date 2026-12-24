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
    chrome.runtime.sendMessage({ type: "amountCancel", token }).catch(() => {});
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

  function ready(target) {
    return sameModal(target) && sameLink(target) && visible(target.modal) && visible(target.link) && !disabled(target.link) &&
      !blocked() && !target.notice?.classList.contains("is_show") && loggedIn(label(document.body)) !== false;
  }

  async function confirmNotice(target) {
    const { notice, seat } = target;
    target.noticeSince ??= Date.now();
    if (only(target.modal, noticeSelector) !== notice || !sameModal(target)) return;
    if (!target.reminded && Date.now() - target.noticeSince >= SEAT_NOTICE_REMINDER_MS) {
      target.reminded = true;
      chrome.runtime.sendMessage({ type: "seatReminder", token: seat.token }).catch(() => {});
    }
    if (target.manual || !sameLink(target)) return;
    const expected = seatNotice(notice);
    if (!expected?.action) return;
    // 初回に特定した確認欄とボタンだけを操作し、各クリック直前に停止・移動を再確認する。
    target.controls ??= expected;
    if (expected.input !== target.controls.input || expected.button !== target.controls.button) return;
    const until = Date.now() + CLICK_TIMEOUT_MS;
    const result = await chrome.runtime.sendMessage({ type: "seatNotice", token: seat.token });
    if (pending !== target || target.manual || !result?.ok || Date.now() >= until ||
        only(target.modal, noticeSelector) !== notice || !sameModal(target) || !sameLink(target)) return;
    advanceNotice(seatNotice(notice), expected);
  }

  async function check() {
    const target = pending;
    if (!target) return;
    try {
      if (!target.radio.checked || !target.modal.isConnected || !target.link.isConnected ||
          Date.now() >= target.seat.expiresAt) return stop();
      target.notice ??= only(target.modal, noticeSelector);
      if (visible(target.notice)) {
        await confirmNotice(target);
        if (pending === target) timer = setTimeout(check, 250);
        return;
      }
      // 注意事項が閉じるアニメーション中は席数をクリックしない。
      target.noticeSince = null;
      if (target.notice?.classList.contains("is_show") || !visible(target.modal) || !visible(target.link)) {
        timer = setTimeout(check, 250);
        return;
      }
      if (!ready(target)) return stop();
      chrome.runtime.sendMessage({ type: "amountReady", token: target.seat.token })
        .catch(() => {}).finally(() => { if (pending === target) cancel(); });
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
    if (!ready(target)) return error;
    target.link.scrollIntoView({ block: "center", behavior: "instant" });
    if (!ready(target) || !hitTest(target.link) || !(Date.now() < expiresAt)) return error;
    target.link.click();
    return { clicked: true };
  }

  function userAction(event) {
    if (!pending || !event.isTrusted) return;
    if (!pending.notice?.contains(event.target)) return stop();
    // 自動チェックでも change が発生する。利用者が直接操作した場合は確認を任せる。
    if (event.type !== "change") pending.manual = true;
  }
  document.addEventListener("change", userAction, true);
  return { begin, click, cancel, userAction };
})();
