// この関数だけを座席一覧の MAIN ワールドで実行する。外側の変数は参照できない。
// 拡張側から javascript: リンクを直接押すと、送信処理が制限されることがある。
function submitOneSeat(requestId, expiresAt) {
  const prefix = "[JRA 1席] ページ";
  const manager = window.Sys?.WebForms?.PageRequestManager?.getInstance?.();
  const progress = document.querySelector('[role="status"] > .close-when-bfc');
  const processing = () => progress && progress.getBoundingClientRect().height > 0 &&
    progress.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  if (manager?.get_isInAsyncPostBack?.() || processing()) {
    // まだ要素を要求しておらず、クリックは一度も実行していない。
    return { busy: true };
  }
  if (typeof window.__doPostBack !== "function") {
    return { error: "サイトの席数送信処理を確認できませんでした。" };
  }

  // この呼び出し中だけ応答を受け付ける。ページ内をIDで探し直さない。
  let link, destination, error;
  const reply = requestId + "-result";
  function receive(event) {
    if (event.target === document) error = event.detail;
    else {
      link = event.target;
      destination = event.detail;
    }
  }
  document.addEventListener(reply, receive, { capture: true, once: true });
  try {
    document.dispatchEvent(new Event(requestId));
  } finally {
    document.removeEventListener(reply, receive, true);
  }
  if (error === "busy") return { busy: true };
  if (!link?.isConnected || !destination || !(Date.now() < expiresAt)) {
    return { error: error || "「1席」のクリック許可を確認できませんでした。" };
  }

  return new Promise(resolve => {
    let observer, clickEvent, finished = false;
    const timer = setTimeout(() => {
      const outcome = !clickEvent ? "no-event" : clickEvent.defaultPrevented ? "prevented" : "no-request";
      finish({ outcome });
    }, 2_000);
    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      observer?.disconnect();
      manager?.remove_beginRequest?.(onRequest);
      if (result.started) console.info(prefix, result.started === "request" ?
        "対象の非同期通信が始まりました。" : "処理中表示への変化を確認しました。");
      else console.warn(prefix, "送信開始を確認できません。再送しません。", result.outcome);
      resolve(result);
    }
    function onClick(event) {
      if (event.target === link) clickEvent = event;
    }
    function onRequest(sender, args) {
      // 同じページ上のログアウトなど、別の操作の通信を数えない。
      const body = args.get_request?.()?.get_body?.();
      const target = new URLSearchParams(body).get("__EVENTTARGET");
      if (target ? target === destination : args.get_postBackElement?.() === link) {
        finish({ started: "request" });
      } else {
        console.debug(prefix, "別の操作による通信を除外しました。");
      }
    }
    if (manager?.add_beginRequest && manager.remove_beginRequest) {
      manager.add_beginRequest(onRequest);
    } else if (progress) {
      // 非同期通信のイベントを利用できない場合は、処理中表示への変化を確認する。
      observer = new MutationObserver(() => {
        if (processing()) finish({ started: "progress" });
      });
      observer.observe(progress.parentElement, { attributes: true, attributeFilter: ["style", "class", "aria-hidden", "hidden"] });
    }
    // クリックイベントの発生と、送信開始は別々に確認する。
    document.addEventListener("click", onClick, true);
    try {
      console.info(prefix, "「1席」の click() を実行します。");
      link.click();
      console.info(prefix, "click() が終了しました。", {
        イベント検出: !!clickEvent, 既定動作の取消: clickEvent?.defaultPrevented
      });
    } catch {
      finish({ outcome: "click-error" });
    } finally {
      document.removeEventListener("click", onClick, true);
    }
  });
}
