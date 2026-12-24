const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 実際の確認・席数選択処理に、同じ行のモーダルと手動で進められる時計を渡す。
function seatPage() {
  let now = 0;
  let timer;
  const messages = [];
  const clicks = [];
  const row = { isConnected: true };
  const box = { contains: node => node === modal };
  const radio = { id: "modal_open_1", checked: true, parentElement: box, closest: () => row };
  const modal = { isConnected: true, closest: () => row };
  const caption = { textContent: "注意事項を確認しました" };
  const input = {
    labels: [caption], matches: () => true, scrollIntoView() {},
    click() { clicks.push("確認"); input.checked = true; }
  };
  const button = {
    textContent: "次へ進む", scrollIntoView() {},
    click() { clicks.push("次へ"); }
  };
  const notice = {
    visible: true, contains: node => [caption, input, button].includes(node),
    classList: { contains: () => notice.visible }
  };
  const target = "ctl00$Main$SeatListItemRepeater$ctl01$SeatListItem$SeatAmountRepeater$ctl00$SeatAmountLinkButton";
  const link = {
    isConnected: true, textContent: "1席", parentElement: {}, matches: () => false,
    getAttribute: () => `javascript:__doPostBack('${target}$LinkButton','')`,
    scrollIntoView() {}, click() { clicks.push("1席"); }
  };
  const panel = {};
  const document = { body: {}, addEventListener() {}, querySelector() { return null; } };
  const controls = new Map([
    [document, { "input.modal_open:checked": radio }],
    [box, { ":scope > .entry_modal > .modal_wrap > .modal_content": modal }],
    [modal, { ":scope > .seat_select_modal": panel, ':scope > [x-data="confirmPopup"] > .page_popup': notice }],
    [panel, { ":scope > h3": { textContent: "おまかせ席選択" },
      ".seat_select > ul.seat_select_li": { querySelectorAll: () => [link] } }],
    [link.parentElement, { ':scope > input[type="hidden"][name$="$HdnAmount"]': { value: "1", name: target + "$HdnAmount" } }],
    [notice, { 'input[type="checkbox"]': input, 'p#js_close_btn.btn_03[x-bind="nextButton"]': button }]
  ]);
  const jraPage = {
    only: (node, selector) => controls.get(node)?.[selector],
    normalize: text => text, label: node => node.textContent,
    visible: node => !!node && node.visible !== false,
    disabled: node => node.disabled, hitTest: () => true,
    blocked: except => notice.visible && !notice.contains(except), loggedIn: () => true
  };
  const seat = { eventId: "202611120000009038", reception: "0920", token: "token", expiresAt: 120000 };
  const runtime = {
    async sendMessage({ type, token }) {
      messages.push(type);
      if (type === "amountReady") return amount.click({ token, expiresAt: now + 3000 });
      return { ok: true };
    }
  };
  const context = vm.createContext({
    document, jraPage, chrome: { runtime }, seatSelection: { eligibleName: () => "指定席A" },
    location: { href: `https://jra-tickets.jp/SeatKindSelect.aspx?event=${seat.eventId}&reception=0920` },
    MutationObserver: class { observe() {} },
    Date: { now: () => now },
    setTimeout(callback) { timer = callback; }, clearTimeout() { timer = null; }
  });
  for (const file of ["settings.js", "policy.js", "content.js", "seat-amount.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  const amount = vm.runInContext("seatAmount", context);
  assert.ok(amount.begin({ row, name: "指定席A", radio, button: { control: radio } }, seat));
  async function tick(time) {
    now = time;
    const callback = timer;
    timer = null;
    await callback?.();
  }
  return { tick, runtime, input, caption, button, notice, amount, clicks, messages, link };
}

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
  assert.deepEqual(clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(messages, ["seatNotice", "seatNotice", "amountReady"]);
});

test("注意事項が10秒間閉じなければ1回だけ再通知し、チェック済みの欄を外さない", async () => {
  const { tick, input, messages, clicks } = seatPage();
  input.checked = true;
  await tick(250);
  await tick(10249);
  assert.deepEqual(messages, ["seatNotice"]);
  await tick(10250);
  await tick(30250);
  assert.deepEqual(messages, ["seatNotice", "seatReminder"]);
  assert.deepEqual(clicks, ["次へ"]);
});

test("別の確認文、購入ボタン、異なる送信先、操作許可を待つ間の手動操作や中止では押さない", async () => {
  for (const change of [
    page => { page.caption.textContent = "購入内容を確認しました"; },
    page => { page.button.textContent = "購入する"; },
    page => { page.link.getAttribute = () => "別の送信先"; },
    page => { page.runtime.sendMessage = async () => ({ ok: false }); },
    page => { page.runtime.sendMessage = async () => { page.amount.cancel(); return { ok: true }; }; },
    page => { page.runtime.sendMessage = async () => {
      page.amount.userAction({ isTrusted: true, type: "pointerdown", target: page.input });
      return { ok: true };
    }; }
  ]) {
    const page = seatPage();
    change(page);
    await page.tick(250);
    await page.tick(500);
    assert.deepEqual(page.clicks, []);
  }
});
