const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { worker } = require("./worker.js");

test("次の監視や手動のテスト通知では、それぞれ1回音を依頼し、標準音は鳴らさない", async () => {
  const { context, sendTest, sounds, notices, documents } = worker();
  await Promise.all([
    context.finish(1, "a", "done", "残席発売"),
    sendTest()
  ]);
  await context.finish(1, "b", "done", "次の監視");
  assert.equal((await sendTest()).ok, true);
  assert.equal(documents.length, 1);
  assert.equal(documents[0].reasons[0], "AUDIO_PLAYBACK");
  assert.deepEqual(sounds, Array(4).fill("playNotificationSound"));
  assert.equal(notices.length, 4);
  assert.ok(notices.every(notice => notice.silent === true));
  assert.equal(new Set(notices.map(notice => notice.id)).size, 4);
  assert.match(notices[3].id, /^test-notification-/);
});

test("対象ページからのテスト通知の依頼は無視する", () => {
  const { receive, notices } = worker();
  const sender = { url: "https://jra-tickets.jp/", tab: { id: 1 } };
  assert.equal(receive({ type: "testNotification" }, sender, assert.fail), undefined);
  assert.equal(notices.length, 0);
});

test("テスト通知で選択中のタブに見本を送り、対象ページがなくても通常の通知は届く", async () => {
  const { chrome, pageAlerts, sendTest, sounds, notices } = worker();
  assert.ok((await sendTest(2)).ok);
  assert.equal(pageAlerts[0].tabId, 2);
  assert.equal(pageAlerts[0].test, true);
  chrome.tabs.sendMessage = async () => { throw new Error("対象外のタブ"); };
  assert.ok((await sendTest(3)).ok);
  assert.equal(notices.length, 2);
  assert.equal(sounds.length, 2);
});

// ポップアップを閉じてから受付を検出し、同じタブの座席一覧に遷移する。
async function startMonitor(timing = {}) {
  const background = worker();
  const { chrome, receive } = background;
  const eventId = "202611120000009038";
  const href = `https://jra-tickets.jp/SeatKindSelect.aspx?event=${eventId}&reception=0920`;
  const tab = { id: 1, active: true, status: "complete", url: `https://jra-tickets.jp/EventDetail.aspx?event=${eventId}` };
  const popup = { url: chrome.runtime.getURL("popup.html") };
  const page = { tab, url: tab.url, frameId: 0, documentId: "event" };
  const seats = { ...page, url: href, documentId: "seats" };
  const commands = [];
  let token;
  chrome.tabs.get = async () => tab;
  const sendPage = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId, message) => {
    if (message.type === "pageAlert") return sendPage(tabId, message);
    commands.push(message.type);
    if (message.type === "start") {
      token = message.token;
      return { ok: true };
    }
    if (message.type === "click") {
      tab.url = href;
      return { clicked: true, href, ...timing };
    }
    if (message.type === "openSeat") {
      token = message.amount.token;
      return { clicked: true, waiting: true, name: "指定席A" };
    }
  };
  chrome.scripting = {
    async executeScript({ target, world, func, args }) {
      assert.equal(target.tabId, 1);
      assert.deepEqual([...target.documentIds], [seats.documentId]);
      assert.equal(world, "MAIN");
      assert.equal(func.name, "submitOneSeat");
      assert.equal(args[0], "one-time-request");
      assert.ok(args[1] > Date.now());
      commands.push("clickAmount");
      return [{ result: { started: "request" } }];
    }
  };
  const send = (message, sender) => new Promise(resolve => receive(message, sender, resolve));
  const result = await send({ type: "start", tabId: tab.id, eventId }, popup);
  assert.equal(result.ok, true);
  // 開始前の画面で更新許可を受け、再読み込み先で新しい監視トークンを受け取る。
  const initial = { ...page, documentId: "before-reload" };
  assert.equal((await send({ type: "reload", token }, initial)).ok, true);
  const { watch } = await send({ type: "ready", reload: true }, page);
  assert.equal(watch.phase, "checking");
  assert.notEqual(watch.token, token);
  token = watch.token;
  return {
    ...background, tab, page, seats, commands,
    found: () => send({ type: "found", token }, page),
    stop: () => send({ type: "stop", tabId: tab.id, id: watch.id }, popup),
    dismiss: id => send({ type: "dismissAlert", id }, seats),
    status: () => send({ type: "status", tabId: tab.id }, popup),
    report: (type, sender = seats, reason) => send({ type, token, navigate: true, reason, requestId: "one-time-request" }, sender)
  };
}

function assertSingleNotification({ notices, sounds, pageAlerts }) {
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /残席発売/);
  assert.deepEqual(sounds, ["playNotificationSound"]);
  assert.equal(pageAlerts.length, 1);
  assert.match(pageAlerts[0].title, /残席発売/);
  assert.equal(pageAlerts[0].id, notices[0].id);
}

test("受付後のワーカーにはタブで計測した検出・クリック時刻だけを記録する", async () => {
  const foundAt = new Date(2026, 11, 26, 12, 34, 7, 3).getTime();
  const monitor = await startMonitor({ foundAt, clickedAt: foundAt + 25 });
  const logs = [];
  monitor.context.console = { info: (...args) => logs.push(args.join(" ")) };
  await monitor.found();
  assert.deepEqual(logs, ["[JRA 受付] ワーカー 検出 12:34:07.003 クリック 12:34:07.028"]);
  assertSingleNotification(monitor);
});

test("受付を自分で押したら監視を停止し、遅れた検出報告でも自動操作を行わない", async () => {
  const { chrome, found, report, page, status, commands, notices, badges } = await startMonitor();
  await report("manual", page);
  await found();
  await report("ready");
  const { state } = await status();
  assert.equal(state.phase, "stopped");
  assert.equal(state.seat, undefined);
  assert.deepEqual(commands, ["start"]);
  assert.equal(notices.length, 1);
  assert.equal(badges.at(-1), "");
  assert.deepEqual(await chrome.storage.local.get(null), {});
});

test("監視タブから開いた別タブには、監視も座席選択も通知も引き継がない", async () => {
  const monitor = await startMonitor();
  const { chrome, found, report, seats, commands } = monitor;
  const other = { ...seats, tab: { id: 2, openerTabId: 1 }, documentId: "other" };
  for (const afterEntry of [false, true]) {
    if (afterEntry) await found();
    const response = await report("ready", other);
    assert.equal(response.ok, true);
    assert.equal(response.watch, undefined);
    assert.equal(response.pageAlert, undefined);
    assert.equal((await chrome.storage.session.get("2"))[2], undefined);
  }
  assert.deepEqual(commands, ["start", "click"]);
  await report("ready");
  await report("amountReady", other);
  assert.deepEqual(commands, ["start", "click", "openSeat"]);
  await report("amountReady");
  assert.equal(commands.at(-1), "clickAmount");
  assertSingleNotification(monitor);
});

test("受付の送信直前に停止した場合は、クリックも結果不明の通知も行わない", async () => {
  const { chrome, stop, found, status, commands, notices } = await startMonitor();
  const session = chrome.storage.session;
  const save = session.set;
  let stopped;
  session.set = async values => {
    await save(values);
    if (values[1].phase === "clicking") stopped = stop();
  };
  await found();
  assert.equal((await stopped).ok, true);
  assert.equal((await status()).state, undefined);
  assert.deepEqual(commands, ["start", "cancel"]);
  assert.equal(notices.length, 0);
});

test("受付の送信中にワーカーが終了しても、再起動後に再送せず結果不明を一度だけ通知する", async () => {
  const { chrome, found, page, status } = await startMonitor();
  const { state } = await status();
  let saved;
  const send = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId, message) => {
    if (message.type === "click") saved = await chrome.storage.session.get(null);
    return send(tabId, message);
  };
  await found();
  assert.deepEqual(saved[1], { id: state.id, phase: "clicking" });

  // クリック応答が届く前のセッションだけを別のワーカーに引き継ぐ。
  const restarted = worker();
  await restarted.chrome.storage.session.set(saved);
  const commands = [];
  restarted.chrome.tabs.sendMessage = async (tabId, message) => { commands.push(message.type); };
  const report = message => new Promise(resolve => restarted.receive(message, page, resolve));
  await report({ type: "found", token: state.token });
  const response = await report({ type: "ready", reload: true });
  assert.equal(response.watch, undefined);
  assert.match(response.pageAlert.message, /クリック結果を確認できません/);
  assert.equal((await restarted.chrome.storage.session.get("1"))[1].phase, "unknown");
  assert.deepEqual(commands, ["pageAlert"]);
  assert.equal(restarted.notices.length, 1);
  assert.equal(restarted.sounds.length, 1);
});

test("受付時に1回だけ通知し、確認待ちや「1席」のクリック後も同じ帯を維持する", async () => {
  const monitor = await startMonitor();
  const { found, status, report, badges, pageAlerts, commands } = monitor;
  await found();
  await found();
  assert.equal(badges.at(-1), "済");
  assertSingleNotification(monitor);
  await report("ready");
  await report("noticeWaiting");
  await report("amountReady");
  await report("amountReady");
  const { state } = await status();
  assert.equal(state.phase, "amountClicked");
  assert.match(state.message, /「1席」/);
  assert.equal(state.seat.step, "result");
  assert.equal(state.seat.noticeWaiting, false);
  assert.equal(badges.at(-1), "済");
  assert.deepEqual(commands, ["start", "click", "openSeat", "clickAmount"]);
  const restored = (await report("ready")).pageAlert;
  assert.equal(restored.id, pageAlerts[0].id);
  assert.equal(restored.message, pageAlerts[0].message);
  assert.equal(restored.seat, undefined);
  assertSingleNotification(monitor);
});

test("受付通知を閉じても席数選択は続き、成功時も失敗時も通知を復活させない", async () => {
  for (const success of [true, false]) {
    const monitor = await startMonitor();
    const { found, report, dismiss, pageAlerts, status, commands } = monitor;
    await found();
    const entry = pageAlerts[0];
    assert.equal((await report("ready")).pageAlert.id, entry.id);
    const other = { tab: { id: 2 }, frameId: 0, documentId: "other" };
    assert.equal((await report("ready", other)).pageAlert, undefined);
    await dismiss(entry.id);
    assert.equal((await report("ready")).pageAlert, undefined);
    assert.equal((await status()).state.seat.step, "amount");
    await report("noticeWaiting");
    if (success) await report("amountReady");
    else await report("amountCancel", undefined, "時間切れ");
    assert.equal((await status()).state.phase, success ? "amountClicked" : "amountFailed");
    assert.equal((await report("ready")).pageAlert, undefined);
    assert.ok(!commands.includes("allowSeatNotice"));
    assertSingleNotification(monitor);
  }
});

test("「1席」の中止理由はポップアップだけに残し、古い画面の報告は無視する", async () => {
  const monitor = await startMonitor();
  const { found, report, status, tab, pageAlerts } = monitor;
  await found();
  await report("ready");
  await report("noticeWaiting");
  const reason = "「1席」の席数または送信先が一致しません。";
  await report("amountCancel", { tab, url: tab.url, frameId: 0, documentId: "old" }, reason);
  assert.equal((await status()).state.seat.step, "amount");
  await report("amountCancel", undefined, reason);
  await report("amountCancel", undefined, reason);
  const result = await status();
  assert.equal(result.protected, undefined);
  assert.equal(result.state.phase, "amountFailed");
  assert.equal(result.state.seat, null);
  assert.equal(result.state.message, reason);
  assert.equal((await report("ready")).pageAlert.message, pageAlerts[0].message);
  assertSingleNotification(monitor);
});

test("席数選択中も選択後も、ログアウトで受付通知を閉じ、同じ受付に戻っても復元しない", async () => {
  for (const selected of [false, true]) {
    const { found, report, status, commands } = await startMonitor();
    await found();
    await report("ready");
    if (selected) await report("amountReady");
    assert.ok((await status()).state.pageAlert);
    await report("logout");
    assert.ok(commands.includes("dismissAlert"));
    assert.ok(commands.includes("cancelAmount"));
    assert.equal((await status()).state.seat, null);
    const restored = await report("ready");
    assert.equal(restored.ok, true);
    assert.equal(restored.pageAlert, undefined);
  }
});

test("「1席」の最終確認で失敗した場合は追加通知せず、クリックを再送しない", async () => {
  const { chrome, found, report, notices, status } = await startMonitor();
  await found();
  await report("ready");
  let attempts = 0;
  chrome.scripting.executeScript = async () => {
    attempts++;
    return [{ result: { error: "「1席」に別の要素が重なっています。" } }];
  };
  await report("amountReady");
  await report("amountReady");
  assert.equal(attempts, 1);
  assert.equal(notices.length, 1);
  assert.match((await status()).state.message, /重なって/);
  assert.equal((await status()).state.phase, "amountFailed");
});

test("クリック前に処理中なら同じ許可と期限で待機し、解除後の送信は一度だけ行う", async () => {
  const monitor = await startMonitor();
  const { chrome, found, report, status, commands } = monitor;
  await found();
  await report("ready");
  const { seat } = (await status()).state;
  const submit = chrome.scripting.executeScript;
  chrome.scripting.executeScript = async () => [{ result: { busy: true } }];
  for (let i = 0; i < 2; i++) {
    assert.ok((await report("amountReady")).busy);
    const { state } = await status();
    assert.equal(state.seat.siteBusy, true);
    assert.equal(state.seat.expiresAt, seat.expiresAt);
    assert.equal(state.seat.token, seat.token);
    assert.match(state.message, /処理が完了するまで/);
  }
  chrome.scripting.executeScript = submit;
  assert.equal((await report("amountReady")).started, "request");
  await report("amountReady");
  assert.equal(commands.filter(cmd => cmd === "clickAmount").length, 1);
  assert.equal((await status()).state.phase, "amountClicked");
  assertSingleNotification(monitor);
});

test("サイトの処理待ちで中止・期限切れになった場合は許可を復元しない", async () => {
  for (const cancel of [true, false]) {
    const { chrome, found, report, stop, context, status } = await startMonitor();
    await found();
    await report("ready");
    const { seat } = (await status()).state;
    let attempts = 0;
    chrome.scripting.executeScript = async () => {
      attempts++;
      return [{ result: { busy: true } }];
    };
    await report("amountReady");
    if (cancel) await stop();
    else context.Date = { now: () => seat.expiresAt };
    await report("amountReady");
    const { state } = await status();
    assert.equal(state.seat, null);
    assert.match(state.message, cancel ? /中止/ : /処理待ち.*期限/);
    assert.equal(attempts, 1);
  }
});

test("ページの実行失敗とクリック後の無応答を区別して理由を記録し、再送しない", async () => {
  for (const [outcome, expected] of [
    ["denied", /許可されていません/], ["exception", /スクリプト実行中にエラー/],
    ["no-event", /イベントを確認できません/], ["prevented", /取り消され/],
    ["click-error", /クリック中にエラー/], ["no-request", /2秒以内に送信開始/]
  ]) {
    const { chrome, found, report, status } = await startMonitor();
    await found();
    await report("ready");
    let attempts = 0;
    chrome.scripting.executeScript = async () => {
      attempts++;
      if (outcome === "denied") throw new Error("Cannot access page https://example.org/private");
      if (outcome === "exception") throw new Error("中断");
      return [{ result: { outcome } }];
    };
    const response = await report("amountReady");
    await report("amountReady");
    const { state } = await status();
    assert.equal(state.seat, null);
    assert.equal(state.message, response.error || response.message);
    assert.match(state.message, expected);
    assert.doesNotMatch(state.message, /https:/);
    assert.equal(attempts, 1);
  }
});

test("ページ側の応答が期限に間に合わなくても実行を繰り返さない", async () => {
  const { chrome, context, found, report, status } = await startMonitor();
  await found();
  await report("ready");
  let attempts = 0;
  chrome.scripting.executeScript = () => {
    attempts++;
    return new Promise(() => {});
  };
  context.setTimeout = setImmediate;
  context.clearTimeout = clearImmediate;
  const result = await report("amountReady");
  assert.match(result.message, /時間内に届きません/);
  await report("amountReady");
  assert.equal(attempts, 1);
  const { state } = await status();
  assert.equal(state.phase, "unknown");
  assert.equal(state.message, result.message);
});

test("「1席」はサイトの処理開始を確認した場合だけクリック済みとし、応答がなくても再送しない", async () => {
  for (const [result, phase] of [
    [{ started: "progress" }, "amountClicked"], [{ clicked: true }, "unknown"], [null, "unknown"], [undefined, "unknown"]
  ]) {
    const { chrome, found, report, status } = await startMonitor();
    await found();
    await report("ready");
    let attempts = 0;
    chrome.scripting.executeScript = async () => {
      attempts++;
      if (result === undefined) throw new Error("文書が移動しました");
      return [{ result }];
    };
    await report("amountReady");
    await report("amountReady");
    const { state } = await status();
    assert.equal(attempts, 1);
    if (result?.started) assert.equal(state.seat.step, "result");
    else assert.equal(state.seat, null);
    assert.equal(state.phase, phase);
    assert.match(state.message, phase === "unknown" ? /再送しません/ : /処理開始を確認/);
  }
});

test("エラーを閉じるたびに同じ文書で席を選び直し、元の期限内で新しい許可を一度ずつ使う", async () => {
  const monitor = await startMonitor();
  const { found, report, status, commands, seats } = monitor;
  await found();
  await report("ready");
  const first = (await status()).state.seat;
  const tokens = new Set([first.token]);
  await report("retrySeat");
  for (let i = 0; i < 2; i++) {
    await report("amountReady");
    await report("amountReady");
    const waiting = (await status()).state.seat;
    assert.equal(waiting.step, "result");
    await report("retrySeat", { ...seats, documentId: "other" });
    await report("retrySeat", { ...seats, url: seats.url.replace("0920", "0921") });
    assert.deepEqual((await status()).state.seat, waiting);
    await Promise.all([report("retrySeat"), report("retrySeat")]);
    const { state } = await status();
    assert.equal(state.seat.step, "amount");
    assert.equal(state.seat.expiresAt, first.expiresAt);
    assert.equal(state.seat.documentId, first.documentId);
    assert.equal(tokens.has(state.seat.token), false);
    tokens.add(state.seat.token);
    assert.match(state.message, /空席を再確認/);
  }
  await report("amountReady");
  await report("ready", { ...seats, documentId: "next", url: "https://jra-tickets.jp/Next.aspx" });
  await report("retrySeat");
  const { state } = await status();
  assert.equal(state.seat, null);
  assert.equal(state.phase, "amountClicked");
  assert.deepEqual(commands, ["start", "click", "openSeat", "clickAmount", "openSeat", "clickAmount", "openSeat", "clickAmount", "cancelAmount"]);
  assertSingleNotification(monitor);
});

test("結果待ちでの停止、期限切れ、空席なし、送信結果不明では、次の「1席」を押さない", async () => {
  for (const outcome of ["stop", "expired", "sold", "unknown"]) {
    const monitor = await startMonitor();
    const { found, report, status, stop, chrome, context, commands } = monitor;
    await found();
    await report("ready");
    if (outcome === "unknown") chrome.scripting.executeScript = async () => [{ result: { outcome: "no-request" } }];
    await report("amountReady");
    if (outcome === "stop") assert.ok((await stop()).ok);
    if (outcome === "expired") {
      const { seat } = (await status()).state;
      context.Date = { now: () => seat.expiresAt };
    }
    if (outcome === "sold") {
      const send = chrome.tabs.sendMessage;
      chrome.tabs.sendMessage = (id, message) => message.type === "openSeat"
        ? { error: "選択可能な通常席を確認できませんでした。" } : send(id, message);
    }
    await report("retrySeat");
    await report("retrySeat");
    await report("amountReady");
    const { state } = await status();
    assert.equal(state.seat, null);
    if (outcome === "sold") assert.match(state.message, /通常席/);
    if (outcome === "stop") assert.match(state.message, /再試行を中止/);
    if (outcome === "expired") assert.match(state.message, /期限/);
    assert.equal(commands.filter(cmd => cmd === "openSeat").length, 1);
    assert.equal(commands.filter(cmd => cmd === "clickAmount").length, outcome === "unknown" ? 0 : 1);
    assertSingleNotification(monitor);
  }
});

test("席数の待機期限をワーカーが先に検出しても追加通知しない", async () => {
  const { context, found, report, status, notices, commands } = await startMonitor();
  await found();
  await report("ready");
  const { state } = await status();
  context.Date = { now: () => state.seat.expiresAt };
  assert.equal((await status()).state.phase, "amountFailed");
  await report("amountCancel", undefined, "時間切れ");
  await report("amountReady");
  assert.equal(notices.length, 1);
  assert.match((await status()).state.message, /待機時間/);
  assert.ok(!commands.includes("clickAmount"));
});

test("席数選択の待機を開始できない場合も受付の帯に操作情報を追加しない", async () => {
  const { chrome, found, report, status, notices, dismiss, pageAlerts } = await startMonitor();
  await found();
  const send = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId, message, options) => message.type === "openSeat"
    ? { clicked: true, waiting: false, name: "指定席A" } : send(tabId, message, options);
  const { pageAlert, ok } = await report("ready");
  assert.equal(ok, true);
  assert.equal(pageAlert.id, pageAlerts.at(-1).id);
  assert.match(pageAlert.title, /残席発売/);
  assert.equal(pageAlerts.length, 1);
  assert.equal(pageAlert.seat, undefined);
  assert.equal(notices.length, 1);
  assert.match((await status()).state.message, /指定席A.*席数選択画面/);
  assert.equal((await status()).state.seat, null);
  await dismiss(pageAlert.id);
  assert.equal((await report("ready")).pageAlert, undefined);
});

test("受付結果の保存前は通知せず、通知中の状態を復元しても二重に送らない", async () => {
  const monitor = await startMonitor();
  const { chrome, context, found, notices, pageAlerts, sounds } = monitor;
  const session = chrome.storage.session;
  const save = session.set;
  let resume;
  session.set = async values => {
    if (values[1]?.phase === "done") await new Promise(resolve => { resume = resolve; });
    await save(values);
  };
  const respond = chrome.runtime.sendMessage;
  chrome.runtime.sendMessage = async message => {
    const states = await context.snapshot();
    assert.equal(states[1].phase, "done");
    return respond(message);
  };
  const result = found();
  await new Promise(setImmediate);
  assert.equal(notices.length + pageAlerts.length + sounds.length, 0);
  resume();
  await result;
  assertSingleNotification(monitor);
});

test("済のバッジ更新が遅れても通知を開始し、再生依頼の結果まで待つ", async () => {
  const { chrome, found, status, report, notices, sounds } = await startMonitor();
  const sendMessage = chrome.runtime.sendMessage;
  let showBadge, answer;
  chrome.action.setBadgeText = () => new Promise(resolve => { showBadge = resolve; });
  chrome.runtime.sendMessage = message => new Promise(resolve => {
    sounds.push(message.type);
    answer = resolve;
  });
  let responded = false;
  const response = found().then(() => { responded = true; });
  await new Promise(setImmediate);
  assert.equal(notices.length, 1);
  assert.equal(sounds.length, 1);
  chrome.action.setBadgeText = async () => {};
  showBadge();
  await new Promise(setImmediate);
  assert.equal(responded, false);
  answer({ ok: false });
  await response;
  chrome.runtime.sendMessage = sendMessage;
  await report("ready");
  await report("amountReady");
  const { state } = await status();
  assert.equal(state.phase, "amountClicked");
  assert.match(state.notificationErrors[0], /受付時.*通知音/);
});

test("画面通知の応答が途切れても音を依頼し、タイムアウト後は座席一覧に進む", async () => {
  const { chrome, context, found, report, status, sounds } = await startMonitor();
  const pending = new Set();
  context.setTimeout = callback => {
    pending.add(callback);
    return callback;
  };
  context.clearTimeout = callback => pending.delete(callback);
  chrome.notifications.create = () => {};
  const response = found();
  await new Promise(setImmediate);
  assert.equal(sounds.length, 1);
  assert.equal(pending.size, 1);
  for (const expire of pending) expire();
  await response;
  await report("ready");
  const { state } = await status();
  assert.equal(state.seat.step, "amount");
  assert.match(state.notificationErrors[0], /送信結果を確認できません/);
});

test("確認待ちは同じ座席一覧のときだけ記録し、操作中止後も再通知しない", async () => {
  const monitor = await startMonitor();
  const { found, tab, report, status, commands } = monitor;
  await found();
  await report("ready");
  tab.pendingUrl = "https://jra-tickets.jp/";
  await report("noticeWaiting");
  delete tab.pendingUrl;
  const old = { tab, url: tab.url, frameId: 0, documentId: "old" };
  await report("noticeWaiting", old);
  assert.ok(!(await status()).state.seat.noticeWaiting);
  await report("noticeWaiting");
  await report("noticeWaiting");
  const { state } = await status();
  assert.equal(state.seat.noticeWaiting, true);
  assert.match(state.message, /指定席A.*次へ進む/);
  await report("amountCancel");
  assert.equal((await status()).state.seat, null);
  await report("noticeWaiting");
  assert.ok(!commands.includes("allowSeatNotice"));
  assertSingleNotification(monitor);
});

test("連続した通知は同梱のファンファーレを一度だけ読み込み、重ならないように再生する", async () => {
  let receive;
  let loads = 0;
  const plays = [];
  const runtime = { id: "test", onMessage: { addListener(handler) { receive = handler; } } };
  const source = fs.readFileSync(path.join(__dirname, "..", "offscreen.js"), "utf8");
  vm.runInNewContext(source, {
    chrome: { runtime },
    async fetch(file) {
      loads++;
      assert.equal(file, "fanfare.wav");
      return { ok: true, arrayBuffer: () => fs.readFileSync(path.join(__dirname, "..", file)) };
    },
    AudioContext: class {
      state = "running";
      currentTime = 0;
      decodeAudioData(wav) {
        assert.equal(wav.toString("ascii", 8, 12), "WAVE");
        // 同梱のPCM音源のデータ量と毎秒のバイト数から再生時間を求める。
        const data = wav.indexOf("data", 36);
        assert.ok(data >= 36);
        const duration = wav.readUInt32LE(data + 4) / wav.readUInt32LE(28);
        assert.ok(Number.isFinite(duration) && duration > 0);
        return { duration };
      }
      createBufferSource() {
        return { connect() {}, start(at) { plays.push({ at, buffer: this.buffer }); } };
      }
    }
  });
  const play = () => new Promise(resolve => receive({ type: "playNotificationSound" }, { id: "test" }, resolve));
  const results = await Promise.all([play(), play()]);
  assert.ok(results.every(result => result.ok));
  assert.equal(loads, 1);
  assert.equal(plays.length, 2);
  assert.equal(plays[0].buffer, plays[1].buffer);
  assert.ok(plays[1].at >= plays[0].at + plays[0].buffer.duration);
});

test("音声の準備に失敗しても画面通知を送り、次の通知では再び音を鳴らせる", async () => {
  const { chrome, sendTest, notices, sounds } = worker();
  const create = chrome.offscreen.createDocument;
  chrome.offscreen.createDocument = async () => { throw new Error("作成失敗"); };
  assert.match((await sendTest()).error, /通知音/);
  assert.equal(notices.length, 1);
  chrome.offscreen.createDocument = create;
  assert.equal((await sendTest()).ok, true);
  assert.equal(sounds.length, 1);
});

test("画面通知が拒否されても音を鳴らし、拒否された理由を伝える", async () => {
  const { chrome, sendTest, sounds } = worker();
  chrome.notifications.create = (id, options, callback) => {
    chrome.runtime.lastError = { message: "通知失敗" };
    callback();
    delete chrome.runtime.lastError;
  };
  chrome.notifications.getPermissionLevel = callback => callback("denied");
  assert.match((await sendTest()).error, /通知がブロック/);
  assert.equal(sounds.length, 1);
});

test("Chrome 109〜115 でも音声用の文書が閉じたときだけ作り直す", async () => {
  const { chrome, context, sendTest, documents } = worker();
  delete chrome.runtime.getContexts;
  const windows = [{ url: chrome.runtime.getURL("offscreen.html") }, { url: chrome.runtime.getURL("popup.html") }];
  context.clients = { matchAll: async () => windows };
  assert.equal((await sendTest()).ok, true);
  assert.equal(documents.length, 0);
  windows.shift();
  assert.equal((await sendTest()).ok, true);
  assert.equal(documents.length, 1);
});
