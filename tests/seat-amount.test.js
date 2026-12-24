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
  const radio = { id: "modal_open_11", checked: true, parentElement: box, closest: () => row };
  const modal = { isConnected: true, closest: () => row };
  const caption = { textContent: "注意事項を確認しました" };
  const input = {
    labels: [], parentElement: caption, matches: () => true, scrollIntoView() {},
    click() { clicks.push("確認"); input.checked = true; }
  };
  const button = {
    textContent: "次へ進む", scrollIntoView() {},
    click() { clicks.push("次へ"); }
  };
  const notice = {
    visible: true, contains: node => [caption, input, button].includes(node),
    classList: { contains: name => name === "is_show" && (notice.show ?? notice.visible) }
  };
  // 添付の画面では同じ席種に1席と2席があり、注意事項が開いている間も両方存在する。
  const links = ["1", "2"].map((value, index) => {
    const target = `ctl00$Main$SeatListItemRepeater$ctl11$SeatListItem$SeatAmountRepeater$ctl0${index}$SeatAmountLinkButton`;
    return {
      isConnected: true, textContent: value + "席", parentElement: {}, matches: () => false,
      hiddenAmount: { value, name: target + "$HdnAmount" },
      getAttribute: () => `javascript:__doPostBack('${target}$LinkButton','')`,
      scrollIntoView() {}, click() { clicks.push(value + "席"); }
    };
  });
  const [link] = links;
  const panel = {};
  const document = { body: {}, addEventListener() {}, querySelector() { return null; } };
  const controls = new Map([
    [document, { "input.modal_open:checked": radio }],
    [box, { ":scope > .entry_modal > .modal_wrap > .modal_content": modal }],
    [modal, { ":scope > .seat_select_modal": panel, ':scope > [x-data="confirmPopup"] > .page_popup': notice }],
    [panel, { ":scope > h3": { textContent: "おまかせ席選択" },
      ".seat_select > ul.seat_select_li": { querySelectorAll: () => links } }],
    ...links.map(item => [item.parentElement, { ':scope > input[type="hidden"][name$="$HdnAmount"]': item.hiddenAmount }]),
    [notice, { 'input[type="checkbox"]': input, 'p#js_close_btn.btn_03[x-bind="nextButton"]': button }]
  ]);
  const jraPage = {
    only: (node, selector) => controls.get(node)?.[selector],
    normalize: text => text, label: node => node.textContent,
    visible: node => !!node && node.visible !== false,
    disabled: node => node.disabled, hitTest: node => !node.covered,
    blocked: except => notice.visible && !notice.contains(except), loggedIn: () => true
  };
  const seat = { eventId: "202611130000009039", reception: "0920", token: "token", expiresAt: 120000 };
  const runtime = {
    id: "test",
    async sendMessage({ type, token }) {
      messages.push(type);
      if (type === "amountReady") return amount.click({ token, expiresAt: now + 3000 });
      return { ok: true };
    }
  };
  const context = vm.createContext({
    document, jraPage, chrome: { runtime }, seatSelection: { eligibleName: () => "指定席A" },
    location: { href: `https://jra-tickets.jp/SeatKindSelect.aspx?reception=0920&event=${seat.eventId}` },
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
  return { tick, runtime, input, caption, button, notice, amount, clicks, messages, link, links, radio };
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

test("確認許可の応答前に拡張が無効になったら、古い許可で確認欄や1席を押さない", async () => {
  const page = seatPage();
  const send = page.runtime.sendMessage;
  page.runtime.sendMessage = message => {
    const result = send(message);
    delete page.runtime.id;
    return result;
  };
  await page.tick(250);
  page.notice.visible = false;
  await page.tick(500);
  assert.deepEqual(page.messages, ["seatNotice"]);
  assert.deepEqual(page.clicks, []);
  assert.ok(page.amount.click({ token: "token", expiresAt: 3000 }).error);
});

test("同じ注意事項を手動でチェックした場合も、有効になった「次へ進む」から1席まで進む", async () => {
  const { tick, input, button, notice, amount, clicks, messages } = seatPage();
  const act = type => amount.userAction({ type, target: input, isTrusted: true });
  act("pointerdown");
  await tick(250);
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
  assert.deepEqual(messages, ["seatNotice"]);
  notice.visible = false;
  await tick(1250);
  await tick(1500);
  assert.deepEqual(clicks, ["次へ", "1席"]);
  assert.deepEqual(messages, ["seatNotice", "amountReady"]);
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
  assert.deepEqual(messages, ["seatNotice", "seatNotice"]);
  link.covered = false;
  await tick(1500);
  await tick(1750);
  assert.deepEqual(clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(messages, ["seatNotice", "seatNotice", "amountReady"]);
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
  assert.deepEqual(messages, ["seatNotice", "amountCancel"]);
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

test("注意事項が既に閉じていれば、席数の並び順が変わっても1席を一度だけ押す", async () => {
  const { tick, notice, links, clicks, messages, amount } = seatPage();
  notice.visible = false;
  links.reverse();
  await tick(250);
  assert.ok(amount.click({ token: "token", expiresAt: 3000 }).error);
  assert.deepEqual(messages, ["amountReady"]);
  assert.deepEqual(clicks, ["1席"]);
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
    assert.deepEqual(page.clicks, []);
    assert.equal(page.messages.filter(type => type === "amountReady").length, 1);
  }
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
