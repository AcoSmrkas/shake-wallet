import MessageTypes from "@src/util/messageTypes";
import {AppService} from "@src/util/svc";
import {MessageAction} from "@src/util/postMessage";
import {toDollaryDoos} from "@src/util/number";
import {dappOrigin} from "@src/background/sender";
import MessageSender = chrome.runtime.MessageSender;

type Controller = (app: AppService, message: MessageAction, sender: MessageSender) => Promise<any>;

type Waiter = {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
};

// A dApp request waiting on the user. Only one may be open at a time; the
// confirmation window, the event listeners and the queue entry belong to it
// and are released together in settle().
type DappRequest = {
  id: string;
  origin: string;
  kind: "connect" | "unlock" | "tx";
  // connect() calls from the same origin share one request.
  waiters: Waiter[];
  // Wallet whose queue holds the entry, so cleanup still finds it after the
  // user switches wallet.
  walletId: string | null;
  windowId: number | null;
  queued: boolean;
  // Popup submits in flight (Confirm can be pressed in the window and in the
  // toolbar popup). While any runs, a close or timeout does not settle.
  submits: number;
  // Last submit error reported by the wallet, for the dApp if nobody is left
  // to see it in the window.
  lastError: string;
  // A cancel (wallet switch, disconnect) that arrived during a submit, applied
  // once the submit ends without settling the request.
  cancelReason: string;
  windowClosed: boolean;
  timedOut: boolean;
  settled: boolean;
  cleanups: Array<() => void>;
};

// Chrome stops a service worker whose event has been running for five
// minutes, which would drop the dApp's reply. Settle well before that.
const REQUEST_TIMEOUT_MS = 3.5 * 60 * 1000;
// Upper bound for a signature or broadcast already under way at timeout.
const SUBMIT_BACKSTOP_MS = 60 * 1000;
// After a site's connection request is turned down, it may not reopen the
// wallet window for this long.
const CONNECT_COOLDOWN_MS = 15 * 1000;
const BUSY_MESSAGE = "Another transaction is already pending confirmation.";

let popupId: number | null = null;
let activeRequest: DappRequest | null = null;
const connectRejectedAt = new Map<string, number>();

function newRequestId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function asError(e: any): Error {
  return e instanceof Error ? e : new Error(String(e));
}

// Claims the single request slot. The check and the claim run in one
// synchronous step, so two requests arriving together cannot both pass.
function beginRequest(
  app: AppService,
  origin: string,
  kind: DappRequest["kind"],
  waiter: Waiter,
  walletId: string | null = null
): DappRequest {
  if (activeRequest) throw new Error(BUSY_MESSAGE);

  const req: DappRequest = {
    id: newRequestId(),
    origin,
    kind,
    waiters: [waiter],
    walletId,
    windowId: null,
    queued: false,
    submits: 0,
    lastError: "",
    cancelReason: "",
    windowClosed: false,
    timedOut: false,
    settled: false,
    cleanups: [],
  };

  activeRequest = req;

  const timer = setTimeout(() => {
    req.timedOut = true;

    if (!req.submits) {
      settle(app, req, new Error("request timed out."));
      return;
    }

    // A signature or broadcast is under way and normally reports back. Do
    // not let a hung one hold the slot, but do not claim nothing was sent.
    const backstop = setTimeout(
      () =>
        settle(
          app,
          req,
          new Error("request timed out; the transaction may still have been sent.")
        ),
      SUBMIT_BACKSTOP_MS
    );
    req.cleanups.push(() => clearTimeout(backstop));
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

  if (err && (req.kind === "connect" || req.kind === "unlock")) {
    connectRejectedAt.set(req.origin, Date.now());
  }

  // On success the wallet already removed the entry; doing it again covers a
  // cleanup that failed after the broadcast.
  if (req.queued) {
    app
      .exec("wallet", "removeQueuedRequest", req.id, req.walletId)
      .catch(console.error);
  }

  if (req.windowId !== null && !req.windowClosed) {
    // Forget the window now; the next request must not reuse one that is
    // already closing.
    if (popupId === req.windowId) popupId = null;
    chrome.windows.remove(req.windowId).catch(() => {});
  }

  for (const waiter of req.waiters) {
    if (err) {
      waiter.reject(err);
    } else {
      waiter.resolve(value);
    }
  }
}

// Ends the pending dApp request, if any, when something outside it makes it
// moot: the user switched or reset the wallet, or disconnected the site.
export function cancelActiveRequest(
  app: AppService,
  reason: string,
  filter?: (req: {origin: string; kind: string}) => boolean
) {
  const req = activeRequest;
  if (!req || req.settled) return;
  if (filter && !filter(req)) return;
  // A confirmed submit is already under way; its result decides, and the
  // cancel applies only if it does not go through.
  if (req.submits) {
    req.cancelReason = reason;
    return;
  }
  settle(app, req, new Error(reason));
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
    if (!req.submits) settle(app, req, new Error(req.lastError || "user rejected."));
  };

  chrome.windows.onRemoved.addListener(onRemoved);
  req.cleanups.push(() => chrome.windows.onRemoved.removeListener(onRemoved));

  const popup = await openPopup();

  if (req.settled) {
    // Answered (from the toolbar popup, say) while the window was opening.
    if (popup.id !== undefined) {
      if (popupId === popup.id) popupId = null;
      chrome.windows.remove(popup.id).catch(() => {});
    }
    return;
  }

  req.windowId = popup.id ?? null;
}

// Wraps a popup submit so a window close or timeout that lands while the
// wallet is still loading or signing cannot report "user rejected." for a
// transaction that then goes out.
async function whileSubmitting<T>(app: AppService, run: () => Promise<T>): Promise<T> {
  const req = activeRequest;
  const mark = !!req && req.kind === "tx" && !req.settled;
  if (mark) req!.submits++;

  try {
    return await run();
  } finally {
    if (mark) {
      req!.submits--;
      // Success for this request settles through txAccepted. Anything else
      // with nobody left in the window ends the request here.
      if (
        !req!.settled &&
        !req!.submits &&
        (req!.windowClosed || req!.timedOut || req!.cancelReason)
      ) {
        const reason =
          req!.cancelReason ||
          req!.lastError ||
          (req!.timedOut ? "request timed out." : "user rejected.");
        settle(app, req!, new Error(reason));
      }
    }
  }
}

function track(app: AppService, name: string) {
  app.exec("analytics", "track", {name}).catch(() => {});
}

// Reads and requests from a web page need an origin the user approved through
// connect(). Reads of balance and address also need the wallet unlocked, as
// they did before; queued requests do not, because the confirmation window
// asks for the password first.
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
    // Checked before claiming the slot, so a site that is not connected
    // cannot hold it.
    const origin = await requireConnected(app, sender, {unlocked: false});
    const {selectedID, selection} = await app.exec("wallet", "getState");

    return new Promise((resolve, reject) => {
      let req: DappRequest;

      try {
        req = beginRequest(app, origin, "tx", {resolve, reject}, selectedID);
      } catch (e) {
        reject(e);
        return;
      }

      (async () => {
        const queue = await app.exec("wallet", "getTxQueue", selectedID);
        if (queue.length) throw new Error("user has unconfirmed tx.");

        track(app, analyticsName);

        const entry = await build(app, message.payload || {});
        if (req.settled) return;

        // The tx was built from the selected wallet's coins; if the user
        // switched wallet meanwhile, even back again, it may be another's.
        const state = await app.exec("wallet", "getState");
        if (state.selection !== selection) throw new Error("wallet changed.");

        // With the window still open the user sees a submit error and can
        // retry or reject; whileSubmitting reports it if nobody is left.
        listen(app, req, "wallet.txSubmitFailed", (meta: any) => {
          if (meta?.requestId === req.id) req.lastError = meta.message || "transaction failed.";
        });
        listen(app, req, "wallet.txAccepted", (value: any, meta: any) => {
          if (meta?.requestId === req.id) settle(app, req, null, value);
        });
        listen(app, req, "wallet.txRejected", (meta: any) => {
          if (meta?.requestId === req.id) settle(app, req, new Error("user rejected."));
        });

        // Marked first: if the write lands and the popup push after it fails,
        // settle must still remove the entry.
        req.queued = true;
        await app.exec(
          "wallet",
          "addTxToQueue",
          {...entry, origin, requestId: req.id},
          req.walletId
        );

        if (req.settled) {
          // Cancelled (wallet switch, say) while the entry was being written.
          await app.exec("wallet", "removeQueuedRequest", req.id, req.walletId);
          return;
        }

        // The site may have been disconnected while the request was built.
        if (!(await app.exec("setting", "isOriginConnected", origin))) {
          throw new Error("not connected. call shake.connect() first.");
        }

        await showPopup(app, req);
      })().catch((e) => settle(app, req, asError(e)));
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

    // Only the page itself may ask to connect, not an ad or embed inside it.
    if (!approved && sender.frameId !== 0) {
      throw new Error("connect() must be called from the top-level page.");
    }

    // A site whose last connect or unlock prompt was turned down may not
    // reopen the window straight away.
    const rejectedAt = connectRejectedAt.get(origin) || 0;
    if (Date.now() - rejectedAt < CONNECT_COOLDOWN_MS) {
      throw new Error("user rejected.");
    }

    const kind = approved ? "unlock" : "connect";

    return new Promise((resolve, reject) => {
      // Several connect() calls from one page wait on the same request.
      const current = activeRequest;
      if (
        current &&
        !current.settled &&
        current.origin === origin &&
        (current.kind === "connect" || current.kind === "unlock")
      ) {
        current.waiters.push({resolve, reject});
        return;
      }

      let req: DappRequest;

      try {
        req = beginRequest(app, origin, kind, {resolve, reject});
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
      })().catch((e) => settle(app, req, asError(e)));
    });
  },

  [MessageTypes.GET_WALLET_STATE]: async (app) => {
    const {locked} = await app.exec("wallet", "getState");
    return {locked};
  },

  [MessageTypes.GET_WALLET_BALANCE]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "getDappBalance");
  },

  [MessageTypes.GET_WALLET_RECEIVE_ADDRESS]: async (app, message, sender) => {
    await requireConnected(app, sender);
    return app.exec("wallet", "getWalletReceiveAddress");
  },

  [MessageTypes.GET_PENDING_TRANSACTIONS]: async (app, message, sender) => {
    await requireConnected(app, sender, {unlocked: false});
    return app.exec("wallet", "getPendingTransactions", undefined, true);
  },

  [MessageTypes.GET_BIDS_BY_NAME]: async (app, message, sender) => {
    await requireConnected(app, sender, {unlocked: false});
    return app.exec("wallet", "getBidsByName", asString(message.payload));
  },

  [MessageTypes.GET_DOMAIN_NAMES]: async (app, message, sender) => {
    await requireConnected(app, sender, {unlocked: false});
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
      account: 0,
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
    // Pages may pass strings. Store numbers, since the edit screen adds the
    // bid to the blind and a string would be concatenated instead.
    const toAmount = (v: unknown): number =>
      typeof v === "number" || (typeof v === "string" && v.trim() !== "")
        ? Number(v)
        : NaN;
    const amount = toAmount(payload.amount);
    const lockup = toAmount(payload.lockup);
    if (!Number.isFinite(amount) || !Number.isFinite(lockup) || amount < 0 || lockup < amount) {
      throw new Error("Invalid bid or lockup amount.");
    }
    const tx = await app.exec("wallet", "createBid", {
      name: payload.name,
      amount,
      lockup,
    });
    return {...tx, bid: amount};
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

// The wallet the popup showed when it sent the message.
const shownWallet = (message: MessageAction) => message.meta?.walletId;

// Popup requests that act on the selected wallet go through forWallet, and ones
// that build a TX through buildForWallet. Ones that only read pass the wallet's
// id on, since another one may be selected by now. A new one must too.
const forShown = (method: string): Controller => async (app, message) =>
  app.exec("wallet", "forWallet", shownWallet(message), method, message.payload);

const buildForShown = (method: string): Controller => async (app, message) =>
  app.exec("wallet", "buildForWallet", shownWallet(message), method, message.payload);

// Handlers for the extension's own pages. backgroundPage.ts only routes here
// after isExtensionPage(sender) passes.
const controllers: {[type: string]: Controller} = {
  // In-wallet signing (Settings UI): the user is already inside the wallet,
  // so sign directly and return the signature instead of routing through the
  // dApp confirmation popup.
  [MessageTypes.SIGN_MESSAGE_WITH_NAME_DIRECT]: async (app, message) => {
    const {name, msg, password} = message.payload || {};

    track(app, "Shake Sign with Name");

    return app.exec(
      "wallet",
      "forWallet",
      shownWallet(message),
      "signMessageWithNameDirect",
      name,
      msg,
      password
    );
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
    const origin = asString(message.payload);
    // Remove first, so a request racing this one fails its connection check.
    const res = await app.exec("setting", "removeConnectedOrigin", origin);
    cancelActiveRequest(app, "user rejected.", (req) => req.origin === origin);
    return res;
  },

  [MessageTypes.GET_AUTO_LOCK_MINUTES]: async (app) => {
    return app.exec("setting", "getAutoLockMinutes");
  },

  [MessageTypes.SET_AUTO_LOCK_MINUTES]: async (app, message) => {
    const {locked} = await app.exec("wallet", "getState");
    if (locked) throw new Error("Unlock the wallet to change this setting.");
    return app.exec("setting", "setAutoLockMinutes", message.payload);
  },

  [MessageTypes.GET_WALLET_STATE]: async (app, message) => {
    return app.exec("wallet", "getState");
  },

  [MessageTypes.SELECT_ACCOUNT]: forShown("selectAccount"),

  // A pending dApp transaction was built from the current wallet's coins and
  // queued in its queue; any of these makes it moot.
  [MessageTypes.SELECT_WALLET]: async (app, message) => {
    const {selectedID} = await app.exec("wallet", "getState");
    if (message.payload !== selectedID) {
      cancelActiveRequest(app, "wallet changed.", (req) => req.kind === "tx");
    }
    return app.exec("wallet", "selectWallet", message.payload);
  },

  [MessageTypes.RESET_WALLET]: async (app, message) => {
    cancelActiveRequest(app, "wallet changed.", (req) => req.kind === "tx");
    return app.exec("wallet", "resetWallet");
  },

  [MessageTypes.REMOVE_WALLET]: async (app, message) => {
    const id = shownWallet(message);
    const {selectedID} = await app.exec("wallet", "getState");
    if (id === selectedID) {
      cancelActiveRequest(app, "wallet changed.", (req) => req.kind === "tx");
    }
    return app.exec("wallet", "forWallet", id, "removeWallet", id);
  },

  [MessageTypes.GENERATE_NEW_MNEMONIC]: async (app, message) => {
    return app.exec("wallet", "generateNewMnemonic");
  },

  [MessageTypes.CREATE_NEW_WALLET]: async (app, message) => {
    cancelActiveRequest(app, "wallet changed.", (req) => req.kind === "tx");
    return app.exec("wallet", "createWallet", message.payload);
  },

  [MessageTypes.CREATE_NEW_WALLET_ACCOUNT]: forShown("createWalletAccount"),

  [MessageTypes.GET_WALLETS_INFO]: async (app, message) => {
    return app.exec("wallet", "getWalletsInfo");
  },

  [MessageTypes.GET_ACCOUNT_INFO]: async (app, message) => {
    return app.exec(
      "wallet",
      "getAccountInfo",
      message.payload?.account,
      message.payload?.id
    );
  },

  [MessageTypes.GET_ACCOUNT_KEY]: async (app, message) => {
    return app.exec(
      "wallet",
      "getAccountKey",
      message.payload?.account,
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
      "forWallet",
      shownWallet(message),
      "renameAccount",
      message.payload.account,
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
    return app.exec(
      "wallet",
      "getWalletBalance",
      message.payload?.id,
      message.payload?.account
    );
  },

  [MessageTypes.GET_WALLET_INFO]: async (app, message) => {
    return app.exec("wallet", "getWalletInfo", message.payload);
  },

  [MessageTypes.UNLOCK_WALLET]: forShown("unlockWallet"),

  [MessageTypes.ADD_TX_QUEUE]: async (app, message) => {
    // origin and requestId mark dApp requests; only the background sets them.
    // walletId is the wallet the TX was built for, see buildForWallet.
    const {origin, requestId, walletId, ...txJSON} = message.payload || {};
    return app.exec("wallet", "forWallet", walletId, "addTxToQueue", txJSON);
  },

  [MessageTypes.SUBMIT_TX]: async (app, message) => {
    return whileSubmitting(app, () =>
      app.exec("wallet", "forWallet", shownWallet(message), "submitTx", {
        hash: message.payload?.hash,
      })
    );
  },

  [MessageTypes.UPDATE_TX_FROM_QUEUE]: async (app, message) => {
    const {walletId, ...txJSON} = message.payload?.txJSON || {};
    return app.exec("wallet", "forWallet", walletId, "updateTxFromQueue", {
      oldJSON: message.payload?.oldJSON,
      txJSON,
    });
  },

  [MessageTypes.REJECT_TX]: async (app, message) => {
    return app.exec("wallet", "forWallet", shownWallet(message), "rejectTx", {
      hash: message.payload?.hash,
    });
  },

  [MessageTypes.REMOVE_TX_FROM_QUEUE]: forShown("removeTxFromQueue"),

  [MessageTypes.UPDATE_TX_QUEUE]: async (app, message) => {
    return app.exec("wallet", "updateTxQueue");
  },

  [MessageTypes.GET_TX_QUEUE]: async (app, message) => {
    return app.exec("wallet", "getTxQueue", message.payload);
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

  [MessageTypes.REVEAL_SEED]: forShown("revealSeed"),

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
    return app.exec(
      "wallet",
      "getBidsByName",
      message.payload,
      shownWallet(message)
    );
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
      "forWallet",
      shownWallet(message),
      "getNonce",
      message.payload.name,
      message.payload.address,
      message.payload.bid
    );
  },

  [MessageTypes.IMPORT_NONCE]: async (app, message) => {
    return app.exec(
      "wallet",
      "forWallet",
      shownWallet(message),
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
      message.payload.index,
      shownWallet(message)
    );
  },

  [MessageTypes.GET_DOMAIN_NAME]: async (app, message) => {
    return app.exec(
      "wallet",
      "getDomainName",
      message.payload,
      shownWallet(message)
    );
  },

  [MessageTypes.GET_DOMAIN_NAMES]: async (app, message) => {
    return app.exec("wallet", "getDomainNames", message.payload);
  },

  [MessageTypes.CREATE_OPEN]: buildForShown("createOpen"),

  [MessageTypes.CREATE_BID]: buildForShown("createBid"),

  [MessageTypes.CREATE_REVEAL]: buildForShown("createReveal"),

  [MessageTypes.CREATE_REDEEM]: buildForShown("createRedeem"),

  [MessageTypes.CREATE_RENEW]: buildForShown("createRenew"),

  [MessageTypes.CREATE_UPDATE]: buildForShown("createUpdate"),

  [MessageTypes.CREATE_TRANSFER]: buildForShown("createTransfer"),

  [MessageTypes.CREATE_FINALIZE]: buildForShown("createFinalize"),

  [MessageTypes.CREATE_CANCEL]: buildForShown("createCancel"),

  [MessageTypes.CREATE_TX]: buildForShown("createTx"),

  [MessageTypes.CREATE_SEND]: buildForShown("createSend"),

  [MessageTypes.USE_LEDGER_PROXY]: async (app, message) => {
    return whileSubmitting(app, () =>
      app.exec("wallet", "forWallet", shownWallet(message), "useLedgerProxy", {
        hash: message.payload?.hash,
      })
    );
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
