import * as React from "react";
import * as ReactDOM from "react-dom";
import Popup from "@src/ui/pages/Popup";
import {Provider} from "react-redux";
import configureAppStore from "@src/ui/store/configureAppStore";
import {HashRouter} from "react-router-dom";
import {isMobileBrowser} from "@src/util/platform";

// Set before the first render: popup.scss sizes the app to the screen on
// mobile, where popup.html opens as a full page, instead of as the desktop
// card.
if (isMobileBrowser()) {
  document.documentElement.classList.add("is-mobile");
}

const store = configureAppStore();

// Redux pushes come only from the background worker. runtime.sendMessage
// reaches every extension page, so this would otherwise also see content
// script relays and the other popup's requests (unlock_wallet carries the
// password, which redux-logger prints in dev builds). Content scripts always
// carry a tab, and popup.html is the only extension page.
const POPUP_URL = chrome.runtime.getURL("popup.html");

chrome.runtime.onMessage.addListener((action, sender) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return;
  if (sender.url && sender.url.startsWith(POPUP_URL)) return;
  store.dispatch(action);
});

document.addEventListener("DOMContentLoaded", async () => {
  await chrome.tabs.query({active: true, currentWindow: true});
  chrome.runtime.connect();

  const popup = document.getElementById("popup");

  if (!popup) {
    console.error("Popup element not found");
    return;
  }

  ReactDOM.render(
    <Provider store={store}>
      <HashRouter>
        <Popup />
      </HashRouter>
    </Provider>,
    popup
  );
});
