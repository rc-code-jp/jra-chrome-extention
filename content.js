const { setConfirmationEnabled, eventNotice, advanceEventNotice } = (() => {
  const checkboxSelector = 'input[type="checkbox"][x-model="confirmed"][autocomplete="off"]:enabled';
  const nextButtonSelector = 'p#js_close_btn.btn_03[x-bind="nextButton"]';
  const popupSelector = '[x-bind="popup"], .page_popup, [x-data="confirmPopup"], dialog, [role="dialog"]';
  const handledInputs = new WeakSet();
  const advanced = new WeakSet();
  let enabled = false;
  let scheduled = false;

  // 監視中は通常の自動確認を有効にせず、イベント詳細のお知らせだけを扱う。
  function eventNotice(eventId) {
    const { visible, only, label, blocked, disabled, loggedIn } = jraPage;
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

    const target = input.checked ? button : input;
    const handled = advanced.has(input) || advanced.has(button) || (!input.checked && handledInputs.has(input));
    const action = !handled && visible(target) && !disabled(target) ? target : null;
    return { root, input, button, action };
  }

  function advanceEventNotice(eventId, expected) {
    const current = eventNotice(eventId);
    if (!current?.action || current.root !== expected.root || current.action !== expected.action ||
        current.input !== expected.input || current.button !== expected.button) return;
    const { input, button, action } = current;
    action.scrollIntoView({ block: "center", behavior: "instant" });
    if (!jraPage.hitTest(action)) return;
    if (action === input) {
      handledInputs.add(input);
    } else {
      advanced.add(input);
      advanced.add(button);
    }
    action.click();
  }

  function checkConfirmedInputs() {
    scheduled = false;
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
    if (!enabled || scheduled) return;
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
  document.addEventListener("change", scheduleCheck, true);
  // 監視の有無を確認するまで、遷移直後の画面でも自動操作しない。
  function setConfirmationEnabled(value) {
    enabled = value;
    if (enabled) scheduleCheck();
  }
  return { setConfirmationEnabled, eventNotice, advanceEventNotice };
})();
