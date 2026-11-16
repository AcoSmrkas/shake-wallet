import MessageSender = chrome.runtime.MessageSender;

const EXTENSION_BASE = chrome.runtime.getURL("");
const EXTENSION_ORIGIN = EXTENSION_BASE.replace(/\/$/, "");

// True only for this extension's own pages (the action popup, the confirmation
// window). Content scripts carry the extension id too, so the id alone proves
// nothing; their sender.url is the web page's URL, set by the browser.
//
// sender.tab is not required to be absent: the confirmation window is opened
// with chrome.windows.create, so its page lives in a tab and Chrome fills in
// sender.tab for it. No extension HTML page is web-accessible, so a web page
// cannot frame one of ours to borrow its URL.
export function isExtensionPage(sender: MessageSender): boolean {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (typeof sender.url !== "string") return false;
  if (!sender.url.startsWith(EXTENSION_BASE)) return false;
  if (sender.origin !== undefined && sender.origin !== EXTENSION_ORIGIN) {
    return false;
  }
  if (sender.tab && sender.frameId !== 0) return false;
  return true;
}

// The web origin of a dApp request: the origin of the frame whose content
// script relayed it. Opaque and non-web origins are refused.
export function dappOrigin(sender: MessageSender): string {
  let origin = sender?.origin;

  if (!origin && typeof sender?.url === "string") {
    try {
      origin = new URL(sender.url).origin;
    } catch (e) {
      origin = undefined;
    }
  }

  if (!origin || !/^https?:\/\/[^/]+$/.test(origin)) {
    throw new Error("unsupported origin.");
  }

  return origin;
}
