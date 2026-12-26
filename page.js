const jraPage = (() => {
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

  function loggedIn(page = label(document.body)) {
    if (/ログアウト(しました|されました)|再(度)?ログイン|ログイン(して(ください|下さい)|が必要|画面|の有効期限|状態(が|を)(解除|終了))|セッション(が|の)?(切れ|終了|タイムアウト|有効期限)|タイムアウトしました/.test(page)) {
      return false;
    }
    const controls = document.querySelectorAll(
      'a, button, [role="button"], input[type="button"], input[type="submit"], input[type="password"], [onclick], header :is(p, span, li)'
    );
    let logout = false;
    for (const control of controls) {
      // 座席一覧には多数のリンクがある。表示位置を調べるのはログイン判定に使う要素だけにする。
      const text = control.matches('input[type="button"], input[type="submit"]')
        ? normalize(control.value) : label(control);
      if (control.type === "password" || /^(ログイン|ログインする|ログインはこちら)$/.test(text)) {
        if (visible(control)) return false;
      } else if (!logout && text === "ログアウト") {
        logout = visible(control);
      }
    }
    // 座席一覧にはログイン表示がない場合もある。明示的なログアウトとは区別する。
    return logout ? true : null;
  }

  function blocked(except) {
    const dialogs = document.querySelectorAll('#messageDialog, #confirmDialog, dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], .page_popup, .page_popup_inner, [x-bind="popup"]');
    return !!document.querySelector("#mouse-cursor.page-wrapper") ||
      [...dialogs].some(node => (!except || !node.contains(except)) && visible(node));
  }

  function disabled(node) {
    const selector = '.btn_off, .disabled, .is-disabled, .aspNetDisabled, [inert], [disabled], [aria-disabled="true" i], [aria-busy="true" i]';
    return !!node.closest(selector) || getComputedStyle(node).pointerEvents === "none";
  }

  function hitTest(node) {
    const rect = node.getBoundingClientRect();
    // 拡張の通知だけを除外し、その下にサイト側の別の要素があれば操作しない。
    const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const hit = stack.find(element => element !== ticketAlert.host);
    return !!hit && node.contains(hit);
  }

  return { normalize, label, only, visible, loggedIn, blocked, disabled, hitTest };
})();
