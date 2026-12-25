// 拡張の再読み込み後も、開いたままのタブでは古いタイマーやイベントが動く。
const extensionContext = (() => {
  let invalidated = false;

  function active() {
    if (invalidated) return false;
    try {
      invalidated = !chrome.runtime?.id;
    } catch {
      invalidated = true;
    }
    return !invalidated;
  }

  // sendMessage が Promise を返す前に投げた例外も、呼び出し側で同じように扱う。
  async function send(message) {
    if (!active()) return null;
    try {
      const result = await chrome.runtime.sendMessage(message);
      return active() ? result : null;
    } catch (error) {
      if (!error?.message?.includes("Extension context invalidated")) throw error;
      invalidated = true;
      return null;
    }
  }

  return { active, send };
})();

const { setConfirmationEnabled, setAlertSeat, eventNotice, seatNotice, advanceNotice } = (() => {
  const checkboxSelector = 'input[type="checkbox"][x-model="confirmed"][autocomplete="off"]:enabled';
  const nextButtonSelector = 'p#js_close_btn.btn_03[x-bind="nextButton"]';
  const popupSelector = '[x-bind="popup"], .page_popup, [x-data="confirmPopup"], dialog, [role="dialog"]';
  const handledInputs = new WeakSet();
  const advanced = new WeakSet();
  let enabled = false;
  let alertSeat;
  let scheduled = false;

  function confirmation(root, input, button, checkbox = input) {
    const action = input.checked ? button : checkbox;
    const handled = advanced.has(input) || advanced.has(button) || (!input.checked && handledInputs.has(input));
    const clickable = !handled && jraPage.visible(action) && !jraPage.disabled(action);
    return { root, input, button, action: clickable ? action : null };
  }

  // 監視中は通常の自動確認を有効にせず、画面ごとに対象を特定する。
  function eventNotice(eventId) {
    const { visible, only, label, blocked, loggedIn } = jraPage;
    if (!eventId || window !== window.top || eventIdFromUrl(location.href) !== eventId) return null;
    const notices = [...document.querySelectorAll(".page_popup_inner")].filter(visible);
    if (notices.length !== 1) return null;
    const [root] = notices;
    if (root.closest(".entry_modal, .seat_list") || blocked(root)) return null;
    const title = only(root, ":scope > h2.tit_info");
    const detail = only(root, ":scope > .page_popup_detail");
    const controls = only(root, ':scope > .page_popup_close_btn[x-data="confirmPopup"]');
    if (!visible(title) || !visible(detail) || !visible(controls)) return null;
    const input = only(controls, 'input[type="checkbox"]');
    const button = only(controls, nextButtonSelector);
    if (!input?.matches(checkboxSelector) || !button?.matches("p.popup_info") ||
        !isEventNotice({
          title: label(title), detail: label(detail),
          confirmation: label(input.parentElement), next: label(button)
        }) || loggedIn(label(document.body)) === false) return null;

    return confirmation(root, input, button);
  }

  function seatNotice(root) {
    const { visible, only, label, blocked, loggedIn } = jraPage;
    if (!visible(root)) return null;
    const input = only(root, 'input[type="checkbox"]');
    const button = only(root, nextButtonSelector);
    if (!input?.matches(checkboxSelector) || !button || label(button) !== "次へ進む" ||
        blocked(input) || blocked(button) || loggedIn(label(document.body)) === false) return null;
    // 装飾用に入力欄が隠れている場合も、同じ確認欄に結び付いたラベルだけを押す。
    const caption = input.labels?.[0] ?? input.parentElement;
    if (!root.contains(caption) || !/^(上記の)?注意事項を確認しました。?$/.test(label(caption))) return null;
    const checkbox = !visible(input) && caption.control === input ? caption : input;
    return confirmation(root, input, button, checkbox);
  }

  function advanceNotice(current, expected = current) {
    if (!current?.action || current.root !== expected.root || current.action !== expected.action ||
        current.input !== expected.input || current.button !== expected.button) return;
    const { input, button, action } = current;
    action.scrollIntoView({ block: "center", behavior: "instant" });
    if (!jraPage.hitTest(action)) return;
    if (action !== button) {
      handledInputs.add(input);
    } else {
      advanced.add(input);
      advanced.add(button);
    }
    action.click();
  }

  function checkConfirmedInputs() {
    scheduled = false;
    if (!extensionContext.active()) {
      enabled = false;
      alertSeat = null;
      return;
    }
    if (alertSeat) {
      if (jraPage.visible(ticketAlert.host)) advanceNotice(seatAmount.noticeForAlert(alertSeat));
      return;
    }
    if (!enabled) return;
    const inputs = document.querySelectorAll(checkboxSelector);
    for (const input of inputs) {
      const popup = input.closest(popupSelector);
      if (popup && !popup.checkVisibility({ checkVisibilityCSS: true })) continue;
      if (!handledInputs.has(input)) {
        handledInputs.add(input);
        if (!input.checked) {
          input.click();
          // サイトがチェック状態を反映してから「次へ進む」を判定する。
          scheduleCheck();
          continue;
        }
      }

      if (!input.checked || advanced.has(input)) continue;
      // ポップアップを特定できない画面では、確認欄とボタンの組が一意な場合だけ進む。
      if (!popup && inputs.length !== 1) continue;
      const buttons = Array.from((popup ?? document).querySelectorAll(nextButtonSelector))
        .filter(button => button.closest(popupSelector) === popup);
      if (buttons.length !== 1) continue;
      const [button] = buttons;
      if (advanced.has(button) || button.textContent.trim() !== "次へ進む") continue;
      if (button.closest('.btn_off, [inert], [disabled], [aria-disabled="true"]')) continue;
      if (!button.checkVisibility({ checkVisibilityCSS: true }) || getComputedStyle(button).pointerEvents === "none") continue;

      advanced.add(input);
      advanced.add(button);
      button.click();
    }
  }

  function scheduleCheck() {
    if ((!enabled && !alertSeat) || scheduled) return;
    scheduled = true;
    requestAnimationFrame(checkConfirmedInputs);
  }

  const observer = new MutationObserver(scheduleCheck);
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
    attributeFilter: [
      "type", "x-model", "autocomplete", "disabled", "id", "class", "x-bind",
      "hidden", "style", "aria-disabled", "inert", "open", "role", "x-data"
    ]
  });
  // ラジオボタンで座席のポップアップを開く場合、属性の変更は発生しない。
  document.addEventListener("change", event => {
    if (alertSeat && event.isTrusted && !event.target.checked && event.target.matches(checkboxSelector)) {
      handledInputs.add(event.target);
    }
    scheduleCheck();
  }, true);
  // 開き始めの透明なモーダルは、表示アニメーションが終わってから再確認する。
  document.addEventListener("animationend", () => { if (alertSeat) scheduleCheck(); }, true);
  document.addEventListener("transitionend", () => { if (alertSeat) scheduleCheck(); }, true);

  function setAlertSeat(seat) {
    alertSeat = seat;
    if (alertSeat) scheduleCheck();
  }

  // 監視の有無を確認するまで、遷移直後の画面でも自動操作しない。
  function setConfirmationEnabled(value) {
    enabled = value;
    if (enabled) scheduleCheck();
  }
  return { setConfirmationEnabled, setAlertSeat, eventNotice, seatNotice, advanceNotice };
})();
