// ページの読み込み中や監視の停止中も表示する。毎秒の描画はサイトのDOM監視から分離する。
(() => {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      :host {
        all: initial;
        position: fixed;
        z-index: 2147483647;
        top: max(8px, env(safe-area-inset-top));
        right: max(10px, env(safe-area-inset-right));
        pointer-events: none !important;
        user-select: none;
      }
      time {
        display: flex;
        align-items: baseline;
        gap: 2px;
        padding: 6px 10px;
        border: 1px solid #ffffff40;
        border-radius: 10px;
        background: #10243bed;
        box-shadow: 0 2px 8px #00163133;
        color: #e2ecf6;
        font: 600 15px/1 system-ui, sans-serif;
        font-variant-numeric: tabular-nums;
      }
      strong { font-size: 22px; color: #fff; }
      .refresh { background: #ffe174; color: #433800; }
      .refresh strong { color: #201a00; }
    </style>
    <time aria-live="off"><span></span><strong></strong></time>`;
  const clock = root.querySelector("time");
  const hoursMinutes = root.querySelector("span");
  const seconds = root.querySelector("strong");
  let timer;

  function render() {
    clearTimeout(timer);
    if (!extensionContext.active()) return host.remove();
    if (document.hidden) return;
    const now = Date.now();
    const time = formatLocalTime(now);
    hoursMinutes.textContent = time.slice(0, 6);
    const second = time.slice(6, 8);
    seconds.textContent = second;
    clock.classList.toggle("refresh", REFRESH_SECONDS.includes(Number(second)));
    if (!host.isConnected) document.documentElement?.append(host);
    // 処理が遅れた場合も、次の秒の境界に合わせ直す。
    timer = setTimeout(render, 1_000 - now % 1_000);
  }

  document.addEventListener("visibilitychange", render);
  window.addEventListener("pagehide", () => clearTimeout(timer));
  window.addEventListener("pageshow", event => {
    if (event.persisted) render();
  });
  render();
})();
