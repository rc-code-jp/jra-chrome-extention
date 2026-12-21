const inspectJraSale = (() => {
  const normalize = text => text.normalize("NFKC").replace(/\s+/g, "");
  const label = node => normalize(node.innerText ?? "");
  const only = (root, selector) => {
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 ? matches[0] : null;
  };

  function visible(node) {
    if (!node || node.closest('[hidden], [aria-hidden="true" i]')) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function loggedIn(page) {
    if (/ログアウトしました|再度ログイン|ログイン(してください|が必要|画面|の有効期限)|セッション(が|の)?(切れ|終了|タイムアウト|有効期限)/.test(page)) {
      return false;
    }
    const controls = document.querySelectorAll(
      'a, button, [role="button"], input[type="button"], input[type="submit"], input[type="password"], [onclick], header :is(p, span, li)'
    );
    let logout = false;
    for (const control of controls) {
      if (!visible(control)) continue;
      if (control.type === "password") return false;
      const text = control.matches('input[type="button"], input[type="submit"]')
        ? normalize(control.value) : label(control);
      if (text === "ログイン") return false;
      if (text === "ログアウト") logout = true;
    }
    return logout;
  }

  function isSeatSale(heading) {
    const type = only(heading, ":scope > span.type");
    return visible(type) && label(type) === "指定席" && label(heading) === "指定席残席発売";
  }

  function getSaleButton() {
    const group = only(document, '[id="receptionGroup0"]');
    if (!group?.matches("div.flow")) return null;
    // 位置と見出しの両方で特定する。入場券など別のパネルには探索を広げない。
    const panel = group.querySelectorAll("div.flow_panel")[2];
    if (!visible(panel) || panel.closest("div.flow") !== group) return null;
    const heading = only(panel, "h4.headline_05");
    const detail = only(panel, "div.flow_detail");
    if (!visible(heading) || !isSeatSale(heading) || !visible(detail)) return null;
    if ([...group.querySelectorAll("h4.headline_05")].filter(isSeatSale).length !== 1) return null;
    const button = only(panel, ".btn_01");
    if (!button?.matches("a.btn_01") || button.closest("div.flow_panel") !== panel) return null;
    return button;
  }

  function hasEntryLink(button) {
    // 無効な「満席」にも onclick がある。実際のリンク先と表示を別々に確認する。
    const href = button.getAttribute("href")?.trim();
    if (!href || href.startsWith("#") || button.hasAttribute("download")) return false;
    const target = button.target || document.querySelector("base[target]")?.target;
    if (target && target !== "_self") return false;
    const handler = button.getAttribute("onclick")?.trim();
    if (handler && !/^onClickLink\(\)\s*;?$/.test(handler)) return false;
    const url = new URL(href, document.baseURI);
    if (url.origin !== location.origin || url.username || url.password) return false;
    if (!/^\/[a-z0-9_-]+\.aspx$/i.test(url.pathname)) return false;
    if (/login|logout|auth|eventdetail|lottery|payment|confirm|complete|cancel|commit/i.test(url.pathname)) return false;
    const event = new URL(TARGET_URL).searchParams.get("event");
    for (const [key, value] of url.searchParams) {
      if (key.toLowerCase() === "event" && value !== event) return false;
    }
    return true;
  }

  return function inspectJraSale() {
    if (location.href !== TARGET_URL || window !== window.top) {
      return { error: "対象のイベントページではありません。" };
    }
    const page = label(document.body);
    if (!loggedIn(page)) return { error: "ログイン中の「ログアウト」表示を確認できません。" };
    const dialogs = document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"], .page_popup, [x-bind="popup"]');
    if (!page.includes("発売スケジュール") || [...dialogs].some(visible)) {
      return { error: "発売スケジュールを確認できないか、別の画面が重なっています。" };
    }
    const button = getSaleButton();
    if (!visible(button)) return { error: "3番目の「指定席 → 残席発売」とボタンを一意に確認できません。" };
    const text = label(button);
    if (text === "満席") return { wait: "満席です。約10秒ごとに更新します。" };

    // 利用可能時の表示は未確認。未知の文言や、申込・決済の確定操作には進まない。
    if (!/^(受付中|発売中|販売中|空席あり|残席あり|座席選択|座席を選択|購入へ|申込へ|申込みへ)$/.test(text)) {
      return { error: "残席発売のボタン表示が未対応のため、クリックしませんでした。" };
    }
    const disabled = '.btn_off, .disabled, .is-disabled, [inert], [disabled], [aria-disabled="true" i], [aria-busy="true" i]';
    if (button.closest(disabled) || getComputedStyle(button).pointerEvents === "none") {
      return { wait: "残席発売のボタンは無効です。約10秒ごとに更新します。" };
    }
    if (!hasEntryLink(button)) return { error: "残席発売のリンク先や動作を確認できません。" };
    return { button, href: button.href, text };
  };
})();
