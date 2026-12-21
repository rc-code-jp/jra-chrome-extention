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
    if (/ログアウト(しました|されました)|再(度)?ログイン|ログイン(して(ください|下さい)|が必要|画面|の有効期限|状態(が|を)(解除|終了))|セッション(が|の)?(切れ|終了|タイムアウト|有効期限)|タイムアウトしました/.test(page)) {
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
      if (/^(ログイン|ログインする|ログインはこちら)$/.test(text)) return false;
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
    if (!visible(heading) || heading.closest("div.flow_panel") !== panel ||
        !isSeatSale(heading) || !visible(detail)) return null;
    if ([...group.querySelectorAll("h4.headline_05")].filter(isSeatSale).length !== 1) return null;
    const button = only(panel, ".btn_01");
    if (!button?.matches("a.btn_01") || button.parentElement !== detail ||
        button.closest("div.flow_panel") !== panel) return null;
    return button;
  }

  return function inspectJraSale(eventId) {
    if (!eventId || eventIdFromUrl(location.href) !== eventId || window !== window.top) {
      return { error: "対象のイベントページではありません。" };
    }
    const page = label(document.body);
    if (!loggedIn(page)) return { error: "ログイン中の「ログアウト」表示を確認できません。" };
    const dialogs = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], .page_popup, [x-bind="popup"]');
    if (!page.includes("発売スケジュール") || document.querySelector("#mouse-cursor.page-wrapper") ||
        [...dialogs].some(visible)) {
      return { error: "発売スケジュールを確認できないか、別の画面が重なっています。" };
    }
    const button = getSaleButton();
    if (!visible(button)) return { error: "3番目の「指定席 → 残席発売」とボタンを一意に確認できません。" };
    const text = label(button);
    if (text === "満席") return { wait: "満席です。約10秒ごとに更新します。" };

    const disabled = '.btn_off, .disabled, .is-disabled, [inert], [disabled], [aria-disabled="true" i], [aria-busy="true" i]';
    if (button.closest(disabled) || getComputedStyle(button).pointerEvents === "none") {
      return { wait: "残席発売のボタンは無効です。約10秒ごとに更新します。" };
    }
    // 無効な「満席」にも onclick がある。文言・遷移先・動作をすべて確認する。
    const target = button.target || document.querySelector("base[target]")?.target;
    const entry = { text, href: button.href, onclick: button.getAttribute("onclick")?.trim() };
    if ((target && target !== "_self") || button.matches("[download], [ping]") ||
        !isVerifiedEntry(entry, eventId)) {
      return { error: "受付中の表示または座席選択のリンク先を確認できないため、クリックしませんでした。" };
    }
    return { button, ...entry };
  };
})();
