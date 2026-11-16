import MessageTypes from "@src/util/messageTypes";
import {DAPP_MESSAGE_TYPES} from "@src/util/dappMessageTypes";

(async function () {
  const url = chrome.runtime.getURL("js/shake.js");
  const container = document.head || document.documentElement;
  const scriptTag = document.createElement("script");
  scriptTag.src = url;
  scriptTag.setAttribute("async", "false");
  container.insertBefore(scriptTag, container.children[0]);
  container.removeChild(scriptTag);

  const reply = (nonce: any, payload: [string | null, any]) => {
    window.postMessage(
      {
        target: "shake-injectedscript",
        payload,
        nonce,
      },
      "*"
    );
  };

  window.addEventListener("message", async (event) => {
    // Only the page's own window may talk to the wallet. Messages posted from
    // other frames (ads, embeds) have a different source.
    if (event.source !== window) return;

    const data = event.data;
    if (!data || data.target !== "shake-contentscript") return;

    const message = data.message;
    const type = message && typeof message === "object" ? message.type : null;

    if (typeof type !== "string" || !DAPP_MESSAGE_TYPES.has(type)) {
      reply(data.nonce, ["unsupported request.", null]);
      return;
    }

    let res: any;
    try {
      res = await chrome.runtime.sendMessage({
        type,
        payload: message.payload,
      });
    } catch (e: any) {
      res = [e?.message || "wallet unavailable.", null];
    }

    reply(data.nonce, Array.isArray(res) ? (res as [string | null, any]) : ["wallet unavailable.", null]);
  });

  chrome.runtime.onMessage.addListener((action: any) => {
    switch (action.type) {
      case MessageTypes.DISCONNECTED:
        reply("disconnect", [null, null]);
        return;
      case MessageTypes.NEW_BLOCK:
        reply("newBlock", [null, action.payload]);
        return;
    }
  });
})();
