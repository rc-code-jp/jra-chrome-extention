const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "page.js"), "utf8");

function loginPage() {
  const controls = [];
  const document = { body: { innerText: "" }, querySelectorAll: () => controls };
  const page = vm.runInNewContext(source + "\njraPage", { document });
  function add(text, type = "") {
    const control = {
      type, value: text, innerText: type ? "" : text, measurements: 0,
      matches: () => type === "button" || type === "submit",
      closest: () => null, checkVisibility: () => !control.hidden,
      getBoundingClientRect() {
        control.measurements++;
        return { width: 100, height: 30 };
      }
    };
    controls.push(control);
    return control;
  }
  return { add, page, document };
}

test("ログインの表示がない場合は判定を保留し、座席リンクの位置は調べない", () => {
  const { add, page } = loginPage();
  const seat = add("1席");
  const logout = add("ログ アウト");
  logout.hidden = true;
  assert.equal(page.loggedIn(), null);
  logout.hidden = false;
  assert.equal(page.loggedIn(), true);
  assert.equal(seat.measurements, 0);
});

test("ログアウト表示があっても、ログインボタンの再表示やセッション切れを毎回検出する", () => {
  for (const type of ["", "button", "submit", "password"]) {
    const { add, page, document } = loginPage();
    add("ログアウト");
    const login = add(type === "password" ? "" : "ログインする", type);
    login.hidden = true;
    assert.equal(page.loggedIn(), true);
    login.hidden = false;
    assert.equal(page.loggedIn(), false);
    login.hidden = true;
    document.body.innerText = "セッションの有効期限が切れました。";
    assert.equal(page.loggedIn(), false);
  }
});
