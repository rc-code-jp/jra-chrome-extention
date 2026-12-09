(() => {
  const checkboxSelector = 'input[type="checkbox"][x-model="confirmed"][autocomplete="off"]:enabled';
  const nextButtonSelector = 'p#js_close_btn.popup_info.btn_03[x-bind="nextButton"]';
  const handledInputs = new WeakSet();
  const advanced = new WeakSet();
  let scheduled = false;

  function checkConfirmedInputs() {
    scheduled = false;
    for (const input of document.querySelectorAll(checkboxSelector)) {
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
      const button = document.querySelector(nextButtonSelector);
      if (!button || advanced.has(button) || button.textContent.trim() !== "次へ進む") continue;
      if (button.closest('[inert], [disabled], [aria-disabled="true"]')) continue;
      if (!button.checkVisibility({ checkVisibilityCSS: true }) || getComputedStyle(button).pointerEvents === "none") continue;

      advanced.add(input);
      advanced.add(button);
      button.click();
    }
  }

  function scheduleCheck() {
    if (scheduled) return;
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
      "hidden", "style", "aria-disabled", "inert"
    ]
  });
  scheduleCheck();
})();
