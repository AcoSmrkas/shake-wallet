import MessageTypes from "@src/util/messageTypes";
import {AppService} from "@src/util/svc";
import {MessageAction} from "@src/util/postMessage";
import {toDollaryDoos} from "@src/util/number";
import {dappOrigin} from "@src/background/sender";
import MessageSender = chrome.runtime.MessageSender;

type Controller = (app: AppService, message: MessageAction, sender: MessageSender) => Promise<any>;

// A dApp request waiting on the user. Only one may be open at a time; the
// confirmation window, the event listeners and the queue entry belong to it
// and are released together in settle().
type DappRequest = {
  id: string;
  origin: string;
  kind: "connect" | "unlock" | "tx";
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  windowId: number | null;
  queued: boolean;
  submitting: boolean;
  windowClosed: boolean;
  timedOut: boolean;
  settled: boolean;
  cleanups: Array<() => void>;
};

const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

let popupId: number | null = null;
let activeRequest: DappRequest | null = null;

function newRequestId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Claims the single request slot synchronously, before any await, so two
// requests arriving together cannot both pass the check.
function beginRequest(
  app: AppService,
  origin: string,
  kind: DappRequest["kind"],
  resolve: (data: any) => void,
  reject: (err: Error) => void
): DappRequest {
  if (activeRequest) {
    throw new Error("Another request is already pending confirmation.");
  }

  const req: DappRequest = {
    id: newRequestId(),
    origin,
    kind,
    resolve,
    reject,
    windowId: null,
    queued: false,
    submitting: false,
    windowClosed: false,
    timedOut: false,
    settled: false,
    cleanups: [],
  };

  activeRequest = req;

  const timer = setTimeout(() => {
    req.timedOut = true;
    // A signature or broadcast already under way reports back on its own.
    if (!req.submitting) settle(app, req, new Error("request timed out."));
  }, REQUEST_TIMEOUT_MS);
  req.cleanups.push(() => clearTimeout(timer));

  return req;
}

function settle(app: AppService, req: DappRequest, err: Error | null, value?: any) {
  if (req.settled) return;
  req.settled = true;

  for (const cleanup of req.cleanups.splice(0)) {
    try {
      cleanup();
    } catch (e) {
      console.error(e);
    }
  }

  if (activeRequest === req) activeRequest = null;

  if (err && req.queued) {
    app.exec("wallet", "removeQueuedRequest", req.id).catch(console.error);
  }

  if (req.windowId !== null && !req.windowClosed) {
    chrome.windows.remove(req.windowId).catch(() => {});
  }

  if (err) {
    req.reject(err);
  } else {
    req.resolve(value);
  }
}

function listen(app: AppService, req: DappRequest, event: string, handler: (...args: any[]) => void) {
  app.on(event, handler);
  req.cleanups.push(() => {
    app.off(event, handler);
  });
}

async function showPopup(app: AppService, req: DappRequest) {
  const onRemoved = (windowId: number) => {
    if (windowId !== req.windowId) return;
    req.windowClosed = true;
    if (!req.submitting) settle(app, req, new Error("user rejected."));
  };

  chrome.windows.onRemoved.addListener(onRemoved);
  req.cleanups.push(() => chrome.windows.onRemoved.removeListener(onRemoved));

  const popup = await openPopup();

  if (req.settled) {
    // Answered (from the toolbar popup, say) while the window was opening.
    if (popup.id !== undefined) chrome.windows.remove(popup.id).catch(() => {});
    return;
  }

  req.windowId = popup.id ?? null;
}

function track(app: AppService, name: string) {
  app.exec("analytics", "track", {name}).catch(() => {});
}

// Reads and requests from a web page need an origin the user approved through
// connect(). Requests that touch wallet data also need the wallet unlocked.
async function requireConnected(
  app: AppService,
  sender: MessageSender,
  opts: {unlocked: boolean} = {unlocked: true}
): Promise<string> {
  const origin = dappOrigin(sender);

  if (!(await app.exec("setting", "isOriginConnected", origin))) {
    throw new Error("not connected. call shake.connect() first.");
  }

  if (opts.unlocked) {
    const {locked} = await app.exec("wallet", "getState");
    if (locked) throw new Error("wallet is locked.");
  }

  return origin;
}

const asString = (value: any): string => (typeof value === "string" ? value : "");

// Builds the tx or signature request in the background, queues it tagged with
// the request id and origin, and opens the confirmation window. The dApp
// promise settles when the user confirms, rejects, or closes the window.
function dappQueuedRequest(
  analyticsName: string,
  build: (app: AppService, payload: any) => Promise<any>
): Controller {
  return async (app, message, sender) => {
    const origin = dappOrigin(sender);

    return new Promise((resolve, reject) => {
      let req: DappRequest;

      try {
        req = beginRequest(app, origin, "tx", resolve, reject);
      } catch (e) {
        reject(e);
        return;
      }

      (async () => {
        await requireConnected(app, sender);

        const queue = await app.exec("wallet", "getTxQueue");
        if (queue.length) throw new Error("user has unconfirmed tx.");

        track(app, analyticsName);

        const entry = await build(app, message.payload || {});
        if (req.settled) return;

        listen(app, req, "wallet.txSubmitting", (meta: any) => {
          if (meta?.requestId === req.id) req.submitting = true;
        });
        listen(app, req, "wallet.txSubmitFailed", (meta: any) => {
          if (meta?.requestId !== req.id) return;
          req.submitting = false;
          // With the window still open the user sees the error and can retry
          // or reject. Otherwise nobody is left to answer.
          if (req.windowClosed || req.timedOut) {
            settle(app, req, new Error(meta.message || "transaction failed."));
          }
        });
        listen(app, req, "wallet.txAccepted", (value: any, meta: any) => {
          if (meta?.requestId === req.id) settle(app, req, null, value);
        });
        listen(app, req, "wallet.txRejected", (meta: any) => {
          if (meta?.requestId === req.id) settle(app, req, new Error("user rejected."));
        });

        await app.exec("wallet", "addTxToQueue", {
          ...entry,
          origin,
          requestId: req.id,
        });
        req.queued = true;

        await showPopup(app, req);
      })().catch((e) => settle(app, req, e instanceof Error ? e : new Error(String(e))));
    });
  };
}

// Handlers reachable from web pages, through the content script. Every one
// derives the requesting origin from the sender and ignores wallet ids or
// accounts in the payload.
export const dappControllers: {[type: string]: Controller} = {
  [MessageTypes.CONNECT]: async (app, message, sender) => {
    const origin = dappOrigin(sender);
    track(app, "Shake Connect");

    const approved = await app.exec("setting", "isOriginConnected", origin);
    const {locked} = await app.exec("wallet", "getState");

    if (approved && !locked) return true;

    return new Promise((resolve, reject) => {
      let req: DappRequest;

      try {
        req = beginRequest(app, origin, approved ? "unlock" : "connect", resolve, reject);
      } catch (e) {
        reject(e);
        return;
      }

      (async () => {
        if (approved) {
          listen(app, req, "wallet.unlocked", () => settle(app, req, null, true));

          // The wallet may have been unlocked since the check above.
          const state = await app.exec("wallet", "getState");
          if (!state.locked) {
            settle(app, req, null, true);
            return;
          }
        }

        await showPopup(app, req);
      })().catch((e) => settle(app, req, e instanceof Error ? e : new Error(String(e))));
    });
  },

  [MessageTypes.GET_WALLET_STATE]: async (app) => {
    const {locked} = await app.exec("wallet", "getState");
    return {locked};
  },

  [MessageTypes.GET_WALLET_BALANCE]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "getWalletBalance");
  },

  [MessageTypes.GET_WALLET_RECEIVE_ADDRESS]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "getWalletReceiveAddress");
  },

  [MessageTypes.GET_PENDING_TRANSACTIONS]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "getPendingTransactions", undefined, true);
  },

  [MessageTypes.GET_BIDS_BY_NAME]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "getBidsByName", asString(message.payload));
  },

  [MessageTypes.GET_DOMAIN_NAMES]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "getDomainNames");
  },

  [MessageTypes.CREATE_REVEAL]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "createReveal", {
      name: asString(message.payload?.name),
    });
  },

  [MessageTypes.HASH_NAME]: async (app, message, sender) => {
    await requireConnected(app, sender, {unlocked: false});
    return app.exec("node", "hashName", asString(message.payload));
  },

  [MessageTypes.VERIFY_MESSAGE]: async (app, message, sender) => {
    await requireConnected(app, sender, {unlocked: false});
    const {msg, signature, address} = message.payload || {};
    return app.exec("node", "verifyMessage", msg, signature, address);
  },

  [MessageTypes.VERIFY_MESSAGE_WITH_NAME]: async (app, message, sender) => {
    await requireConnected(app, sender, {unlocked: false});
    const {msg, signature, name} = message.payload || {};
    return app.exec("node", "verifyMessageWithName", msg, signature, name);
  },

  [MessageTypes.SIGN_MESSAGE]: dappQueuedRequest("Shake Sign", async (app, payload) => {
    if (!asString(payload.msg) || !asString(payload.address)) {
      throw new Error("Requires parameters address of type string and msg of type string.");
    }
    return app.exec("wallet", "createSignMessageRequest", payload.msg, payload.address);
  }),

  [MessageTypes.SIGN_MESSAGE_WITH_NAME]: dappQueuedRequest("Shake Sign with Name", async (app, payload) => {
    if (!asString(payload.msg) || !asString(payload.name)) {
      throw new Error("Requires parameters name of type string and msg of type string.");
    }
    return app.exec("wallet", "createSignMessageRequest", payload.msg, undefined, payload.name);
  }),

  [MessageTypes.SEND_TX]: dappQueuedRequest("Shake Send", (app, payload) =>
    app.exec("wallet", "createSend", {
      rate: +toDollaryDoos(0.01),
      outputs: [
        {
          value: +toDollaryDoos(payload.amount || 0),
          address: payload.address,
        },
      ],
    })
  ),

  [MessageTypes.SEND_OPEN]: dappQueuedRequest("Shake Open", (app, payload) =>
    app.exec("wallet", "createOpen", {name: payload.name})
  ),

  [MessageTypes.SEND_BID]: dappQueuedRequest("Shake Bid", async (app, payload) => {
    const tx = await app.exec("wallet", "createBid", {
      name: payload.name,
      amount: payload.amount,
      lockup: payload.lockup,
    });
    return {...tx, bid: payload.amount};
  }),

  // sendReveal and sendRedeem post the name itself (or null for all names).
  [MessageTypes.SEND_REVEAL]: dappQueuedRequest("Shake Reveal", (app, payload) =>
    app.exec("wallet", "createReveal", {name: typeof payload === "string" ? payload : ""})
  ),

  [MessageTypes.SEND_REDEEM]: dappQueuedRequest("Shake Redeem", (app, payload) =>
    app.exec("wallet", "createRedeem", {name: typeof payload === "string" ? payload : ""})
  ),

  [MessageTypes.SEND_UPDATE]: dappQueuedRequest("Shake Update", (app, payload) =>
    app.exec("wallet", "createUpdate", {name: payload.name, data: payload.data})
  ),

  [MessageTypes.SEND_RENEW]: dappQueuedRequest("Shake Renew", (app, payload) =>
    app.exec("wallet", "createRenew", {name: payload.name})
  ),

  [MessageTypes.SEND_TRANSFER]: dappQueuedRequest("Shake Transfer", (app, payload) =>
    app.exec("wallet", "createTransfer", {name: payload.name, address: payload.address})
  ),

  [MessageTypes.SEND_FINALIZE]: dappQueuedRequest("Shake Finalize", (app, payload) =>
    app.exec("wallet", "createFinalize", {name: payload.name})
  ),

  [MessageTypes.SEND_CANCEL]: dappQueuedRequest("Shake Cancel", (app, payload) =>
    app.exec("wallet", "createCancel", {name: payload.name})
  ),

  [MessageTypes.SEND_ROSEN_BRIDGE_DATA]: dappQueuedRequest("Shake Rosen Bridge Data", (app, payload) =>
    app.exec("wallet", "createRosenBridgeData", {
      receiver: payload.receiver,
      amount: payload.amount,
      data: payload.data,
    })
  ),
};

// Handlers for the extension's own pages. backgroundPage.ts only routes here
// after isExtensionPage(sender) passes.
const controllers: {[type: string]: Controller} = {
  // In-wallet signing (Settings UI): the user is already inside the wallet,
  // so sign directly and return the signature instead of routing through the
  // dApp confirmation popup.
  [MessageTypes.SIGN_MESSAGE_WITH_NAME_DIRECT]: async (app, message) => {
    const {name, msg, password} = message.payload || {};

    track(app, "Shake Sign with Name");

    return app.exec("wallet", "signMessageWithNameDirect", name, msg, password);
  },

  [MessageTypes.GET_PENDING_CONNECT]: async () => {
    const req = activeRequest;
    if (!req || req.kind !== "connect" || req.settled) return null;
    return {id: req.id, origin: req.origin};
  },

  [MessageTypes.APPROVE_CONNECT]: async (app, message) => {
    const req = activeRequest;
    if (!req || req.kind !== "connect" || req.id !== message.payload?.id) {
      throw new Error("No pending connection request.");
    }

    const {locked} = await app.exec("wallet", "getState");
    if (locked) throw new Error("wallet is locked.");
    if (req.settled) throw new Error("No pending connection request.");

    await app.exec("setting", "addConnectedOrigin", req.origin);
    settle(app, req, null, true);
    return true;
  },

  [MessageTypes.REJECT_CONNECT]: async (app, message) => {
    const req = activeRequest;
    if (!req || req.kind !== "connect" || req.id !== message.payload?.id) {
      return false;
    }

    settle(app, req, new Error("user rejected."));
    return true;
  },

  [MessageTypes.GET_CONNECTED_ORIGINS]: async (app) => {
    return app.exec("setting", "getConnectedOrigins");
  },

  [MessageTypes.REVOKE_ORIGIN]: async (app, message) => {
    return app.exec("setting", "removeConnectedOrigin", asString(message.payload));
  },

  [MessageTypes.GET_AUTO_LOCK_MINUTES]: async (app) => {
    return app.exec("setting", "getAutoLockMinutes");
  },

  [MessageTypes.SET_AUTO_LOCK_MINUTES]: async (app, message) => {
    return app.exec("setting", "setAutoLockMinutes", message.payload);
  },

  [MessageTypes.GET_WALLET_STATE]: async (app, message) => {
    return app.exec("wallet", "getState");
  },

  [MessageTypes.SELECT_ACCOUNT]: async (app, message) => {
    return app.exec("wallet", "selectAccount", message.payload);
  },

  [MessageTypes.SELECT_WALLET]: async (app, message) => {
    return app.exec("wallet", "selectWallet", message.payload);
  },

  [MessageTypes.RESET_WALLET]: async (app, message) => {
    return app.exec("wallet", "resetWallet");
  },

  [MessageTypes.REMOVE_WALLET]: async (app, message) => {
    return app.exec("wallet", "removeWallet", message.payload?.id);
  },

  [MessageTypes.GENERATE_NEW_MNEMONIC]: async (app, message) => {
    return app.exec("wallet", "generateNewMnemonic");
  },

  [MessageTypes.CREATE_NEW_WALLET]: async (app, message) => {
    return app.exec("wallet", "createWallet", message.payload);
  },

  [MessageTypes.CREATE_NEW_WALLET_ACCOUNT]: async (app, message) => {
    return app.exec(
      "wallet",
      "createWalletAccount",
      message.payload
    );
  },

  [MessageTypes.GET_WALLETS_INFO]: async (app, message) => {
    return app.exec("wallet", "getWalletsInfo");
  },

  [MessageTypes.GET_ACCOUNT_INFO]: async (app, message) => {
    return app.exec(
      "wallet",
      "getAccountInfo",
      message.payload?.accountName,
      message.payload?.id
    );
  },

  [MessageTypes.GET_ACCOUNT_KEY]: async (app, message) => {
    return app.exec(
      "wallet",
      "getAccountKey",
      message.payload?.accountName,
      message.payload?.id
    );
  },

  [MessageTypes.GET_ACCOUNTS_INFO]: async (app, message) => {
    return app.exec("wallet", "getAccountsInfo", message.payload);
  },

  [MessageTypes.GET_ACCOUNT_NAMES]: async (app, message) => {
    return app.exec("wallet", "getAccountNames", message.payload);
  },

  [MessageTypes.RENAME_ACCOUNT]: async (app, message) => {
    return app.exec(
      "wallet",
      "renameAccount",
      message.payload.currentName,
      message.payload.rename
    );
  },

  [MessageTypes.GET_WALLET_IDS]: async (app, message) => {
    return app.exec("wallet", "getWalletIDs");
  },

  [MessageTypes.GET_WALLET_RECEIVE_ADDRESS]: async (app, message) => {
    return app.exec("wallet", "getWalletReceiveAddress", message.payload);
  },

  [MessageTypes.GET_WALLET_BALANCE]: async (app, message) => {
    return app.exec("wallet", "getWalletBalance", message.payload);
  },

  [MessageTypes.GET_WALLET_INFO]: async (app, message) => {
    return app.exec("wallet", "getWalletInfo", message.payload);
  },

  [MessageTypes.UNLOCK_WALLET]: async (app, message) => {
    return app.exec("wallet", "unlockWallet", message.payload);
  },

  [MessageTypes.ADD_TX_QUEUE]: async (app, message) => {
    // origin and requestId mark dApp requests; only the background sets them.
    const {origin, requestId, ...txJSON} = message.payload || {};
    return app.exec("wallet", "addTxToQueue", txJSON);
  },

  [MessageTypes.SUBMIT_TX]: async (app, message) => {
    return app.exec("wallet", "submitTx", {hash: message.payload?.hash});
  },

  [MessageTypes.UPDATE_TX_FROM_QUEUE]: async (app, message) => {
    return app.exec("wallet", "updateTxFromQueue", message.payload);
  },

  [MessageTypes.REJECT_TX]: async (app, message) => {
    return app.exec("wallet", "rejectTx", {hash: message.payload?.hash});
  },

  [MessageTypes.REMOVE_TX_FROM_QUEUE]: async (app, message) => {
    return app.exec("wallet", "removeTxFromQueue", message.payload);
  },

  [MessageTypes.UPDATE_TX_QUEUE]: async (app, message) => {
    return app.exec("wallet", "updateTxQueue");
  },

  [MessageTypes.GET_TX_QUEUE]: async (app, message) => {
    return app.exec("wallet", "getTxQueue");
  },

  [MessageTypes.GET_PENDING_TRANSACTIONS]: async (app, message) => {
    return app.exec(
      "wallet",
      "getPendingTransactions",
      message.payload?.id,
      message.payload?.shouldBroadcast
    );
  },

  [MessageTypes.GET_NAME_NONCE]: async (app, message) => {
    return app.exec("wallet", "getNameNonce");
  },

  [MessageTypes.GET_TX_NONCE]: async (app, message) => {
    return app.exec("wallet", "getTXNonce");
  },

  [MessageTypes.GET_TRANSACTIONS]: async (app, message) => {
    return app.exec("wallet", "getTransactions", message.payload);
  },

  [MessageTypes.REVEAL_SEED]: async (app, message) => {
    return app.exec("wallet", "revealSeed", message.payload);
  },

  [MessageTypes.RESET_DOMAINS]: async (app, message) => {
    return app.exec("wallet", "resetNames");
  },

  [MessageTypes.LOCK_WALLET]: async (app, message) => {
    return app.exec("wallet", "lockWallet");
  },

  [MessageTypes.CHECK_FOR_RESCAN]: async (app, message) => {
    return app.exec("wallet", "checkForRescan", message.payload);
  },

  [MessageTypes.GET_BIDS_BY_NAME]: async (app, message) => {
    return app.exec("wallet", "getBidsByName", message.payload);
  },

  [MessageTypes.STOP_RESCAN]: async (app, message) => {
    return app.exec("wallet", "stopRescan");
  },

  [MessageTypes.FULL_RESCAN]: async (app, message) => {
    return app.exec("wallet", "fullRescan");
  },

  [MessageTypes.GET_NONCE]: async (app, message) => {
    return app.exec(
      "wallet",
      "getNonce",
      message.payload.name,
      message.payload.address,
      message.payload.bid
    );
  },

  [MessageTypes.IMPORT_NONCE]: async (app, message) => {
    return app.exec(
      "wallet",
      "importNonce",
      message.payload.name,
      message.payload.address,
      message.payload.value
    );
  },

  [MessageTypes.GET_COIN]: async (app, message) => {
    return app.exec(
      "wallet",
      "getCoin",
      message.payload.hash,
      message.payload.index
    );
  },

  [MessageTypes.GET_DOMAIN_NAME]: async (app, message) => {
    return app.exec("wallet", "getDomainName", message.payload);
  },

  [MessageTypes.GET_DOMAIN_NAMES]: async (app, message) => {
    return app.exec("wallet", "getDomainNames", message.payload);
  },

  [MessageTypes.CREATE_OPEN]: async (app, message) => {
    return app.exec("wallet", "createOpen", message.payload);
  },

  [MessageTypes.CREATE_BID]: async (app, message) => {
    return app.exec("wallet", "createBid", message.payload);
  },

  [MessageTypes.CREATE_REVEAL]: async (app, message) => {
    return app.exec("wallet", "createReveal", message.payload);
  },

  [MessageTypes.CREATE_REDEEM]: async (app, message) => {
    return app.exec("wallet", "createRedeem", message.payload);
  },

  [MessageTypes.CREATE_RENEW]: async (app, message) => {
    return app.exec("wallet", "createRenew", message.payload);
  },

  [MessageTypes.CREATE_UPDATE]: async (app, message) => {
    return app.exec("wallet", "createUpdate", message.payload);
  },

  [MessageTypes.CREATE_TRANSFER]: async (app, message) => {
    return app.exec("wallet", "createTransfer", message.payload);
  },

  [MessageTypes.CREATE_FINALIZE]: async (app, message) => {
    return app.exec("wallet", "createFinalize", message.payload);
  },

  [MessageTypes.CREATE_CANCEL]: async (app, message) => {
    return app.exec("wallet", "createCancel", message.payload);
  },

  [MessageTypes.CREATE_TX]: async (app, message) => {
    return app.exec("wallet", "createTx", message.payload);
  },

  [MessageTypes.CREATE_SEND]: async (app, message) => {
    return app.exec("wallet", "createSend", message.payload);
  },

  [MessageTypes.USE_LEDGER_PROXY]: async (app, message) => {
    return app.exec("wallet", "useLedgerProxy", {hash: message.payload?.hash});
  },

  [MessageTypes.HASH_NAME]: async (app, message) => {
    return app.exec("node", "hashName", message.payload);
  },

  [MessageTypes.GET_NAME_RESOURCE]: async (app, message) => {
    return app.exec("node", "getNameResource", message.payload);
  },

  [MessageTypes.GET_NAME_BY_HASH]: async (app, message) => {
    return app.exec("node", "getNameByHash", message.payload);
  },

  [MessageTypes.ESTIMATE_SMART_FEE]: async (app, message) => {
    return app.exec("node", "estimateSmartFee", message.payload);
  },

  [MessageTypes.GET_LATEST_BLOCK]: async (app, message) => {
    return app.exec("node", "getLatestBlock");
  },

  [MessageTypes.VERIFY_MESSAGE]: async (app, message) => {
    const {payload} = message;
    const {msg,signature,address} = payload;
    return app.exec('node', 'verifyMessage', msg, signature, address);
  },

  [MessageTypes.VERIFY_MESSAGE_WITH_NAME]: async (app, message) => {
    const {payload} = message;
    const {msg,signature,name} = payload;
    return app.exec('node', 'verifyMessageWithName', msg, signature, name);
  },

  [MessageTypes.GET_API]: async (app, message) => {
    return app.exec("setting", "getAPI");
  },

  [MessageTypes.SET_RPC_HOST]: async (app, message) => {
    return app.exec("setting", "setRPCHost", message.payload);
  },

  [MessageTypes.SET_RPC_KEY]: async (app, message) => {
    return app.exec("setting", "setRPCKey", message.payload);
  },

  [MessageTypes.GET_ANALYTICS]: async (app, message) => {
    return app.exec("setting", "getAnalytics");
  },

  [MessageTypes.SET_ANALYTICS]: async (app, message) => {
    return app.exec("setting", "setAnalytics", message.payload);
  },

  [MessageTypes.GET_MULTI_ACCOUNTS_ENABLED]: async (app, message) => {
    return app.exec("setting", "getMultiAccountsEnabled");
  },

  [MessageTypes.SET_MULTI_ACCOUNTS_ENABLED]: async (app, message) => {
    return app.exec("setting", "setMultiAccountsEnabled", message.payload);
  },

  [MessageTypes.GET_EXPLORER]: async (app, message) => {
    return app.exec("setting", "getExplorer");
  },

  [MessageTypes.SET_EXPLORER]: async (app, message) => {
    return app.exec("setting", "setExplorer", message.payload);
  },

  [MessageTypes.MP_TRACK]: async (app, message) => {
    return app.exec(
      "analytics",
      "track",
      message.payload.name,
      message.payload.data
    );
  },
};

async function openPopup(): Promise<chrome.windows.Window> {
  if (popupId !== null) {
    try {
      const w = await chrome.windows.get(popupId);
      await chrome.windows.update(popupId, {focused: true});
      return w;
    } catch (e) {
      // Window was closed by the user.
      popupId = null;
    }
  }

  const popup = await chrome.windows.create({
    url: chrome.runtime.getURL("popup.html"),
    type: "popup",
    focused: true,
    width: 357,
    height: 600,
  });

  if (!popup || popup.id === undefined) {
    throw new Error("could not open the wallet window.");
  }

  const id = popup.id;
  popupId = id;

  chrome.windows.onRemoved.addListener(function listener(windowId) {
    if (windowId === id) {
      if (popupId === id) popupId = null;
      chrome.windows.onRemoved.removeListener(listener);
    }
  });

  return popup;
}

export default controllers;
