// この関数だけを座席一覧の MAIN ワールドで実行する。外側の変数は参照できない。
// 拡張側から javascript: リンクを直接押すと、送信処理が制限されることがある。
function submitOneSeat(requestId, expiresAt) {
  const manager = window.Sys?.WebForms?.PageRequestManager?.getInstance?.();
  const progress = document.querySelector('[role="status"] > .close-when-bfc');
  const processing = () => progress && progress.getBoundingClientRect().height > 0 &&
    progress.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  if (manager?.get_isInAsyncPostBack?.() || processing()) {
    return { error: "サイトが別の処理を実行中のため、席数を送信しませんでした。" };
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
  if (!link?.isConnected || !destination || !(Date.now() < expiresAt)) {
    return { error: error || "「1席」のクリック許可を確認できませんでした。" };
  }

  return new Promise(resolve => {
    let observer;
    const timer = setTimeout(() => finish(null), 2_000);
    function finish(result) {
      clearTimeout(timer);
      observer?.disconnect();
      manager?.remove_beginRequest?.(onRequest);
      resolve(result);
    }
    function onRequest(sender, args) {
      // 同じページ上のログアウトなど、別の操作の通信を数えない。
      const body = args.get_request?.()?.get_body?.();
      const target = new URLSearchParams(body).get("__EVENTTARGET");
      if (target ? target === destination : args.get_postBackElement?.() === link) {
        finish({ started: "request" });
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
    try {
      link.click();
    } catch {
      finish(null);
    }
  });
}
