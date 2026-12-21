// 自動で開いた行とモーダルを保持し、別の行や開き直した画面には引き継がない。
const seatAmount = (() => {
  const { only, normalize, label, visible, disabled, blocked, loggedIn, hitTest } = jraPage;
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

  function ready(target) {
    const { modal, radio, link, notice } = target;
    if (!sameModal(target) || !visible(modal) || blocked() ||
        notice?.classList.contains("is_show") || loggedIn(label(document.body)) === false) return false;
    if (oneSeatLink(modal) !== link || link.getAttribute("href") !== target.href || !visible(link) || disabled(link) ||
        link.matches("[onclick], [download], [target], [ping]") || document.querySelector("base[target]")) return false;
    const amount = only(link.parentElement, ':scope > input[type="hidden"][name$="$HdnAmount"]');
    return !!amount && !amount.disabled && isOneSeatLink({
      text: label(link), value: amount.value, radioId: radio.id,
      name: amount.name, href: link.getAttribute("href")
    });
  }

  function check() {
    if (!pending) return;
    try {
      if (!pending.radio.checked || !pending.modal.isConnected || !pending.link.isConnected ||
          Date.now() >= pending.seat.expiresAt) return stop();
      // 注意事項の確認は利用者が行う。表示の切り替えが完了するまで待つ。
      if (visible(pending.notice) || pending.notice?.classList.contains("is_show") ||
          !visible(pending.modal) || !visible(pending.link)) {
        timer = setTimeout(check, 250);
        return;
      }
      if (!ready(pending)) return stop();
      const target = pending;
      chrome.runtime.sendMessage({ type: "amountReady", token: target.seat.token })
        .catch(() => {}).finally(() => { if (pending === target) cancel(); });
    } catch {
      stop();
    }
  }

  function begin(opened, seat) {
    const { radio } = opened;
    const modal = only(radio.parentElement, ":scope > .entry_modal > .modal_wrap > .modal_content");
    const link = modal && oneSeatLink(modal);
    if (!link || !radio.checked) return false;
    const notice = only(modal, ':scope > [x-data="confirmPopup"] > .page_popup');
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
    if (pending && event.isTrusted && !pending.notice?.contains(event.target)) stop();
  }
  document.addEventListener("change", userAction, true);
  return { begin, click, cancel, userAction };
})();
