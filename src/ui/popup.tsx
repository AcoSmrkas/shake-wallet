import * as React from "react";
import * as ReactDOM from "react-dom";
import Popup from "@src/ui/pages/Popup";
import {Provider} from "react-redux";
import configureAppStore from "@src/ui/store/configureAppStore";
import {HashRouter} from "react-router-dom";

const store = configureAppStore();

// Redux pushes come from the background worker. Content scripts can reach
// this listener too (runtime.sendMessage goes to every extension page), so
// drop anything sent from a tab.
chrome.runtime.onMessage.addListener((action, sender) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return;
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
