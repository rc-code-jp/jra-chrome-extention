const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { worker } = require("./worker.js");

// 実際の確認・席数選択処理に、同じ行のモーダルと手動で進められる時計を渡す。
function seatPage({ delayLink = false, delayModal = false, rowIndex = 11, fromList = false } = {}) {
  let now = 0;
  let timer, nextDelay, observed, frame;
  const messages = [];
  const reasons = [];
  const clicks = [];
  const logs = [];
  const log = (...args) => logs.push(args.join(" "));
  const console = { info: log, warn: log, debug: log };
  const row = {
    isConnected: true, name: "指定席A", stock: "seat_few",
    get textContent() { return this.name; }, querySelectorAll: () => [], getAttribute: () => null
  };
  const type = { get innerText() { return row.name; } };
  const mark = { classList: { contains: name => name === row.stock } };
  const box = { contains: node => node === modal };
  const radio = {
    id: "modal_open_" + rowIndex, checked: !fromList, parentElement: box, closest: () => row,
    matches: selector => selector.startsWith("input.modal_open")
  };
  const open = {
    textContent: "おまかせ席選択", control: radio, htmlFor: radio.id, previousElementSibling: radio,
    closest: () => row, hasAttribute: () => false, scrollIntoView() {},
    click() {
      clicks.push("おまかせ");
      radio.checked = true;
      notice.visible = true;
      handlers.get("click")?.callback({ type: "click", target: radio, isTrusted: true });
    }
  };
  const modal = { isConnected: true, closest: () => row };
  const caption = { textContent: "注意事項を確認しました" };
  const input = {
    labels: [], parentElement: caption, matches: () => true, closest: () => notice, scrollIntoView() {},
    click() { clicks.push("確認"); input.checked = true; }
  };
  const button = {
    textContent: "次へ進む", closest: () => notice, hasAttribute: () => false, scrollIntoView() {},
    click() { clicks.push("次へ"); }
  };
  const notice = {
    visible: true, closest: () => notice, contains: node => [caption, input, button].includes(node),
    classList: { contains: name => name === "is_show" && (notice.show ?? notice.visible) }
  };
  // 添付の画面では同じ席種に1席と2席があり、注意事項が開いている間も両方存在する。
  function seatLink(value, index) {
    const target = `ctl00$Main$SeatListItemRepeater$ctl${String(rowIndex).padStart(2, "0")}$SeatListItem$SeatAmountRepeater$ctl0${index}$SeatAmountLinkButton`;
    return {
      isConnected: true, textContent: value + "席", parentElement: {}, matches: () => false,
      hiddenAmount: { value, name: target + "$HdnAmount" },
      getAttribute: () => `javascript:__doPostBack('${target}$LinkButton','')`,
      dispatchEvent(event) { dispatch(event, this); },
      scrollIntoView() {}, click() {
        clicks.push(value + "席");
        dispatch(new Event("click"), this);
        manager.handler?.(manager, {
          get_request: () => ({ get_body: () => "__EVENTTARGET=" + encodeURIComponent(target + "$LinkButton") })
        });
      }
    };
  }
  const links = ["1", "2"].map(seatLink);
  const [link] = links;
  const dialog = { visible: false };
  const errorText = { textContent: "指定された公演は購入することができません。" };
  const close = {
    textContent: "閉じる", matches: selector => selector === 'button[type="button"]',
    click() { clicks.push("閉じる"); dialog.visible = false; }
  };
  const panel = {};
  const handlers = new Map();
  function dispatch(event, target) {
    const handler = handlers.get(event.type);
    if (handler?.once) handlers.delete(event.type);
    handler?.callback({ target, detail: event.detail, defaultPrevented: event.defaultPrevented });
  }
  const document = {
    body: {}, querySelector: selector => selector === "input.modal_open:checked" && radio.checked ? radio : null,
    addEventListener(type, callback, options) { handlers.set(type, { callback, once: options?.once }); },
    removeEventListener(type) { handlers.delete(type); },
    dispatchEvent(event) { dispatch(event, this); },
    querySelectorAll: () => controls.has(box) && notice.isConnected !== false ? [input] : []
  };
  const controls = new Map([
    [document, {
      "input.modal_open:checked": radio, "#messageDialog": dialog, [`[id="${radio.id}"]`]: radio,
      "ul.seat_list.seat_kind_select": { querySelectorAll: () => [row] }
    }],
    [row, { ":scope > div.type": type, ':scope > .modal_box label.btn_01[x-bind="popupTrigger"][for]': open }],
    [type, { ":scope > span:is(.seat_vacant, .seat_few, .seat_none)": mark }],
    [dialog, { "#messageDialogContent": errorText, "#messageDialogCloseButton": close }],
    [box, { ":scope > .entry_modal > .modal_wrap > .modal_content": modal }],
    [modal, { ":scope > .seat_select_modal": panel, ':scope > [x-data="confirmPopup"] > .page_popup': notice }],
    [panel, { ":scope > h3": { textContent: "おまかせ席選択" },
      ".seat_select > ul.seat_select_li": { querySelectorAll: () => links } }],
    ...links.map(item => [item.parentElement, { ':scope > input[type="hidden"][name$="$HdnAmount"]': item.hiddenAmount }]),
    [notice, { 'input[type="checkbox"]': input, 'p[x-bind="nextButton"], button[type="button"][x-bind="nextButton"]': button }]
  ]);
  const jraPage = {
    only: (node, selector) => controls.get(node)?.[selector],
    normalize: text => text, label: node => node.textContent,
    visible: node => !!node && node.visible !== false,
    disabled: node => node.disabled, hitTest: node => !node.covered,
    blocked: except => (notice.visible && !notice.contains(except)) || (dialog.visible && except !== dialog),
    loggedIn: () => true
  };
  const seat = { eventId: "202611130000009039", reception: "0920", token: "token", expiresAt: 120000 };
  const manager = {
    add_beginRequest(handler) { this.handler = handler; },
    remove_beginRequest() { this.handler = null; },
    get_isInAsyncPostBack: () => false
  };
  const main = vm.createContext({
    console, document, Event, URLSearchParams, Date: { now: () => now }, setTimeout, clearTimeout,
    window: { __doPostBack() {}, Sys: { WebForms: { PageRequestManager: { getInstance: () => manager } } } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "seat-submit.js"), "utf8"), main);
  const runtime = {
    id: "test",
    async sendMessage({ type, requestId, reason }) {
      messages.push(type);
      if (reason) reasons.push(reason);
      if (type === "amountReady") {
        this.requestId = requestId;
        this.result = await main.submitOneSeat(requestId, now + 3000);
        return this.result;
      }
      return { ok: true };
    }
  };
  const context = vm.createContext({
    window: { addEventListener() {} }, requestAnimationFrame(callback) { frame = callback; },
    console, document, jraPage, crypto, CustomEvent, chrome: { runtime }, ticketAlert: { isTarget: () => false },
    location: { href: `https://jra-tickets.jp/SeatKindSelect.aspx?reception=0920&event=${seat.eventId}` },
    MutationObserver: class { constructor(callback) { observed = callback; } observe() {} },
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback, delay) { timer = callback; nextDelay = delay; }, clearTimeout() { timer = null; }
  });
  context.window.top = context.window;
  for (const file of ["settings.js", "extension-context.js", "policy.js", "content.js", "seat-selection.js", "seat-amount.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  const amount = vm.runInContext("seatAmount", context);
  const initialModal = controls.get(box);
  if (delayModal) controls.delete(box);
  if (delayLink) links.shift();
  if (fromList) notice.visible = false;
  else assert.ok(amount.begin({ row, name: row.name, radio, button: open }, seat));
  function redraw(index = 0) {
    const replacement = seatLink("1", index);
    controls.set(replacement.parentElement, {
      ':scope > input[type="hidden"][name$="$HdnAmount"]': replacement.hiddenAmount
    });
    if (links.includes(link)) links.splice(links.indexOf(link), 1);
    link.isConnected = false;
    links.push(replacement);
    return replacement;
  }
  async function tick(time) {
    now = time;
    const callback = timer;
    timer = null;
    await callback?.();
  }
  return {
    tick, runtime, input, caption, button, notice, amount, clicks, messages, reasons, link, links, radio, row,
    main, manager, logs, dialog, errorText, close, context, controls, modal, seat,
    get delay() { return timer ? nextDelay : null; },
    render() { observed(); this.flushFrame(); },
    flushFrame() { const run = frame; frame = null; run?.(); },
    press(target) { handlers.get("pointerdown").callback({ type: "pointerdown", isTrusted: true, target }); },
    finishTransition(time) {
      now = time;
      notice.visible = false;
      dispatch(new Event("transitionend"), notice);
    },
    redraw, showModal() { controls.set(box, initialModal); },
    removeNotice() {
      notice.visible = false;
      notice.isConnected = false;
      delete controls.get(modal)[':scope > [x-data="confirmPopup"] > .page_popup'];
    }
  };
}

// 受付後の遷移から開始し、再試行も本番のワーカーと一覧の探索処理を通す。
async function openSeatList() {
  const page = seatPage({ fromList: true });
  const { context, runtime, main, seat } = page;
  const background = worker();
  const { chrome, receive } = background;
  background.context.Date = context.Date;
  const tab = { id: 1, url: context.location.href };
  const sender = { tab, url: tab.url, frameId: 0, documentId: "list" };
  await chrome.storage.session.set({ 1: {
    id: "watch", phase: "done", message: "受付済み",
    seat: { step: "open", sourceDocumentId: "event", eventId: seat.eventId, reception: seat.reception, expiresAt: 30000 }
  } });
  let onMessage;
  runtime.onMessage = { addListener(handler) { onMessage = handler; } };
  runtime.sendMessage = message => new Promise(resolve => receive(message, sender, resolve));
  chrome.tabs.get = async () => tab;
  chrome.tabs.sendMessage = (id, message) => new Promise(resolve => onMessage(message, {}, resolve));
  chrome.scripting = { executeScript: async ({ args }) => [{ result: await main.submitOneSeat(...args) }] };
  context.performance = { getEntriesByType: () => [{ type: "navigate" }] };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "monitor.js"), "utf8"), context);
  await new Promise(setImmediate);
  page.state = async () => (await chrome.storage.session.get("1"))[1];
  return page;
}

test("一覧からの再選択で、更新された席名・満席・注意事項の手動チェックを引き継ぐ", async () => {
  for (const scenario of ["retry", "sold", "manual"]) {
    const page = await openSeatList();
    const { tick, clicks, notice, input, dialog, radio, row, state } = page;
    const first = (await state()).seat;
    assert.equal(first.name, "指定席A");
    assert.equal(page.delay, 250);
    if (scenario === "manual") {
      page.press(input);
      input.checked = true;
    }
    await tick(250);
    await tick(500);
    notice.visible = false;
    await tick(750);
    await tick(1150);
    assert.equal(page.delay, 100);
    await tick(1250);
    assert.equal((await state()).seat.step, "result");
    radio.checked = false;
    row.name = "指定席B";
    if (scenario === "sold") row.stock = "seat_none";
    page.redraw();
    dialog.visible = true;
    // 常時監視が結果確認のタイマーより先に動いても、再試行の契機を失わない。
    page.render();
    assert.equal(dialog.visible, true);
    await tick(1500);
    page.render();
    await tick(1750);
    assert.deepEqual(clicks, ["おまかせ", ...(scenario === "manual" ? [] : ["確認"]), "次へ", "1席", "閉じる",
      ...(scenario === "retry" ? ["おまかせ"] : [])]);
    const next = await state();
    if (scenario === "retry") {
      assert.equal(next.seat.name, "指定席B");
      assert.equal(next.seat.expiresAt, first.expiresAt);
      assert.notEqual(next.seat.token, first.token);
      await tick(2000);
      notice.visible = false;
      await tick(2250);
      await tick(2750);
      assert.deepEqual(clicks.slice(-2), ["次へ", "1席"]);
      assert.equal((await state()).seat.step, "result");
    } else {
      assert.equal(next.seat, null);
      assert.equal(page.delay, null);
      assert.match(next.message, scenario === "manual" ? /手動操作/ : /通常席/);
    }
  }
});

async function submittedPage() {
  const page = seatPage();
  page.notice.visible = false;
  await page.tick(250);
  await page.tick(750);
  assert.deepEqual(page.clicks, ["1席"]);
  page.dialog.visible = true;
  return page;
}

test("送信先の解析は判定ごとに一度だけ行い、クリック直前には再確認する", async () => {
  const { context, tick, notice, clicks } = seatPage();
  const parse = context.seatPostBackTarget;
  let calls = 0;
  context.seatPostBackTarget = href => {
    calls++;
    return parse(href);
  };
  notice.visible = false;
  await tick(250);
  assert.equal(calls, 1);
  await tick(750);
  assert.equal(calls, 3);
  assert.deepEqual(clicks, ["1席"]);
});

test("指定のエラーを閉じ、通信完了と非表示を確認してから再び注意事項と新しい1席を選択する", async () => {
  const page = await submittedPage();
  const { tick, amount, runtime, seat, row, radio, clicks, messages, dialog, notice } = page;
  const send = runtime.sendMessage.bind(runtime);
  runtime.sendMessage = async message => {
    if (message.type === "retrySeat") {
      assert.equal(dialog.visible, false);
      assert.equal(amount.takeRetry("古い許可"), false);
      assert.ok(amount.takeRetry(message.token));
      assert.equal(amount.takeRetry(message.token), false);
      clicks.push("おまかせ");
      page.redraw();
      notice.visible = true;
      assert.ok(amount.begin({ row, name: row.name, radio, button: { control: radio } }, { ...seat, token: "新しい許可" }));
    }
    return send(message);
  };
  assert.equal(amount.takeRetry(seat.token), false);
  await tick(1000);
  assert.deepEqual(clicks, ["1席", "閉じる"]);
  page.main.document.querySelector = selector => selector.includes("close-when-bfc") ? {} : null;
  await tick(1250);
  assert.deepEqual(messages, ["amountReady"]);
  page.main.document.querySelector = () => null;
  await tick(1500);
  await tick(1750);
  await tick(2000);
  notice.visible = false;
  await tick(2250);
  await tick(2750);
  await tick(3000);
  assert.deepEqual(clicks, ["1席", "閉じる", "おまかせ", "確認", "次へ", "1席"]);
  assert.deepEqual(messages, ["amountReady", "retrySeat", "amountReady"]);
});

test("手動選択時も指定のエラーは表示のたびに一度だけ閉じ、席を選び直さない", () => {
  const page = seatPage({ fromList: true });
  page.radio.checked = true;
  page.dialog.visible = true;
  page.render();
  assert.equal(page.dialog.visible, false);
  page.dialog.visible = true;
  page.close.click = () => page.clicks.push("閉じる");
  page.render();
  page.render();
  assert.deepEqual(page.clicks, ["閉じる", "閉じる"]);
  assert.deepEqual(page.messages, []);
  assert.equal(page.delay, null);
});

test("対象外の本文やボタンは操作せず、対象のボタンが押せるようになったら閉じる", () => {
  const page = seatPage({ fromList: true });
  page.dialog.visible = true;
  for (const [node, key, value] of [
    [page.errorText, "textContent", "ログアウトしました。"],
    [page.errorText, "textContent", page.errorText.textContent + "再ログインしてください。"],
    [page.errorText, "visible", false],
    [page.close, "textContent", "購入する"],
    [page.close, "covered", true],
    [page.close, "disabled", true]
  ]) {
    const previous = node[key];
    node[key] = value;
    page.render();
    node[key] = previous;
  }
  assert.deepEqual(page.clicks, []);
  page.render();
  assert.deepEqual(page.clicks, ["閉じる"]);
});

test("送信前からのエラーや自動選択の中止後は、指定のエラーを閉じるだけにする", async () => {
  const before = seatPage();
  before.notice.visible = false;
  before.dialog.visible = true;
  before.render();
  await before.tick(250);
  await before.tick(750);
  before.render();
  assert.deepEqual(before.clicks, ["閉じる"]);
  assert.deepEqual(before.messages, ["amountCancel"]);
  const after = await submittedPage();
  after.render();
  after.amount.cancel();
  // 中止後にDOMの変化がなくても、残っていたエラーを閉じる。
  after.flushFrame();
  await after.tick(1000);
  assert.deepEqual(after.clicks, ["1席", "閉じる"]);
  assert.deepEqual(after.messages, ["amountReady"]);
});

test("ワーカーからの応答より先にエラーが表示されても、送信開始を確認した場合だけ再試行する", async () => {
  for (const confirmed of [true, false]) {
    const page = seatPage();
    page.notice.visible = false;
    const send = page.runtime.sendMessage.bind(page.runtime);
    page.runtime.sendMessage = async message => {
      const result = await send(message);
      if (message.type !== "amountReady") return result;
      page.radio.checked = false;
      page.dialog.visible = true;
      page.render();
      return confirmed ? result : null;
    };
    await page.tick(250);
    await page.tick(750);
    assert.deepEqual(page.clicks, ["1席"]);
    page.flushFrame();
    await page.tick(1000);
    await page.tick(1250);
    assert.deepEqual(page.clicks, ["1席", "閉じる"]);
    assert.deepEqual(page.messages, confirmed ? ["amountReady", "retrySeat"] : ["amountReady"]);
  }
});

test("別の文言、不正な閉じるボタン、手動操作、画面移動では席数選択側は閉じずに終了する", async () => {
  for (const change of [
    page => { page.errorText.textContent += "ログアウトしました。"; },
    page => { page.close.textContent = "購入する"; },
    page => { page.close.matches = () => false; },
    page => { page.close.covered = true; },
    page => { page.close.disabled = true; },
    page => page.amount.userAction({ type: "pointerdown", target: page.close, isTrusted: true }),
    page => { page.context.location.href = "https://jra-tickets.jp/Next.aspx"; },
    page => { delete page.runtime.id; }
  ]) {
    const page = await submittedPage();
    change(page);
    await page.tick(1000);
    await page.tick(1250);
    assert.deepEqual(page.clicks, ["1席"]);
    assert.ok(!page.messages.includes("retrySeat"));
  }
});

test("エラーが閉じない、閉じた直後に中止、時間切れのときは再試行しない", async () => {
  for (const change of ["stuck", "manual", "cancel", "expired"]) {
    const page = await submittedPage();
    if (change === "stuck") page.close.click = () => page.clicks.push("閉じる");
    await page.tick(1000);
    if (change === "manual") page.amount.userAction({ type: "keydown", target: {}, isTrusted: true });
    if (change === "cancel") page.amount.cancel();
    await page.tick(change === "expired" ? page.seat.expiresAt : 1250);
    page.render();
    await page.tick(120250);
    assert.deepEqual(page.clicks, ["1席", "閉じる"]);
    assert.ok(!page.messages.includes("retrySeat"));
  }
});

test("エラーの背後に残る席数画面は、自動で開いた同じ席の閉じるラベルだけを押す", async () => {
  for (const same of [true, false]) {
    const page = await submittedPage();
    const { radio, modal, controls, context, amount, clicks, messages } = page;
    const control = { id: same ? "modal_close_11" : "modal_close_12", parentElement: radio.parentElement, matches: () => true };
    modal.parentElement = {};
    controls.set(modal.parentElement, { ":scope > label.close_label_black[for]": {
      control, hasAttribute: () => false, click() {
        clicks.push("席数画面を閉じる");
        radio.checked = false;
        control.checked = true;
        amount.userAction({ type: "change", target: control, isTrusted: true });
      }
    } });
    context.document.querySelector = selector => selector === "input.modal_open:checked" && radio.checked ? radio : null;
    await page.tick(1000);
    await page.tick(1250);
    await page.tick(1500);
    assert.deepEqual(clicks, same ? ["1席", "閉じる", "席数画面を閉じる"] : ["1席", "閉じる"]);
    assert.deepEqual(messages, ["amountReady", same ? "retrySeat" : "amountCancel"]);
  }
});

test("席数画面や「1席」が遅れて表示されても、同じ席種のボタンを一度だけ押す", async () => {
  for (const delayModal of [false, true]) {
    const page = seatPage({ delayLink: true, delayModal });
    page.notice.visible = false;
    await page.tick(250);
    page.showModal();
    await page.tick(1500);
    assert.deepEqual(page.messages, []);
    page.redraw();
    await page.tick(1750);
    await page.tick(2000);
    assert.deepEqual(page.clicks, ["1席"]);
    assert.deepEqual(page.messages, ["amountReady"]);
  }
});

test("「1席」の描画を待たずに注意事項を確認し、閉じた後に現れた「1席」を一度だけ押す", async () => {
  const page = seatPage({ delayLink: true });
  page.button.disabled = true;
  await page.tick(250);
  await page.tick(500);
  assert.deepEqual(page.clicks, ["確認"]);
  page.button.disabled = false;
  await page.tick(750);
  await page.tick(1000);
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
  page.removeNotice();
  await page.tick(1250);
  assert.deepEqual(page.messages, []);
  page.redraw();
  await page.tick(1500);
  await page.tick(1750);
  assert.deepEqual(page.clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(page.messages, ["amountReady"]);
});

test("注意事項を閉じた後、再描画中に一度消えた「1席」を再取得する", async () => {
  const page = seatPage();
  await page.tick(250);
  await page.tick(500);
  page.removeNotice();
  page.link.isConnected = false;
  page.links.shift();
  await page.tick(750);
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
  page.link.click = () => assert.fail("古いボタンを押しました");
  page.redraw();
  await page.tick(1000);
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
  await page.tick(1250);
  assert.deepEqual(page.clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(page.messages, ["amountReady"]);
});

test("再描画されたリンクに送信先と席数がそろうまでクリック許可を使わない", async () => {
  const page = seatPage();
  page.notice.visible = false;
  const replacement = page.redraw();
  const getAttribute = replacement.getAttribute;
  replacement.getAttribute = () => null;
  await page.tick(250);
  replacement.getAttribute = getAttribute;
  replacement.hiddenAmount.disabled = true;
  await page.tick(500);
  assert.deepEqual(page.messages, []);
  replacement.hiddenAmount.disabled = false;
  await page.tick(750);
  assert.deepEqual(page.clicks, ["1席"]);
  assert.deepEqual(page.messages, ["amountReady"]);
});

test("遅れて表示された「1席」も最初の送信先を保持し、別の有効な送信先に切り替えない", async () => {
  const page = seatPage({ delayLink: true });
  page.notice.visible = false;
  page.redraw().covered = true;
  await page.tick(250);
  page.links.pop();
  page.redraw(3);
  await page.tick(500);
  assert.deepEqual(page.messages, ["amountCancel"]);
  assert.match(page.reasons[0], /送信先/);
  assert.deepEqual(page.clicks, []);
});

test("クリック許可の応答中に再描画されたときも、同じ送信先だけを一度押す", async () => {
  for (const index of [0, 3]) {
    const page = seatPage();
    page.notice.visible = false;
    const send = page.runtime.sendMessage;
    page.runtime.sendMessage = message => {
      if (message.type === "amountReady") page.redraw(index);
      return send(message);
    };
    await page.tick(250);
    await page.tick(500);
    await page.tick(750);
    assert.deepEqual(page.clicks, index === 0 ? ["1席"] : []);
    assert.deepEqual(page.messages, ["amountReady"]);
  }
});

test("再描画後に席種、席数、送信先が変わった場合や候補が複数ある場合は理由を伝えて中止する", async () => {
  for (const [change, reason] of [
    [page => { page.row.name = "指定席B"; }, /席種/],
    [page => { page.redraw().hiddenAmount.value = "2"; }, /席数/],
    [page => page.redraw(3), /送信先/],
    [page => { page.links[1].textContent = "1席"; }, /複数/]
  ]) {
    const page = seatPage();
    page.notice.visible = false;
    change(page);
    await page.tick(250);
    await page.tick(500);
    assert.deepEqual(page.messages, ["amountCancel"]);
    assert.match(page.reasons[0], reason);
    assert.deepEqual(page.clicks, []);
  }
});

test("「1席」が出ないまま期限を迎えた場合は一度だけ報告し、その後も押さない", async () => {
  const page = seatPage({ delayLink: true });
  page.notice.visible = false;
  await page.tick(119999);
  await page.tick(120000);
  page.redraw();
  await page.tick(120250);
  assert.deepEqual(page.messages, ["amountCancel"]);
  assert.match(page.reasons[0], /時間切れ/);
  assert.deepEqual(page.clicks, []);
});

test("注意事項を1回チェックし、次へ進むボタンの有効化とポップアップが閉じるのを待って1席を選ぶ", async () => {
  const { tick, button, notice, clicks, messages } = seatPage();
  button.disabled = true;
  await tick(250);
  await tick(500);
  assert.deepEqual(clicks, ["確認"]);
  button.disabled = false;
  await tick(750);
  await tick(1000);
  assert.deepEqual(clicks, ["確認", "次へ"]);
  notice.visible = false;
  await tick(1250);
  await tick(1749);
  assert.deepEqual(clicks, ["確認", "次へ"]);
  await tick(1750);
  assert.deepEqual(clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(messages, ["amountReady"]);
});

test("拡張が無効になったら確認欄や1席を押さない", async () => {
  const page = seatPage();
  delete page.runtime.id;
  await page.tick(250);
  page.notice.visible = false;
  await page.tick(500);
  assert.deepEqual(page.messages, []);
  assert.deepEqual(page.clicks, []);
  assert.ok(page.main.submitOneSeat("無効", 3000).error);
});

test("同じ注意事項を手動でチェックした場合も、有効になった「次へ進む」から1席まで進む", async () => {
  const { tick, input, button, notice, amount, clicks, messages } = seatPage();
  const act = type => amount.userAction({ type, target: input, isTrusted: true });
  act("pointerdown");
  input.checked = true;
  act("click");
  act("change");
  button.disabled = true;
  await tick(500);
  assert.deepEqual(clicks, []);
  button.disabled = false;
  await tick(750);
  assert.deepEqual(clicks, ["次へ"]);
  notice.show = false;
  await tick(1000);
  assert.deepEqual(messages, []);
  notice.visible = false;
  await tick(1250);
  await tick(1500);
  await tick(1750);
  assert.deepEqual(clicks, ["次へ", "1席"]);
  assert.deepEqual(messages, ["amountReady"]);
});

test("注意事項が閉じ、1席が有効になって重なりもなくなるまでクリック許可を使わない", async () => {
  const { tick, notice, link, clicks, messages } = seatPage();
  await tick(250);
  await tick(500);
  notice.show = false;
  await tick(750);
  notice.visible = false;
  link.disabled = true;
  await tick(1000);
  link.disabled = false;
  link.covered = true;
  await tick(1250);
  assert.deepEqual(messages, []);
  link.covered = false;
  await tick(1500);
  await tick(1750);
  assert.deepEqual(clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(messages, ["amountReady"]);
});

test("手動でチェックを外したら自動で入れ直さず、1席も押さない", async () => {
  const { tick, notice, input, amount, clicks, messages } = seatPage();
  await tick(250);
  amount.userAction({ type: "pointerdown", target: input, isTrusted: true });
  input.checked = false;
  amount.userAction({ type: "change", target: input, isTrusted: true });
  notice.visible = false;
  await tick(500);
  assert.deepEqual(clicks, ["確認"]);
  assert.deepEqual(messages, ["amountCancel"]);
});

test("重なりを待つ間のモーダル閉鎖・送信先変更・期限切れでは選択を中止する", async () => {
  for (const [change, time] of [
    [page => { page.radio.checked = false; }, 500],
    [page => { page.link.getAttribute = () => "#"; }, 500],
    [() => {}, 120000]
  ]) {
    const page = seatPage();
    page.notice.visible = false;
    page.link.covered = true;
    await page.tick(250);
    change(page);
    page.link.covered = false;
    await page.tick(time);
    assert.deepEqual(page.clicks, []);
    assert.deepEqual(page.messages, ["amountCancel"]);
  }
});

test("席種の番号や席数の順序が変わっても1席を一度だけ押し、許可を再利用しない", async () => {
  for (const rowIndex of [0, 4, 11, 19, 105]) {
    const { tick, notice, links, clicks, messages, main, runtime, manager } = seatPage({ rowIndex });
    notice.visible = false;
    links.reverse();
    await tick(250);
    await tick(750);
    assert.equal(runtime.result.started, "request");
    assert.equal(manager.handler, null);
    assert.ok(main.submitOneSeat(runtime.requestId, 3000).error);
    assert.deepEqual(messages, ["amountReady"]);
    assert.deepEqual(clicks, ["1席"]);
  }
});

test("閉じる演出と再表示が終わってから連続で500ミリ秒待つ", async () => {
  const { tick, notice, clicks, messages } = seatPage();
  await tick(250);
  await tick(500);
  notice.show = false;
  await tick(750);
  notice.visible = false;
  await tick(1000);
  notice.visible = true;
  await tick(1250);
  notice.visible = false;
  await tick(1500);
  await tick(1999);
  assert.deepEqual(messages, []);
  await tick(2000);
  assert.deepEqual(clicks, ["確認", "次へ", "1席"]);
});

test("定期確認の間に演出が終わった場合、その時刻から500ミリ秒後に1席を押す", async () => {
  const { tick, finishTransition, clicks, notice } = seatPage();
  await tick(250);
  await tick(500);
  notice.show = false;
  await tick(750);
  finishTransition(900);
  await tick(1000);
  await tick(1250);
  assert.deepEqual(clicks, ["確認", "次へ"]);
  await tick(1400);
  assert.deepEqual(clicks, ["確認", "次へ", "1席"]);
});

test("別の通信が終わったら同じ1席だけを押し、待機中のログを繰り返さない", async () => {
  const page = seatPage({ rowIndex: 3 });
  const { notice, manager, tick, clicks, runtime, logs } = page;
  notice.visible = false;
  manager.get_isInAsyncPostBack = () => true;
  await tick(250);
  await tick(750);
  assert.equal(runtime.result.busy, true);
  assert.equal(page.delay, 500);
  await tick(1250);
  await tick(1750);
  assert.deepEqual(clicks, []);
  assert.equal(logs.filter(entry => entry.includes("別の通信")).length, 1);
  manager.get_isInAsyncPostBack = () => false;
  await tick(2250);
  await tick(2750);
  assert.equal(runtime.result.started, "request");
  assert.deepEqual(clicks, ["1席"]);
  assert.ok(logs.some(entry => /\d\d:\d\d:00\.250 modal_open_3 \+250ms.*「1席」を検出/.test(entry)));
  assert.ok(logs.some(entry => entry.includes("click() を実行")));
  assert.ok(logs.some(entry => entry.includes("対象の非同期通信")));
  assert.ok(logs.every(entry => entry.includes("[JRA 1席]") && !entry.includes(runtime.requestId) &&
    !/token|__EVENTTARGET|https:|SeatAmountRepeater/.test(entry)));
});

test("通信待ちの間に手動操作、席種の変更、時間切れがあれば押さない", async () => {
  for (const action of ["manual", "row", "timeout"]) {
    const { notice, manager, tick, clicks, messages, amount, link, row } = seatPage();
    notice.visible = false;
    manager.get_isInAsyncPostBack = () => true;
    await tick(250);
    await tick(750);
    if (action === "manual") amount.userAction({ target: link, type: "pointerdown", isTrusted: true });
    if (action === "row") row.name = "別の席";
    manager.get_isInAsyncPostBack = () => false;
    await tick(action === "timeout" ? 120000 : 1250);
    assert.deepEqual(messages, ["amountReady", "amountCancel"]);
    assert.deepEqual(clicks, []);
  }
});

test("処理中表示が消えてから再判定する。送信機能がなければ押さない", async () => {
  for (const missing of [true, false]) {
    const { notice, main, tick, clicks, messages, runtime } = seatPage();
    notice.visible = false;
    if (missing) delete main.window.__doPostBack;
    const progress = { visible: true };
    main.document.querySelector = selector => selector.includes("close-when-bfc") && progress.visible ? progress : null;
    await tick(250);
    await tick(750);
    await tick(1000);
    assert.deepEqual(messages, ["siteBusy"]);
    progress.visible = false;
    await tick(1250);
    assert.deepEqual(clicks, missing ? [] : ["1席"]);
    if (missing) assert.match(runtime.result.error, /送信処理/);
  }
});

test("無反応や別の送信先への通信でクリック済みにせず、監視を解除する", async () => {
  for (const other of [true, false]) {
    const { tick, notice, link, main, manager, runtime, clicks } = seatPage();
    notice.visible = false;
    main.setTimeout = callback => setImmediate(callback);
    main.clearTimeout = clearImmediate;
    link.click = () => {
      clicks.push("1席");
      if (other) manager.handler(manager, {
        get_request: () => ({ get_body: () => "__EVENTTARGET=ctl00%24BtnLogout" }),
        get_postBackElement: () => link
      });
    };
    await tick(250);
    await tick(750);
    assert.equal(runtime.result.outcome, "no-event");
    assert.equal(manager.handler, null);
    assert.deepEqual(clicks, ["1席"]);
  }
});

test("イベント後の無応答、既定の動作の取り消し、クリック時の例外を区別し、再度押さない", async () => {
  for (const outcome of ["no-request", "prevented", "click-error"]) {
    const { tick, notice, link, main, runtime, clicks, manager } = seatPage();
    notice.visible = false;
    main.setTimeout = callback => setImmediate(callback);
    main.clearTimeout = clearImmediate;
    link.click = () => {
      clicks.push("1席");
      if (outcome === "click-error") throw new Error("クリック失敗");
      const event = new Event("click", { cancelable: true });
      if (outcome === "prevented") event.preventDefault();
      link.dispatchEvent(event);
    };
    await tick(250);
    await tick(750);
    await tick(1250);
    assert.equal(runtime.result.outcome, outcome);
    assert.equal(manager.handler, null);
    assert.deepEqual(clicks, ["1席"]);
  }
});

test("非同期通信のイベントがない場合は、処理中の表示を確認する", async () => {
  const { tick, notice, link, main, runtime } = seatPage();
  notice.visible = false;
  delete main.window.Sys;
  let processing = false;
  const progress = {
    parentElement: {}, get visible() { return processing; },
    getBoundingClientRect: () => ({ height: 200 }), checkVisibility: () => processing
  };
  main.document.querySelector = selector => selector.includes("close-when-bfc") ? progress : null;
  let observe;
  main.MutationObserver = class {
    constructor(callback) { observe = callback; }
    observe(node) { assert.equal(node, progress.parentElement); }
    disconnect() { observe = null; }
  };
  link.click = () => { processing = true; observe(); };
  await tick(250);
  await tick(750);
  assert.equal(runtime.result.started, "progress");
  assert.equal(observe, null);
});

test("1席のクリック許可を待つ間に画面が変わったら、クリックも再送もしない", async () => {
  for (const change of [
    page => { page.link.hiddenAmount.value = "2"; },
    page => { page.link.getAttribute = page.links[1].getAttribute; },
    page => { page.links[1].textContent = "1席"; },
    page => { page.link.covered = true; },
    page => { page.link.disabled = true; },
    page => { page.notice.show = true; },
    page => { page.notice.visible = true; },
    page => page.amount.userAction({ type: "pointerdown", target: page.links[1], isTrusted: true })
  ]) {
    const page = seatPage();
    page.notice.visible = false;
    const send = page.runtime.sendMessage;
    page.runtime.sendMessage = message => {
      if (message.type === "amountReady") change(page);
      return send(message);
    };
    await page.tick(250);
    await page.tick(500);
    await page.tick(750);
    assert.deepEqual(page.clicks, []);
    assert.equal(page.messages.filter(type => type === "amountReady").length, 1);
  }
});

test("注意事項が10秒間閉じなければ確認待ちを一度だけワーカーへ報告し、チェック済みの欄を外さない", async () => {
  const { tick, input, messages, clicks } = seatPage();
  input.checked = true;
  await tick(250);
  await tick(10249);
  assert.deepEqual(messages, []);
  await tick(10250);
  await tick(30250);
  assert.deepEqual(messages, ["noticeWaiting"]);
  assert.deepEqual(clicks, ["次へ"]);
});

test("購入内容の確認や購入ボタンは自動で操作しない", async () => {
  for (const change of [
    page => { page.caption.textContent = "購入内容を確認しました"; },
    page => { page.button.textContent = "購入する"; }
  ]) {
    const page = seatPage();
    change(page);
    await page.tick(250);
    await page.tick(500);
    assert.deepEqual(page.clicks, []);
  }
});

test("1席の送信先に異常があっても確認処理は独立し、席数は送信しない", async () => {
  const page = seatPage();
  page.link.getAttribute = () => "別の送信先";
  await page.tick(250);
  assert.deepEqual(page.messages, ["amountCancel"]);
  assert.deepEqual(page.clicks, ["確認"]);
  assert.match(page.reasons[0], /送信先/);
});
