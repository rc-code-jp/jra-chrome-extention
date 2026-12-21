(() => {
  let initialized = false;
  let generation = 0;
  let timer;
  let watch;
  let candidate;
  let guarded = false;

  function cancel() {
    clearTimeout(timer);
    watch = null;
    candidate = null;
    setConfirmationEnabled(false);
  }

  function start(state) {
    cancel();
    watch = state;
    const deadline = Date.now() + REFRESH_INTERVAL_MS;
    const schedule = () => {
      if (watch === state) timer = setTimeout(() => inspect(state, deadline), 800);
    };
    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
  }

  function report(state, type, reason) {
    return chrome.runtime.sendMessage({ type, token: state.token, reason });
  }

  function interrupt(state, reason) {
    if (watch !== state) return;
    cancel();
    report(state, "error", reason).catch(() => {});
  }

  async function inspect(state, deadline) {
    if (watch !== state) return;
    try {
      const sale = inspectJraSale(state.eventId);
      if (sale.error) return interrupt(state, sale.error);
      if (sale.button) {
        candidate = sale;
        await report(state, "found");
        if (watch === state) cancel();
        return;
      }
      const result = await report(state, deadline ? "wait" : "reload", sale.wait);
      if (watch !== state) return;
      if (!result?.ok || eventIdFromUrl(location.href) !== state.eventId) {
        return interrupt(state, "監視の継続を確認できませんでした。");
      }
      if (deadline) {
        timer = setTimeout(() => inspect(state), Math.max(0, deadline - Date.now()));
      } else {
        location.reload();
        timer = setTimeout(() => interrupt(state, "ページを更新できませんでした。"), 15_000);
      }
    } catch {
      interrupt(state, "画面の判定または更新に失敗しました。");
    }
  }

  function click({ token, expiresAt }) {
    if (token !== watch?.token || !candidate) return { error: "クリック許可が無効です。" };
    const { eventId } = watch;
    const expected = candidate;
    cancel();
    if (!expected.button.isConnected || !Number.isFinite(expiresAt) || Date.now() >= expiresAt) {
      return { error: "クリック対象または許可の有効期限を確認できません。" };
    }
    expected.button.scrollIntoView({ block: "center", behavior: "instant" });
    const sale = inspectJraSale(eventId);
    if (sale.button !== expected.button || sale.href !== expected.href ||
        sale.text !== expected.text || sale.onclick !== expected.onclick) {
      return { error: "クリック直前に画面が変わったため、操作を中止しました。" };
    }
    const rect = sale.button.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!sale.button.contains(hit)) return { error: "ボタンに別の要素が重なっています。" };
    if (Date.now() >= expiresAt) return { error: "クリック許可の期限が切れました。" };
    sale.button.click();
    return { clicked: true };
  }

  // ページがすぐ遷移しない手動クリックも、自動操作より優先する。
  function onUserAction(event) {
    if (!event.isTrusted || event.button === 2) return;
    const control = event.target.closest?.('a, button, [role="button"], [onclick], input[type="submit"], input[type="button"]');
    if (control && (control.innerText || control.value || "").replace(/\s+/g, "") === "ログアウト") {
      if (watch) cancel();
      chrome.runtime.sendMessage({ type: "logout" }).catch(() => {});
      return;
    }
    if (!watch) return;
    const button = event.target.closest?.("#receptionGroup0 .flow_panel .btn_01");
    if (!button) return;
    const state = watch;
    cancel();
    const target = button.matches("a.btn_01") && isVerifiedEntry({
      text: button.innerText.replace(/\s+/g, ""),
      href: button.href,
      onclick: button.getAttribute("onclick")?.trim()
    }, state.eventId);
    report(state, target ? "manual" : "error", "発売スケジュールの手動操作を検出したため停止しました。").catch(() => {});
  }
  document.addEventListener("pointerdown", onUserAction, true);
  document.addEventListener("click", onUserAction, true);

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    switch (message.type) {
      case "start":
        if (!initialized || watch || eventIdFromUrl(location.href) !== message.eventId) {
          return respond({ ok: false });
        }
        start(message);
        return respond({ ok: true });
      case "cancel":
        if (watch?.id === message.id) cancel();
        return respond({ ok: true });
      case "click":
        return respond(click(message));
    }
  });

  async function initialize(restored = false) {
    const current = ++generation;
    guarded = false;
    const reload = !restored && performance.getEntriesByType("navigation")[0]?.type === "reload";
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await chrome.runtime.sendMessage({ type: "ready", reload }).catch(() => null);
      if (current !== generation) return;
      if (typeof result?.manual === "boolean") {
        initialized = true;
        if (result.watch) start(result.watch);
        else if (!result.manual && !guarded) setConfirmationEnabled(true);
        return;
      }
    }
    cancel();
  }

  // 手動操作中は、別タブや復元された画面でも確認操作を再開しない。
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.manualGuard?.newValue) {
      guarded = true;
      setConfirmationEnabled(false);
    }
  });
  window.addEventListener("pagehide", () => {
    generation++;
    initialized = false;
    cancel();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) initialize(true).catch(cancel);
  });
  initialize().catch(cancel);
})();
