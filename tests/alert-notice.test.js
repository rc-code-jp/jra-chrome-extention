const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 添付の席種選択画面に合わせ、通知の下にある確認欄とボタンの重なり順も再現する。
function seatPage() {
  const seat = { eventId: "202611130000009039", reception: "0920" };
  const location = { href: `https://jra-tickets.jp/SeatKindSelect.aspx?reception=0920&event=${seat.eventId}` };
  const window = {};
  window.top = window;
  const clicks = [];
  const listeners = {};
  let frame, target, observer;
  const node = (innerText = "", children = {}) => ({
    innerText, textContent: innerText, children,
    querySelectorAll(selector) { return children[selector] ? [children[selector]] : []; },
    closest() { return null; }, contains(item) { return item === this; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }),
    checkVisibility() { return !this.hidden; },
    scrollIntoView() { target = this; }
  });
  const host = {
    ...node(), attachShadow: () => ({ querySelector: () => ({ addEventListener() {} }) }),
    remove() { host.isConnected = false; }
  };
  const input = {
    ...node(), checked: false, matches: () => true, parentElement: node("注意事項を確認しました"),
    click() { clicks.push("確認"); input.checked = true; }
  };
  const button = {
    ...node("次へ進む"), disabled: true, closest: () => button.disabled ? button : null,
    click() { clicks.push("次へ"); }
  };
  const controls = node("", { 'input[type="checkbox"]': input, 'p#js_close_btn.btn_03[x-bind="nextButton"]': button });
  controls.contains = item => [input, input.parentElement, button].includes(item);
  const title = node("お知らせ");
  const notice = node("", {
    ":scope > .page_popup_inner > .tit_info > h2": title,
    ":scope > .page_popup_inner > .page_popup_close_btn": controls
  });
  notice.matches = () => true;
  const modal = node("", { ':scope > [x-data="confirmPopup"] > .page_popup': notice });
  const box = node("", { ":scope > .entry_modal > .modal_wrap > .modal_content": modal });
  const list = node();
  const radio = {
    id: "modal_open_14", checked: true, parentElement: box, closest: () => row,
    matches: selector => selector.startsWith("input.modal_open")
  };
  const trigger = {
    ...node("おまかせ席選択"), htmlFor: radio.id, control: radio, previousElementSibling: radio,
    closest: selector => selector === "li" ? row : null, hasAttribute: () => false
  };
  const mark = { classList: { contains: name => name === "seat_few" } };
  const type = node("スマートシート(Cブロック2階)", {
    ":scope > span:is(.seat_vacant, .seat_few, .seat_none)": mark
  });
  const row = node("", { ":scope > div.type": type, ':scope > .modal_box label.btn_01[x-bind="popupTrigger"][for]': trigger });
  row.closest = () => list;
  row.getAttribute = () => null;
  modal.closest = selector => selector === "li" ? row : null;
  const document = {
    ...node("", { "input.modal_open:checked": radio, "ul.seat_list.seat_kind_select": list, '[id="modal_open_14"]': radio }),
    body: node(), createElement: () => host, documentElement: { append() { host.isConnected = true; } },
    querySelector: () => null,
    elementsFromPoint: () => document.overlay ? [host, document.overlay, target] : [host, target],
    addEventListener(type, callback) { (listeners[type] ??= []).push(callback); }
  };
  const context = vm.createContext({
    document, window, location, chrome: { runtime: { id: "test" } }, getComputedStyle: () => ({}),
    requestAnimationFrame(callback) { frame = callback; },
    MutationObserver: class { constructor(callback) { observer = callback; } observe() {} }
  });
  for (const file of ["policy.js", "page.js", "content.js", "seat-selection.js", "seat-amount.js", "page-alert.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  const alert = vm.runInContext("ticketAlert", context);
  return {
    clicks, document, button, input, notice, title, radio, location, host,
    show: options => alert.show({ id: "watch-entry", seat, ...options }),
    allow: (id = "watch-entry") => alert.allowSeatNotice(id, seat),
    hide: () => alert.hide(),
    render() { observer(); const run = frame; frame = null; run?.(); },
    uncheck() {
      input.checked = false;
      for (const change of listeners.change) change({ target: input, isTrusted: true, type: "change" });
    }
  };
}

test("受付の通知が重なっても、開いた席の確認欄と有効になった次へ進むだけを一度ずつ押す", () => {
  const page = seatPage();
  page.show();
  page.render();
  page.render();
  assert.deepEqual(page.clicks, ["確認"]);
  page.button.disabled = false;
  page.render();
  page.render();
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
});

test("受付の帯を表示したまま席数選択が終了したときは、同じ通知に限って確認を続ける", () => {
  const page = seatPage();
  page.show({ seat: undefined });
  page.allow("old-entry");
  page.render();
  assert.deepEqual(page.clicks, []);
  page.allow();
  page.render();
  assert.deepEqual(page.clicks, ["確認"]);
  page.hide();
  page.allow();
  page.button.disabled = false;
  page.render();
  assert.deepEqual(page.clicks, ["確認"]);
  assert.equal(page.host.isConnected, false);
});

test("テスト通知や通知を閉じた後、別の受付・席・画面、サイト側の重なりでは操作しない", () => {
  for (const change of [
    page => page.hide(),
    page => { page.host.hidden = true; },
    page => { page.location.href = page.location.href.replace("0920", "0921"); },
    page => { page.location.href = page.location.href.replace("SeatKindSelect", "Order"); },
    page => { page.radio.checked = false; },
    page => { page.notice.hidden = true; },
    page => { page.title.innerText = "購入の確認"; },
    page => { page.button.innerText = "購入する"; },
    page => { page.document.overlay = {}; }
  ]) {
    const page = seatPage();
    page.show();
    change(page);
    page.render();
    assert.deepEqual(page.clicks, []);
  }
  const page = seatPage();
  page.show({ test: true });
  page.allow();
  page.render();
  assert.deepEqual(page.clicks, []);
});

test("受付通知を閉じたりチェックを外したりした場合は次へ進まない", () => {
  for (const action of ["hide", "uncheck"]) {
    const page = seatPage();
    page.show();
    page.render();
    page[action]();
    page.button.disabled = false;
    page.render();
    assert.deepEqual(page.clicks, ["確認"]);
  }
});
