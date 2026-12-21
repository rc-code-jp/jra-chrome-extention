(() => {
  const interval = 10_000;
  let initialized = false;
  let timer;
  let token;
  let candidate;

  function cancel() {
    clearTimeout(timer);
    token = null;
    candidate = null;
    setConfirmationEnabled(false);
  }

  function start(id) {
    cancel();
    token = id;
    // 初期描画直後の状態を避ける。更新前にも再度判定する。
    const deadline = Date.now() + interval;
    timer = setTimeout(() => inspect(id, deadline), 800);
  }

  async function inspect(id, deadline) {
    if (id !== token) return;
    const report = (type, reason) => chrome.runtime.sendMessage({ type, token: id, reason });
    try {
      const sale = inspectJraSale();
      const { button, wait, error } = sale;
      if (error) return await report("error", error);
      if (button) {
        candidate = sale;
        return await report("found");
      }
      if (deadline) {
        const result = await report("wait", wait);
        if (result?.ok && token === id) {
          timer = setTimeout(() => inspect(id), Math.max(0, deadline - Date.now()));
        }
      } else {
        const result = await report("reload");
        if (result?.ok && token === id && location.href === TARGET_URL) {
          location.reload();
          // ページの離脱時は pagehide で取り消す。
          timer = setTimeout(() => report("error", "ページを更新できませんでした。"), 15_000);
        }
      }
    } catch {
      await report("error", "画面の判定または更新に失敗しました。").catch(() => {});
    }
  }

  function click(id) {
    const expected = candidate;
    const current = token;
    cancel();
    // 許可を待つ間のログアウト、ボタンの差し替え、無効化を検出する。
    if (id !== current || !expected?.button.isConnected) {
      return { error: "クリック対象を確認できません。" };
    }
    expected.button.scrollIntoView({ block: "center", behavior: "instant" });
    const sale = inspectJraSale();
    if (sale.button !== expected.button || sale.href !== expected.href || sale.text !== expected.text) {
      return { error: "クリック直前に画面が変わったため、操作を中止しました。" };
    }
    const rect = sale.button.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!sale.button.contains(hit)) return { error: "ボタンの上に別の要素があるため、操作を中止しました。" };
    sale.button.click();
    return { clicked: true };
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    switch (message.type) {
      case "start":
        if (!initialized || location.href !== TARGET_URL) return respond({ ok: false });
        start(message.token);
        return respond({ ok: true });
      case "cancel":
        cancel();
        return respond({ ok: true });
      case "click":
        return respond(click(message.token));
    }
  });

  async function initialize() {
    const reload = performance.getEntriesByType("navigation")[0]?.type === "reload";
    const result = await chrome.runtime.sendMessage({ type: "ready", reload });
    initialized = true;
    if (result?.token) start(result.token);
    else if (result?.manual === false) setConfirmationEnabled(true);
  }

  // 戻る・進むで以前のページが復元された場合にも古いタイマーを使わない。
  window.addEventListener("pagehide", () => {
    initialized = false;
    cancel();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) initialize().catch(cancel);
  });
  initialize().catch(cancel);
})();
