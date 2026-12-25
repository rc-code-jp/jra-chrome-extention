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

// 確認欄と「次へ進む」は、監視や受付通知の状態にかかわらずここだけで操作する。
const confirmationModals = (() => {
  const { only, label, visible, disabled, hitTest } = jraPage;
  const checkbox = 'input[type="checkbox"][x-model="confirmed"]';
  const nextButton = 'p[x-bind="nextButton"], button[type="button"][x-bind="nextButton"]';
  const popup = '.page_popup_inner, .page_popup, [x-bind="popup"], [x-data="confirmPopup"], dialog, [role="dialog"]';
  const order = /(?:購入|申し?込み?|決済|支払)(?:内容|金額|の確認|を確定)/;
  const opened = new Map();
  let scheduled = false;
  let suspended = false;

  function isCheckbox(node) {
    return node.matches?.(checkbox) && !!node.closest(popup);
  }

  function controls(input, root) {
    if (only(root, 'input[type="checkbox"]') !== input) return null;
    const button = only(root, nextButton);
    if (!button || button.closest(popup) !== root || label(button) !== "次へ進む" ||
        button.hasAttribute("onclick")) return null;
    const caption = input.labels?.[0] ?? input.parentElement;
    if (!root.contains(caption)) return null;
    // 案内の本文は画面ごとに異なる。購入や申込の内容を確定する欄は操作しない。
    const title = only(root.closest(".page_popup_inner") ?? root, ".tit_info");
    if (order.test(label(caption)) || (title && order.test(label(title)))) return null;
    const action = !visible(input) && caption.control === input ? caption : input;
    return { button, action };
  }

  function advance(input, root, state) {
    if (state.advanced || (!input.checked && (input.disabled || state.checked))) return;
    const pair = controls(input, root);
    if (!pair) return;
    const next = input.checked;
    const action = next ? pair.button : pair.action;
    if (!visible(action) || disabled(action)) return;
    action.scrollIntoView({ block: "center", behavior: "instant" });
    if (!hitTest(action)) return;
    // click に伴う change や画面の更新でも、同じ操作は繰り返さない。
    if (next) state.advanced = true;
    else state.checked = true;
    action.click();
    schedule();
  }

  // 自動操作のタイマーからも呼び出し、確認画面が閉じるまでは次の操作を待たせる。
  function check() {
    if (suspended || !extensionContext.active()) return false;
    for (const [root, state] of opened) {
      if (!visible(root) || !root.contains(state.input)) opened.delete(root);
    }
    let showing = false;
    for (const input of document.querySelectorAll(checkbox)) {
      const root = input.closest(popup);
      if (!visible(root)) continue;
      showing = true;
      // 閉じる演出中はクリックせず、同じ要素を使う次の表示に備える。
      const panel = root.closest('.page_popup[x-bind="popup"]');
      if (panel && !panel.classList.contains("is_show")) {
        opened.delete(root);
        continue;
      }
      if (!opened.has(root)) opened.set(root, { input });
      const state = opened.get(root);
      if (state.input === input) advance(input, root, state);
    }
    return showing;
  }

  function schedule() {
    if (scheduled || suspended || !extensionContext.active()) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      check();
    };
    // バックグラウンドタブでは描画フレームが来ないことがある。
    if (document.hidden) setTimeout(run, 0);
    else requestAnimationFrame(run);
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document, {
    subtree: true, childList: true, attributes: true, characterData: true,
    attributeFilter: [
      "type", "x-model", "disabled", "checked", "id", "class", "x-bind", "hidden",
      "style", "aria-hidden", "aria-disabled", "aria-busy", "inert", "open", "role", "x-data"
    ]
  });
  document.addEventListener("change", event => {
    // 手動で外したチェックは、そのモーダルを開き直すまで入れ直さない。
    const input = event.target;
    if (event.isTrusted && !input.checked && isCheckbox(input)) {
      opened.set(input.closest(popup), { input, checked: true });
    }
    schedule();
  }, true);
  for (const type of ["animationend", "transitionend", "visibilitychange"]) {
    document.addEventListener(type, schedule, true);
  }
  window.addEventListener("pagehide", () => {
    suspended = true;
    opened.clear();
  });
  window.addEventListener("pageshow", () => {
    suspended = false;
    schedule();
  });
  schedule();
  return { check, isCheckbox };
})();
