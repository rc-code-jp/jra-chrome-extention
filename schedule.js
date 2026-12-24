const inspectJraSale = (() => {
  const { label, only, visible, loggedIn, disabled, blocked } = jraPage;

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
    if (!page.includes("発売スケジュール") || blocked()) {
      return { error: "発売スケジュールを確認できないか、別の画面が重なっています。" };
    }
    const button = getSaleButton();
    if (!visible(button)) return { error: "3番目の「指定席 → 残席発売」とボタンを一意に確認できません。" };
    const text = label(button);
    if (text === "満席") return { wait: `満席です。${REFRESH_TIME_LABEL}に更新します。` };

    if (disabled(button)) {
      return { wait: `残席発売のボタンは無効です。${REFRESH_TIME_LABEL}に更新します。` };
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
