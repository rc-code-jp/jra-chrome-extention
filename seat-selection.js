const seatSelection = (() => {
  const { label, only, visible, disabled, blocked, loggedIn, hitTest } = jraPage;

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

  function seatInRow(row, opened = false) {
    const name = eligibleName(row);
    if (!name) return null;
    const button = only(row, ':scope > .modal_box label.btn_01[x-bind="popupTrigger"][for]');
    if (!visible(button) || disabled(button) || label(button) !== "おまかせ席選択" ||
        button.closest("li") !== row || button.hasAttribute("onclick")) return null;

    // ラベルが別の席のラジオボタンを開かないことも確認する。
    const radio = button.control;
    if (!/^modal_open_[0-9]+$/.test(button.htmlFor) ||
        !radio?.matches('input.modal_open[type="radio"][name="modal_trigger"]:enabled') ||
        radio !== button.previousElementSibling || radio.checked !== opened ||
        radio.matches('[aria-disabled="true" i], [onclick], [inert], .btn_off, .disabled, .aspNetDisabled') ||
        only(document, `[id="${button.htmlFor}"]`) !== radio) return null;
    return { name, button, radio, row };
  }

  function openedSeat(seat) {
    if (window !== window.top || !isSeatDestination(seat, location.href)) return null;
    const radio = only(document, "input.modal_open:checked");
    const row = radio?.closest("li");
    const list = only(document, "ul.seat_list.seat_kind_select");
    if (!row || !list || row.closest("ul") !== list) return null;
    const opened = seatInRow(row, true);
    return opened?.radio === radio ? opened : null;
  }

  function firstSeat(seat) {
    if (window !== window.top || !isSeatDestination(seat, location.href) ||
        document.querySelector("input.modal_open:checked") || blocked() ||
        loggedIn(label(document.body)) === false) return null;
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
    current.button.click();
    return { clicked: true, ...current };
  }

  return { openFirstSeat, openedSeat, eligibleName };
})();
