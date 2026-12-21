const test = require("node:test");
const assert = require("node:assert/strict");
const {
  eventIdFromUrl, isMonitoring, isTargetTab, acceptsReport, canResume, isVerifiedEntry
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

test("古い文書やトークン、更新中・停止後の検出報告を拒否する", () => {
  const state = { phase: "waiting", documentId: "doc", token: "current" };
  const found = { type: "found", token: "current" };
  assert.equal(acceptsReport(state, found, "doc"), true);
  assert.equal(acceptsReport(state, found, "old"), false);
  assert.equal(acceptsReport(state, { ...found, token: "old" }, "doc"), false);
  assert.equal(acceptsReport(null, found, "doc"), false);
  assert.equal(acceptsReport({ ...state, phase: "reloading" }, found, "doc"), false);
  for (const phase of ["done", "manual", "error", "unknown"]) {
    assert.equal(isMonitoring({ phase }), false);
    assert.equal(acceptsReport({ ...state, phase }, found, "doc"), false);
  }
});
