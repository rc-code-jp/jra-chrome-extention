const test = require("node:test");
const assert = require("node:assert/strict");
const {
  eventIdFromUrl, isMonitoring, isTargetTab, acceptsReport, canResume, isVerifiedEntry,
  receptionFromUrl, canOpenSeat, canSelectAmount, isOneSeatLink, isEligibleSeat
} = require("../policy.js");

// 提供された受付中の例と、別日程のイベント。通信やブラウザ操作は行わない。
const eventId = "202611120000009038";
const otherId = "202611130000009039";
const page = `https://jra-tickets.jp/EventDetail.aspx?event=${eventId}`;
const href = new URL(`./SeatKindSelect.aspx?reception=0920&event=${eventId}`, page).href;
const entry = { text: "受付中", href, onclick: "onClickLink()" };

test("開始ページでイベントを決め、別日程では別のIDを使う", () => {
  assert.equal(eventIdFromUrl(page), eventId);
  assert.equal(eventIdFromUrl(page.replace(eventId, otherId)), otherId);
  for (const url of [undefined, page + "#other", page + "&event=" + otherId,
    page.replace("https:", "http:"), page.replace(".jp", ".jp.example"),
    page.replace(eventId, "123"), page.replace("EventDetail", "LotterySelect")]) {
    assert.equal(eventIdFromUrl(url), null);
  }
});

test("開始したイベントの受付中だけを許可し、受付番号は固定しない", () => {
  assert.equal(isVerifiedEntry(entry, eventId), true);
  assert.equal(isVerifiedEntry(entry, otherId), false);
  const other = href.replace(eventId, otherId).replace("0920", "1234");
  assert.equal(isVerifiedEntry({ ...entry, href: other }, otherId), true);
  const reversed = href.split("?")[0] + `?event=${eventId}&reception=0920`;
  assert.equal(isVerifiedEntry({ ...entry, href: reversed }, eventId), true);
});

test("満席、申込、未知の処理、別サイト、余分なパラメーターを拒否する", () => {
  for (const change of [
    { text: "満席" }, { text: "購入へ" }, { text: "申込へ" }, { onclick: "" },
    { onclick: "onClickLink();submit()" }, { href: "" }, { href: "#" },
    { href: href.replace("SeatKindSelect", "LotterySelect") },
    { href: href.replace("SeatKindSelect", "Order") },
    { href: href.replace(".jp", ".jp.example") },
    { href: href.replace("0920", "920") }, { href: href.replace("0920", "abcd") },
    { href: href.replace("&event=" + eventId, "") },
    { href: href + "&event=" + eventId }, { href: href + "&reception=0920" },
    { href: href + "&action=confirm" }, { href: href + "#payment" }
  ]) {
    assert.equal(isVerifiedEntry({ ...entry, ...change }, eventId), false, JSON.stringify(change));
  }
});

test("移動中、破棄済み、別イベントのタブを許可しない", () => {
  const tab = { url: page, status: "complete" };
  assert.equal(isTargetTab(tab, eventId), true);
  assert.equal(isTargetTab(tab, otherId), false);
  for (const change of [{ status: "loading" }, { discarded: true }, { pendingUrl: page }]) {
    assert.equal(isTargetTab({ ...tab, ...change }, eventId), false);
  }
});

test("同一イベントの更新後のみ再開し、戻る・進むや手動更新を拒否する", () => {
  const reloading = { eventId, phase: "reloading", documentId: "old" };
  const sender = { url: page, documentId: "new" };
  assert.equal(canResume(reloading, sender, true), true);
  assert.equal(canResume(reloading, sender, false), false);
  assert.equal(canResume(reloading, { ...sender, documentId: "old" }, true), false);
  assert.equal(canResume(reloading, { ...sender, url: page.replace(eventId, otherId) }, true), false);
  assert.equal(canResume({ ...reloading, phase: "waiting" }, sender, true), false);
  const checking = { eventId, phase: "checking", documentId: "new" };
  assert.equal(canResume(checking, sender, true), true);
  assert.equal(canResume(checking, sender, false), false);
});

test("監視開始直後は更新と停止だけを許可し、古い画面での判定を拒否する", () => {
  const state = { phase: "starting", token: "start" };
  assert.equal(isMonitoring(state), true);
  for (const type of ["reload", "manual", "error"]) {
    assert.equal(acceptsReport(state, { type, token: "start" }, "doc"), true);
  }
  for (const type of ["notice", "wait", "found"]) {
    assert.equal(acceptsReport(state, { type, token: "start" }, "doc"), false);
  }
  assert.equal(acceptsReport(state, { type: "reload", token: "old" }, "doc"), false);
});

test("古い文書やトークン、更新中・停止後の検出報告を拒否する", () => {
  const state = { phase: "waiting", documentId: "doc", token: "current" };
  const found = { type: "found", token: "current" };
  assert.equal(acceptsReport(state, found, "doc"), true);
  assert.equal(acceptsReport(state, found, "old"), false);
  assert.equal(acceptsReport(state, { ...found, token: "old" }, "doc"), false);
  assert.equal(acceptsReport(null, found, "doc"), false);
  assert.equal(acceptsReport({ ...state, phase: "reloading" }, found, "doc"), false);
  for (const phase of ["clicking", "done", "stopped", "error", "unknown"]) {
    assert.equal(isMonitoring({ phase }), false);
    assert.equal(acceptsReport({ ...state, phase }, found, "doc"), false);
  }
});

test("座席一覧は受付直後の新しい文書で、イベントと受付番号が一致する場合だけ許可する", () => {
  const reception = receptionFromUrl(href, eventId);
  assert.equal(reception, "0920");
  const seat = { step: "open", eventId, reception, sourceDocumentId: "source", expiresAt: 30000 };
  const sender = { url: href, documentId: "seats" };
  assert.equal(canOpenSeat(seat, sender, true, 1000), true);
  assert.equal(canOpenSeat(null, sender, true, 1000), false);
  assert.equal(canOpenSeat(seat, sender, false, 1000), false);
  assert.equal(canOpenSeat(seat, sender, true, 30000), false);
  assert.equal(canOpenSeat(seat, { ...sender, documentId: "source" }, true, 1000), false);
  for (const url of [href.replace("0920", "0921"), href.replace(eventId, otherId),
    href + "&event=" + eventId, href.replace("SeatKindSelect", "SelectArea")]) {
    assert.equal(canOpenSeat(seat, { ...sender, url }, true, 1000), false);
  }
});

test("車椅子席の表記ゆれ、注意書きにだけ車椅子とある行、空席なしを除外する", () => {
  for (const name of ["Ａ指定席車椅子（４階）", "プライベートシート（６階）車椅子",
    "車 いす", "車イス", "車ｲｽ", "車\n椅 子", "♿専用席"]) {
    assert.equal(isEligibleSeat(name, "", "seat_vacant"), false, name);
  }
  assert.equal(isEligibleSeat("指定席", "車椅子専用席について", "seat_few"), false);
  assert.equal(isEligibleSeat("指定席", "", "seat_none"), false);
  assert.equal(isEligibleSeat("指定席", "", ""), false);
  assert.equal(isEligibleSeat("", "", "seat_vacant"), false);
});

test("空席の多さで並べ替えず、上から選べる席を探す", () => {
  const rows = [
    ["Ａ指定席（４階）", "空席あり 残りわずか 空席なし", "seat_few"],
    ["Ａ指定席車椅子（４階）", "", "seat_few"],
    ["Ｂ指定席（４階）", "", "seat_vacant"]
  ];
  const first = () => rows.find(row => isEligibleSeat(...row))?.[0];
  assert.equal(first(), "Ａ指定席（４階）");
  rows[0][2] = "seat_none";
  assert.equal(first(), "Ｂ指定席（４階）");
  rows[2][2] = "seat_none";
  assert.equal(first(), undefined);
});

test("席数の許可は自動で開いた座席一覧の同じ文書だけに使える", () => {
  const seat = {
    step: "amount", eventId, reception: "0920", documentId: "seats", token: "current", expiresAt: 120000
  };
  const sender = { url: href, documentId: "seats" };
  assert.equal(canSelectAmount(seat, sender, "current", 1), true);
  assert.equal(canSelectAmount(null, sender, "current", 1), false);
  assert.equal(canSelectAmount({ ...seat, step: "open" }, sender, "current", 1), false);
  assert.equal(canSelectAmount(seat, sender, "stale", 1), false);
  assert.equal(canSelectAmount(seat, sender, "current", 120000), false);
  assert.equal(canSelectAmount(seat, { ...sender, documentId: "new" }, "current", 1), false);
  assert.equal(canSelectAmount(seat, { ...sender, url: href.replace("0920", "0921") }, "current", 1), false);
});

test("「1席」の表示・隠し項目・送信先・席種がすべて一致する場合だけ許可する", () => {
  const link = {
    text: "1席", value: "1", radioId: "modal_open_0",
    name: "ctl00$Main$SeatListItemRepeater$ctl00$SeatListItem$SeatAmountRepeater$ctl00$SeatAmountLinkButton$HdnAmount",
    href: "javascript:__doPostBack('ctl00$Main$SeatListItemRepeater$ctl00$SeatListItem$SeatAmountRepeater$ctl00$SeatAmountLinkButton$LinkButton','')"
  };
  assert.equal(isOneSeatLink(link), true);
  const row14 = value => value.replace("Repeater$ctl00$SeatListItem", "Repeater$ctl14$SeatListItem");
  assert.equal(isOneSeatLink({ ...link, radioId: "modal_open_14", name: row14(link.name), href: row14(link.href) }), true);
  for (const change of [
    { text: "2席" }, { text: "11席" }, { text: "1セット（4席×1）" }, { value: "2" },
    { radioId: "modal_open_1" }, { name: row14(link.name) }, { href: row14(link.href) },
    { href: link.href.replace("AmountRepeater$ctl00", "AmountRepeater$ctl01") },
    { href: link.href + ";submit()" }, { href: "#" }, { name: "" }
  ]) {
    assert.equal(isOneSeatLink({ ...link, ...change }), false, JSON.stringify(change));
  }
});

test("席種IDの桁数・席数の位置・送信先の表記が違っても、同じ1席の単一の送信だけを許可する", () => {
  for (const [radio, row, index] of [["0", "00", "00"], ["07", "7", "03"], ["19", "19", "00"], ["127", "127", "10"]]) {
    const base = `ctl00$Main$SeatListItemRepeater$ctl${row}$SeatListItem$SeatAmountRepeater$ctl${index}$SeatAmountLinkButton`;
    const target = base + "$LinkButton";
    const link = { text: "1席", value: "1", radioId: "modal_open_" + radio, name: base + "$HdnAmount" };
    const accepts = href => isOneSeatLink({ ...link, href });
    assert.ok(accepts(`javascript:__doPostBack('${target}','')`));
    assert.ok(accepts(`javascript: __doPostBack( "${target}", '' );`));
    assert.ok(!accepts(`javascript:__doPostBack('${target}','1')`));
    assert.ok(!accepts(`javascript:__doPostBack('${target}',''); other()`));
    assert.ok(!accepts(`javascript:__doPostBack('${target.replace("SeatAmountRepeater", "OtherRepeater")}','')`));
  }
});
