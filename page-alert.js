// サイトのスタイルや確認欄の探索から通知を分離し、フォーカスは移動しない。
const ticketAlert = (() => {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      :host {
        all: initial;
        position: fixed;
        z-index: 2147483647;
        inset: max(16px, env(safe-area-inset-top)) 16px auto;
        max-width: 880px;
        margin: auto;
      }
      .banner {
        display: flex;
        align-items: center;
        gap: 20px;
        padding: 20px 22px 20px 26px;
        border: 1px solid #ffffff70;
        border-radius: 18px;
        background: linear-gradient(110deg, #075fdf, #0648bd);
        color: white;
        font: 600 17px/1.5 system-ui, sans-serif;
        box-shadow: 0 8px 30px #00226740, 0 2px 6px #00226729;
      }
      svg { display: block; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
      .bell { flex: none; width: 32px; padding: 14px; border-radius: 50%; background: #ffffff24; }
      .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
      strong { display: block; font-size: clamp(22px, 3.4vw, 32px); line-height: 1.3; font-weight: 800; }
      span { display: block; margin-top: 4px; }
      button {
        flex: none;
        padding: 10px;
        border-radius: 50%;
        border: 1px solid #ffffff70;
        background: transparent;
        color: inherit;
        cursor: pointer;
      }
      button:hover { background: #ffffff30; }
      button:focus-visible { outline: 3px solid white; outline-offset: 3px; }
      @media (max-width: 600px), (max-height: 420px) {
        :host { inset: max(8px, env(safe-area-inset-top)) 8px auto; }
        .banner { padding: 14px 12px 14px 18px; gap: 10px; font-size: 14px; border-radius: 14px; }
        .bell { display: none; }
        strong { font-size: 21px; }
      }
    </style>
    <div class="banner" lang="ja">
      <svg class="bell" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M18 8a6 6 0 1 0-12 0c0 6-3 7-3 9h18c0-2-3-3-3-9M10 21a3 3 0 0 0 4 0M2 8a10 10 0 0 1 2-6M22 8a10 10 0 0 0-2-6"/>
      </svg>
      <div class="text" role="alert" aria-atomic="true"><strong></strong><span></span></div>
      <button type="button" aria-label="通知を閉じる">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>
      </button>
    </div>`;

  let current;
  let dismissed;

  function hide(id) {
    if (id && current?.id !== id) return;
    setAlertSeat(null);
    host.remove();
    current = null;
  }

  function show(alert) {
    if (!alert || alert.id === dismissed || current?.id === alert.id) return;
    // テスト通知で監視結果を隠さない。
    if (alert.test && current && !current.test) return;
    current = alert;
    if (!host.isConnected) document.documentElement.append(host);
    root.querySelector("strong").textContent = alert.title;
    root.querySelector("span").textContent = alert.message;
    setAlertSeat(alert.test ? null : alert.seat);
  }

  function allowSeatNotice(id, seat) {
    if (current && !current.test && current.id === id) setAlertSeat(seat);
  }

  root.querySelector("button").addEventListener("click", event => {
    event.stopPropagation();
    if (!event.isTrusted || !current) return;
    const { id, test } = current;
    dismissed = id;
    hide();
    if (!test) extensionContext.send({ type: "dismissAlert", id }).catch(() => {});
  });

  return { show, hide, allowSeatNotice, host, isTarget: event => event.target === host };
})();
