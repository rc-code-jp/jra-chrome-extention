(() => {
  let initialized = false;
  let generation = 0;
  let timer;
  let watch;
  let candidate;
  let allowSeat = false;
  let userInteracted = false;

  function cancel() {
    clearTimeout(timer);
    watch = null;
    candidate = null;
  }

  function nextRefreshAt(now) {
    // 読み込み時間によるずれが積み重ならないよう、毎回端末の時計に合わせる。
    const minute = now - (now % 60_000);
    for (const second of REFRESH_SECONDS) {
      const target = minute + second * 1_000;
      if (target > now) return target;
    }
    return minute + 60_000 + REFRESH_SECONDS[0] * 1_000;
  }

  function start(state, reloadFirst = false) {
    cancel();
    watch = state;
    // 開始操作のときだけ、表示中の画面を判定せずに更新する。
    if (reloadFirst) return scheduleReload(state);
    const deadline = nextRefreshAt(Date.now());
    const schedule = () => {
      if (watch === state) timer = setTimeout(() => inspect(state, deadline), 800);
    };
    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
  }

  function report(state, type, reason) {
    return extensionContext.send({ type, token: state.token, reason });
  }

  function interrupt(state, reason) {
    if (watch !== state) return;
    cancel();
    report(state, "error", reason).catch(() => {});
  }

  async function inspect(state, deadline, noticeDeadline) {
    if (watch !== state) return;
    if (!extensionContext.active()) return cancel();
    try {
      if (confirmationModals.check() || (noticeDeadline && jraPage.blocked())) {
        const until = noticeDeadline ?? Date.now() + 5_000;
        if (Date.now() >= until) {
          return interrupt(state, "確認画面を閉じられなかったため停止しました。");
        }
        timer = setTimeout(() => inspect(state, deadline, until), 150);
        return;
      }
      const sale = inspectJraSale(state.eventId);
      if (sale.error) return interrupt(state, sale.error);
      if (sale.button) {
        const foundAt = Date.now();
        candidate = { ...sale, foundAt };
        console.info("[JRA 受付]", formatLocalTime(foundAt), "「受付中」を検出しました。");
        await report(state, "found");
        if (watch === state) cancel();
        return;
      }
      return scheduleReload(state, deadline, sale.wait);
    } catch {
      interrupt(state, "画面の判定に失敗しました。");
    }
  }

  async function scheduleReload(state, deadline, reason) {
    try {
      const result = await report(state, deadline ? "wait" : "reload", reason);
      if (watch !== state) return;
      if (!result?.ok || eventIdFromUrl(location.href) !== state.eventId) {
        return interrupt(state, "監視の継続を確認できませんでした。");
      }
      if (deadline) {
        // 初回確認中に過ぎた時刻は飛ばし、予定の秒内に確認が終わればすぐ更新する。
        const now = Date.now();
        const next = Math.max(deadline, nextRefreshAt(now - 1_000));
        timer = setTimeout(() => inspect(state), Math.max(0, next - now));
      } else {
        console.info("[JRA 更新]", formatLocalTime(Date.now()), "ページを再読み込みします。");
        location.reload();
        timer = setTimeout(() => interrupt(state, "ページを更新できませんでした。"), 15_000);
      }
    } catch {
      interrupt(state, "ページの更新に失敗しました。");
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
    if (!jraPage.hitTest(sale.button)) return { error: "ボタンに別の要素が重なっています。" };
    const clickedAt = Date.now();
    if (clickedAt >= expiresAt) return { error: "クリック許可の期限が切れました。" };
    sale.button.click();
    console.info("[JRA 受付]", formatLocalTime(clickedAt), "「受付中」をクリックしました。");
    return { clicked: true, href: sale.href, foundAt: expected.foundAt, clickedAt };
  }

  // ページがすぐ遷移しない手動クリックも、自動操作より優先する。
  function onUserAction(event) {
    if (!event.isTrusted || event.button === 2 || ticketAlert.isTarget(event)) return;
    if (event.type === "click" && event.target === seatSelection.activating) return;
    userInteracted = true;
    seatAmount.userAction(event);
    const control = event.target.closest?.('a, button, [role="button"], [onclick], input[type="submit"], input[type="button"]');
    if (control && (control.innerText || control.value || "").replace(/\s+/g, "") === "ログアウト") {
      if (watch) cancel();
      extensionContext.send({ type: "logout" }).catch(() => {});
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
  document.addEventListener("keydown", event => {
    if (ticketAlert.isTarget(event)) return;
    if (event.isTrusted) userInteracted = true;
    if (["Enter", " ", "Escape"].includes(event.key)) seatAmount.userAction(event);
  }, true);

  function openSeat(message, respond, current) {
    if (current !== generation || !extensionContext.active() || userInteracted) {
      return respond({ error: "画面の移動または手動操作を検出しました。" });
    }
    const remaining = message.seat.expiresAt - Date.now();
    if (!(remaining > 0)) return respond({ error: "座席一覧の操作期限が切れました。" });
    if (confirmationModals.check()) {
      // 一覧の読み込み時にも確認画面が出る場合がある。元の許可期限は延長しない。
      if (remaining < 250) return respond({ error: "座席一覧の確認画面が閉じませんでした。" });
      setTimeout(() => openSeat(message, respond, current), 100);
      return;
    }
    const opened = seatSelection.openFirstSeat(message.seat);
    if (!opened.clicked) return respond(opened);
    const waiting = seatAmount.begin(opened, message.amount);
    respond({ clicked: true, name: opened.name, waiting });
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    switch (message.type) {
      case "pageAlert":
        ticketAlert.show(message.alert);
        return respond({ ok: true });
      case "dismissAlert":
        ticketAlert.hide(message.id);
        return respond({ ok: true });
      case "start":
        if (!initialized || watch || eventIdFromUrl(location.href) !== message.eventId) {
          return respond({ ok: false });
        }
        start(message, true);
        return respond({ ok: true });
      case "cancel":
        if (watch?.id === message.id) cancel();
        return respond({ ok: true });
      case "click":
        return respond(click(message));
      case "openSeat": {
        const retry = message.seat.step === "result";
        const allowed = retry ? seatAmount.takeRetry(message.seat.token) : allowSeat;
        if (!allowed || userInteracted) return respond({ error: "画面の移動または手動操作を検出しました。" });
        allowSeat = false;
        openSeat(message, respond, generation);
        return true;
      }
      case "cancelAmount":
        seatAmount.cancel();
        return respond({ ok: true });
    }
  });

  async function initialize(restored = false) {
    const current = ++generation;
    const navigation = performance.getEntriesByType("navigation")[0]?.type;
    const reload = !restored && navigation === "reload";
    const navigate = !restored && navigation === "navigate";
    allowSeat = navigate;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await extensionContext.send({ type: "ready", reload, navigate }).catch(() => null);
      if (current !== generation) return;
      if (result?.ok) {
        allowSeat = false;
        initialized = true;
        if (result.pageAlert) ticketAlert.show(result.pageAlert);
        if (result.watch) start(result.watch);
        return;
      }
    }
    allowSeat = false;
    cancel();
  }

  window.addEventListener("pagehide", () => {
    ticketAlert.hide();
    generation++;
    allowSeat = false;
    initialized = false;
    seatAmount.cancel();
    cancel();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) initialize(true).catch(cancel);
  });
  initialize().catch(cancel);
})();
