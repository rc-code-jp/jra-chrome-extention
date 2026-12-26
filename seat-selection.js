const seatSelection = (() => {
  const { label, normalize, only, visible, disabled, blocked, loggedIn, hitTest } = jraPage;
  let activating;

  // ラベルを押すと、対応するラジオボタンにも信頼済みの click と change が届く。
  function clickLabel(button) {
    activating = button.control;
    try {
      button.click();
    } finally {
      activating = null;
    }
  }

  function eligibleName(row) {
    const type = only(row, ":scope > div.type");
    if (!visible(type)) return null;
    // モーダルの凡例にも「空席なし」があるため、席名の横の印だけを見る。
    const mark = only(type, ":scope > span:is(.seat_vacant, .seat_few, .seat_none)");
    if (!mark || mark.classList.contains("seat_none")) return null;
    const stock = mark.classList.contains("seat_vacant") ? "seat_vacant" : "seat_few";
    const name = type.innerText.trim().replace(/\s+/g, " ");
    const descriptions = [row, ...row.querySelectorAll("[aria-label], [title], [alt]")]
      .map(node => ["aria-label", "title", "alt"].map(key => node.getAttribute(key)).join(" ")).join(" ");
    return isEligibleSeat(name, row.textContent + descriptions, stock) ? name : null;
  }

  function seatInRow(row) {
    const name = eligibleName(row);
    if (!name) return null;
    const button = only(row, ':scope > .modal_box label.btn_01[x-bind="popupTrigger"][for]');
    if (!visible(button) || disabled(button) || label(button) !== "おまかせ席選択" ||
        button.closest("li") !== row || button.hasAttribute("onclick")) return null;

    // ラベルが別の席のラジオボタンを開かないことも確認する。
    const radio = button.control;
    if (!/^modal_open_[0-9]+$/.test(button.htmlFor) ||
        !radio?.matches('input.modal_open[type="radio"][name="modal_trigger"]:enabled') ||
        radio !== button.previousElementSibling || radio.checked ||
        radio.matches('[aria-disabled="true" i], [onclick], [inert], .btn_off, .disabled, .aspNetDisabled') ||
        only(document, `[id="${button.htmlFor}"]`) !== radio) return null;
    return { name, button, radio, row };
  }

  function firstSeat(seat) {
    if (window !== window.top || !isSeatDestination(seat, location.href) ||
        document.querySelector("input.modal_open:checked") || blocked() ||
        loggedIn() === false) return null;
    const list = only(document, "ul.seat_list.seat_kind_select");
    if (!list) return null;
    // 席数選択用の入れ子の li は探索しない。
    for (const row of list.querySelectorAll(":scope > li, :scope > #Main_SeatListItemRepeaterUpdatePanel > li")) {
      const candidate = seatInRow(row);
      if (candidate) return candidate;
    }
    return null;
  }

  function openFirstSeat(seat) {
    const expected = firstSeat(seat);
    if (!expected) return { error: "選択可能な通常席を確認できませんでした。" };
    expected.button.scrollIntoView({ block: "center", behavior: "instant" });
    const current = firstSeat(seat);
    if (!current || current.button !== expected.button || current.radio !== expected.radio ||
        current.name !== expected.name || !hitTest(current.button) || !Number.isFinite(seat.expiresAt) ||
        Date.now() >= seat.expiresAt) {
      return { error: "座席の表示が変わったため自動操作を中止しました。" };
    }
    clickLabel(current.button);
    return { clicked: true, ...current };
  }

  function sameSeat({ row, radio, radioId, button, name }) {
    return row.isConnected && radio.id === radioId && radio.checked && radio.closest("li") === row &&
      button.control === radio && only(document, "input.modal_open:checked") === radio &&
      eligibleName(row) === name;
  }

  function amountPanel(radio) {
    const modal = only(radio.parentElement, ":scope > .entry_modal > .modal_wrap > .modal_content");
    const notice = modal && only(modal, ':scope > [x-data="confirmPopup"] > .page_popup');
    return { modal, notice };
  }

  // 初回とクリック直前には別々に読み取る。各回の中では表示と送信先の解析結果を共有する。
  function oneSeatLink(modal) {
    const panel = modal && only(modal, ":scope > .seat_select_modal");
    const heading = panel && only(panel, ":scope > h3");
    if (!heading || normalize(heading.textContent) !== "おまかせ席選択") return {};
    const list = only(panel, ".seat_select > ul.seat_select_li");
    if (!list) return {};
    let match;
    for (const link of list.querySelectorAll(":scope > li > a")) {
      const text = normalize(link.textContent);
      if (text !== "1席") continue;
      if (match) return { error: "「1席」が複数あり、選択先を特定できません。" };
      match = { link, text };
    }
    if (!match) return {};
    const href = match.link.getAttribute("href");
    return { ...match, href, destination: seatPostBackTarget(href) };
  }

  // サイトはログアウトなどにも同じダイアログを使う。指定の文言だけを対象にする。
  function retryButton(dialog) {
    const content = only(dialog, "#messageDialogContent");
    const button = only(dialog, "#messageDialogCloseButton");
    if (!visible(content) || label(content) !== SEAT_UNAVAILABLE_MESSAGE || !visible(button) ||
        !button.matches('button[type="button"]') || label(button) !== "閉じる" ||
        disabled(button) || !hitTest(button)) return null;
    return button;
  }

  // 一覧が差し替わらず、送信した席数画面が残っているときだけ、同じ行の閉じるラベルを押す。
  function closePrevious({ row, radio, radioId, modal }) {
    if (only(document, "input.modal_open:checked") !== radio || radio.id !== radioId ||
        !modal.isConnected || modal.closest("li") !== row || radio.closest("li") !== row) return false;
    const close = only(modal.parentElement, ":scope > label.close_label_black[for]");
    const control = close?.control;
    if (!visible(close) || disabled(close) || close.hasAttribute("onclick") ||
        !control?.matches('input.modal_close[type="radio"][name="modal_trigger"]:enabled:not([onclick])') ||
        control.id !== radioId.replace("modal_open_", "modal_close_") ||
        control.parentElement !== radio.parentElement) return false;
    clickLabel(close);
    return control.checked && !radio.checked;
  }

  return {
    openFirstSeat, eligibleName, sameSeat, amountPanel, oneSeatLink, retryButton, closePrevious,
    get activating() { return activating; }
  };
})();
