import WalletService from "@src/background/services/wallet";
import {MessageAction} from "@src/util/postMessage";
import {AppService} from "@src/util/svc";
import SettingService from "@src/background/services/setting";
import NodeService from "@src/background/services/node";
import controllers, {dappControllers} from "@src/background/controllers";
import MessageTypes from "@src/util/messageTypes";
import AnalyticsService from "@src/background/services/analytics";
import {isExtensionPage} from "@src/background/sender";
import {DAPP_MESSAGE_TYPES} from "@src/util/dappMessageTypes";
import MessageSender = chrome.runtime.MessageSender;

const AUTO_LOCK_ALARM = "autoLock";
// Popup traffic is chatty; re-arming the alarm on every message is wasted work.
const AUTO_LOCK_TOUCH_INTERVAL_MS = 15 * 1000;

(async function () {
  let app: AppService;
  let lastAutoLockTouch = 0;

  // MV3: Use native Chrome API instead of webextension-polyfill
  chrome.runtime.onMessage.addListener((request: any, sender: any, sendResponse: any) => {
    (async () => {
      await waitForStartApp();

      try {
        const res = await handleMessage(app, request, sender);
        sendResponse([null, res]);
      } catch (e: any) {
        sendResponse([e?.message || "request failed.", null]);
      }
    })();
    return true; // Required for async sendResponse
  });

  const startedApp = new AppService();
  startedApp.add("setting", new SettingService());
  startedApp.add("analytics", new AnalyticsService());
  startedApp.add("node", new NodeService());
  startedApp.add("wallet", new WalletService());
  await startedApp.start();
  app = startedApp;

  app.on("wallet.locked", async () => {
    chrome.alarms.clear(AUTO_LOCK_ALARM).catch(() => {});

    const tabs = await chrome.tabs.query({active: true});
    for (let tab of tabs) {
      try {
        await chrome.tabs.sendMessage(tab.id as number, {
          type: MessageTypes.DISCONNECTED,
        });
      } catch (e) {
        // Tabs without our content script (chrome://, the store) reject.
      }
    }
  });

  app.on("wallet.unlocked", () => {
    lastAutoLockTouch = 0;
    touchAutoLock().catch((e) => console.error("auto-lock:", e));
  });

  // MV3: Handle chrome.alarms for persistent polling
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    await waitForStartApp();

    if (alarm.name === 'walletPoller') {
      await app.exec('wallet', 'runPollerTick');
    }

    if (alarm.name === AUTO_LOCK_ALARM) {
      try {
        const {locked} = await app.exec("wallet", "getState");
        if (!locked) await app.exec("wallet", "lockWallet");
      } catch (e) {
        console.error("auto-lock failed:", e);
      }
    }
  });

  // MV3: Service worker lifecycle - restore state on startup
  chrome.runtime.onStartup.addListener(async () => {
    console.log('Service worker starting up...');
    // App initialization happens in the main IIFE above
  });

  // Inactivity lock. Only extension-page traffic counts as activity, so a web
  // page that keeps the worker alive cannot keep the wallet unlocked.
  async function touchAutoLock() {
    const now = Date.now();
    if (now - lastAutoLockTouch < AUTO_LOCK_TOUCH_INTERVAL_MS) return;
    lastAutoLockTouch = now;

    const {locked} = await app.exec("wallet", "getState");
    if (locked) {
      await chrome.alarms.clear(AUTO_LOCK_ALARM);
      return;
    }

    const minutes = await app.exec("setting", "getAutoLockMinutes");
    await chrome.alarms.create(AUTO_LOCK_ALARM, {delayInMinutes: minutes});
  }

  async function handleMessage(app: AppService, message: MessageAction, sender: MessageSender) {
    if (!message || typeof message.type !== "string") {
      throw new Error("unsupported request.");
    }

    if (isExtensionPage(sender)) {
      touchAutoLock().catch((e) => console.error("auto-lock:", e));

      const controller = controllers[message.type];
      if (!controller) return;

      const res = await controller(app, message, sender);

      if (message.type === MessageTypes.SET_AUTO_LOCK_MINUTES) {
        // Apply a shorter time now rather than at the next touch.
        lastAutoLockTouch = 0;
        await touchAutoLock().catch((e) => console.error("auto-lock:", e));
      }

      return res;
    }

    // Anything else is a web page reaching us through the content script.
    if (!DAPP_MESSAGE_TYPES.has(message.type)) {
      throw new Error("unsupported request.");
    }

    const controller = dappControllers[message.type];
    if (!controller) throw new Error("unsupported request.");
    return controller(app, message, sender);
  }

  async function waitForStartApp() {
    return new Promise((resolve) => {
      if (app) {
        resolve(true);
        return;
      }

      setTimeout(async () => {
        await waitForStartApp();
        resolve(true);
      }, 500);
    });
  }
})();
