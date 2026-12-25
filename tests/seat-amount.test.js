const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 実際の確認・席数選択処理に、同じ行のモーダルと手動で進められる時計を渡す。
function seatPage({ delayLink = false, delayModal = false } = {}) {
  let now = 0;
  let timer;
  const messages = [];
  const reasons = [];
  const clicks = [];
  const row = { isConnected: true, name: "指定席A" };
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
  function seatLink(value, index) {
    const target = `ctl00$Main$SeatListItemRepeater$ctl11$SeatListItem$SeatAmountRepeater$ctl0${index}$SeatAmountLinkButton`;
    return {
      isConnected: true, textContent: value + "席", parentElement: {}, matches: () => false,
      hiddenAmount: { value, name: target + "$HdnAmount" },
      getAttribute: () => `javascript:__doPostBack('${target}$LinkButton','')`,
      scrollIntoView() {}, click() { clicks.push(value + "席"); }
    };
  }
  const links = ["1", "2"].map(seatLink);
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
    async sendMessage({ type, token, reason }) {
      messages.push(type);
      if (reason) reasons.push(reason);
      if (type === "amountReady") return amount.click({ token, expiresAt: now + 3000 });
      return { ok: true };
    }
  };
  const context = vm.createContext({
    document, jraPage, chrome: { runtime }, seatSelection: { eligibleName: item => item.name },
    location: { href: `https://jra-tickets.jp/SeatKindSelect.aspx?reception=0920&event=${seat.eventId}` },
    MutationObserver: class { observe() {} },
    Date: { now: () => now },
    setTimeout(callback) { timer = callback; }, clearTimeout() { timer = null; }
  });
  for (const file of ["settings.js", "policy.js", "content.js", "seat-amount.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  const amount = vm.runInContext("seatAmount", context);
  const initialModal = controls.get(box);
  if (delayModal) controls.delete(box);
  if (delayLink) links.shift();
  assert.ok(amount.begin({ row, name: "指定席A", radio, button: { control: radio } }, seat));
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
    redraw, showModal() { controls.set(box, initialModal); },
    removeNotice() {
      notice.visible = false;
      notice.isConnected = false;
      delete controls.get(modal)[':scope > [x-data="confirmPopup"] > .page_popup'];
    }
  };
}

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
  assert.deepEqual(page.messages, ["seatNotice", "seatNotice"]);
  page.redraw();
  await page.tick(1500);
  await page.tick(1750);
  assert.deepEqual(page.clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(page.messages, ["seatNotice", "seatNotice", "amountReady"]);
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
  assert.deepEqual(page.clicks, ["確認", "次へ", "1席"]);
  assert.deepEqual(page.messages, ["seatNotice", "seatNotice", "amountReady"]);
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

test("注意事項が10秒間閉じなければ確認待ちを一度だけワーカーへ報告し、チェック済みの欄を外さない", async () => {
  const { tick, input, messages, clicks } = seatPage();
  input.checked = true;
  await tick(250);
  await tick(10249);
  assert.deepEqual(messages, ["seatNotice"]);
  await tick(10250);
  await tick(30250);
  assert.deepEqual(messages, ["seatNotice", "noticeWaiting"]);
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
