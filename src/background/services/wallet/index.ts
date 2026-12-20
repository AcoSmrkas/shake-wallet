import {GenericService} from "@src/util/svc";
import {get, put, del} from "@src/util/db";
import pushMessage from "@src/util/pushMessage";
import {
  LedgerHSD,
  LedgerChange,
  LedgerCovenant,
  LedgerInput,
  USB,
} from "hsd-ledger/lib/hsd-ledger-browser";
import {
  ActionType as WalletActionType,
  setWalletBalance,
  setReceiveAddress,
} from "@src/ui/ducks/wallet";
import {ActionType as AppActionType} from "@src/ui/ducks/app";
import {
  ledgerConnectShow,
  ledgerConnectHide,
  ledgerConfirmed,
  ledgerConnectErr,
} from "@src/ui/ducks/ledger";
import {
  setTransactions,
  SIGN_MESSAGE_METHOD,
  SIGN_MESSAGE_WITH_NAME_METHOD,
  SignMessageRequest,
  Transaction,
} from "@src/ui/ducks/transactions";
import {setDomainNames} from "@src/ui/ducks/domains";
import {setTXQueue} from "@src/ui/ducks/queue";
import {toDollaryDoos} from "@src/util/number";
import BlindBid from "@src/background/services/wallet/blind-bid";
import BidReveal from "@src/background/services/wallet/bid-reveal";
import {UpdateRecordType} from "@src/contentscripts/shake";
import {encodeRecordsJSON, resourceFromHex} from "@src/util/records";
import {getBidBlind, getTXAction} from "@src/util/transaction";
import {setInfo} from "@src/ui/ducks/node";
import nodeService from "../node";
import crypto from "crypto";
const Mnemonic = require("hsd/lib/hd/mnemonic");
const WalletDB = require("hsd/lib/wallet/walletdb");
const TXDB = require("hsd/lib/wallet/txdb");
const {MapRecord} = require("hsd/lib/wallet/records");
const Network = require("hsd/lib/protocol/network");
const Covenant = require("hsd/lib/primitives/covenant");
const rules = require("hsd/lib/covenants/rules");
const {states} = require("hsd/lib/covenants/namestate");
const Address = require("hsd/lib/primitives/address");
const TX = require("hsd/lib/primitives/tx");
const NameState = require("hsd/lib/covenants/namestate");
const common = require("hsd/lib/wallet/common");
const Account = require("hsd/lib/wallet/account");
const ChainEntry = require("hsd/lib/blockchain/chainentry");
const MTX = require("hsd/lib/primitives/mtx");
const Output = require("hsd/lib/primitives/output");
const Outpoint = require("hsd/lib/primitives/outpoint");
const MasterKey = require("hsd/lib/wallet/masterkey");
const policy = require("hsd/lib/protocol/policy");
const BN = require("bcrypto/lib/bn.js");
const bdb = require("bdb");
const DB = require("bdb/lib/db");
const {txdb: layout, wdb: walletLayout} = require("hsd/lib/wallet/layout");
// Blinds hold the value of each bid. It is not on the chain, and a bid cannot
// be revealed without it, so nothing that empties the index may delete them.
const BLINDS = layout.v.min()[0];
const NAME_STATES = layout.A.min()[0];
const ALL_KEYS = {gte: Buffer.from([0x00]), lte: Buffer.from([0xff])};
const {Resource} = require("hsd/lib/dns/resource");

type Scan = {
  walletId: string;
  stopped: boolean;
  // The block it goes up to, and the ones below it, see _loadBlocks.
  tip: {hash: string; height: number};
  blocks: Map<number, any>;
  // How many addresses it has scanned, by account and branch.
  depths: Map<string, number>;
};

type FundingOptions = {
  account: string | number;
  rate?: number;
  // Coins that may be used besides the account's own.
  coins?: any[];
};

type ResourceOpts = {
  // Records as hsd JSON, as dApps send them.
  data?: {
    records: UpdateRecordType[];
  };
  // The encoded resource as hex. The wallet's own pages send this, so records
  // nobody edited (and a queued transaction's records on a fee change) go
  // back byte for byte instead of through hsd's JSON form, which can't
  // express everything the chain holds. Takes precedence over data.
  raw?: string;
};

// Resource bytes for a REGISTER or UPDATE covenant.
const resourceBytes = (opts: ResourceOpts): Buffer => {
  if (opts.raw !== undefined) return resourceFromHex(opts.raw);

  const raw = encodeRecordsJSON(opts.data);

  if (raw.length > rules.MAX_RESOURCE_SIZE)
    throw new Error("Resource exceeds maximum size.");

  return raw;
};

const {Device} = USB;
const blake2b = require("bcrypto/lib/blake2b");
const sha3 = require("bcrypto/lib/sha3");
const Witness = require("hsd/lib/script/witness");
const Coin = require("hsd/lib/primitives/coin");

const {types, typesByVal} = rules;
const networkType = process.env.NETWORK_TYPE || "main";

const LOOKAHEAD = 100;
const MAX_SCAN_PASSES = 10;
// A block further below the tip than this is not expected to be replaced.
const REORG_LIMIT = 100;
const ONE_MINUTE = 60000;
const MAGIC_STRING = `handshake signed message:\n`;

// hsd moves an account by 200 addresses at most. For more it fails an assertion,
// but only after it has added the TX that pays the address. A scan knows later
// addresses than that, so go there in steps.
const {syncDepth} = Account.prototype;
Account.prototype.syncDepth = async function (
  b: any,
  receive: number,
  change: number
) {
  let result = null;

  do {
    const key = await syncDepth.call(
      this,
      b,
      Math.min(receive, this.receiveDepth + this.lookahead + 1),
      Math.min(change, this.changeDepth + this.lookahead + 1)
    );
    result = key || result;
  } while (receive > this.receiveDepth || change > this.changeDepth);

  return result;
};

declare interface WalletService {
  transactions?: any[] | null;
  domains?: any[] | null;
  selectedID: string;
  // The account is told apart by its index. Its name can be changed, and then
  // given to another account, so it is not kept here: getState reads it.
  selectedAccountIndex: number;
  locked: boolean;
  rescanning: boolean;
  watchOnly: boolean;
  _getTxNonce: number;
  _getNameNonce: number;
  _txsSignature: string | null;
  _loggedHiddenNames: Set<string>;
  _skippedByWallet: Map<string, string[]>;
  _syncStatus: {walletId: string; failed: boolean; skipped: number} | null;
  _selectionGen: number;
  // Counts renamed and new accounts, see getState.
  _accountChanges: number;
  _run: number;
  _stateSeq: number;
  _reconciledNames: Set<string>;
  _scan: Scan | null;
  nodeService: any;
}

class WalletService extends GenericService {
  network: typeof Network;
  wdb: typeof WalletDB;
  store: typeof DB;

  private passphrase: string | undefined;
  private unlockInFlight = false;
  // In-memory copy of the backoff, used as a floor in case session storage
  // is unavailable.
  private backoffFloor: {failures: number; blockedUntil: number} = {
    failures: 0,
    blockedUntil: 0,
  };

  constructor() {
    super();
    this.selectedID = "";
    this.selectedAccountIndex = 0;
    this.locked = true;
    this.rescanning = false;
    this.watchOnly = false;
    this._scan = null;
    this._getTxNonce = 0;
    this._getNameNonce = 0;
    this._txsSignature = null;
    this._loggedHiddenNames = new Set();
    this._skippedByWallet = new Map();
    this._syncStatus = null;
    this._selectionGen = 0;
    this._accountChanges = 0;
    this._run = 0;
    this._stateSeq = 0;
    this._reconciledNames = new Set();
    this.nodeService = nodeService;
  }

  // Every popup request that acts on the selected wallet comes through here with
  // the wallet the popup showed. Another one can be selected by now, from a
  // second popup or because the background restarted. Nothing is done then, and
  // the popup is sent the current state.
  //
  // The method starts in the same step as the check, so what it reads of the
  // selection before its first await belongs to that wallet.
  forWallet = async (id: string, method: string, ...args: any[]) => {
    if (!id || id !== this.selectedID) {
      this.pushState();
      throw new Error("wallet changed.");
    }

    // @ts-ignore
    return this[method](...args);
  };

  // Builds a TX for the popup. It is dropped if the wallet changed meanwhile,
  // and names its wallet, so that it cannot be queued in another one.
  buildForWallet = async (id: string, method: string, ...args: any[]) => {
    const gen = this._selectionGen;
    const tx = await this.forWallet(id, method, ...args);
    if (this._selectionGen !== gen) throw new Error("wallet changed.");
    return tx && {...tx, walletId: id};
  };

  lockWallet = async () => {
    this.passphrase = undefined;
    this.locked = true;
    const wallet = await this.wdb.get(this.selectedID);
    if (wallet) await wallet.lock();
    this.emit("locked");
    // The popup may be open (auto-lock); send it to the login screen.
    this.pushState();
  };

  // Every password check goes through here. After a few wrong guesses each
  // further attempt waits longer, up to five minutes. Attempts are serialized
  // so parallel guesses cannot skip the wait.
  //
  // The counters live in chrome.storage.session so that letting the worker
  // idle out does not reset them. Session storage is cleared when the browser
  // restarts and is not readable by content scripts.
  _withPasswordBackoff = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (this.unlockInFlight) {
      throw new Error("A password check is already in progress.");
    }

    this.unlockInFlight = true;

    try {
      const stored = await readBackoff();
      const state = {
        failures: Math.max(stored.failures, this.backoffFloor.failures),
        blockedUntil: Math.max(stored.blockedUntil, this.backoffFloor.blockedUntil),
      };
      const now = Date.now();

      if (now < state.blockedUntil) {
        const seconds = Math.ceil((state.blockedUntil - now) / 1000);
        throw new Error(`Too many failed attempts. Try again in ${seconds}s.`);
      }

      let result: T;

      try {
        result = await fn();
      } catch (e) {
        const failures = state.failures + 1;
        const blockedUntil =
          failures >= 3
            ? Date.now() + Math.min(2 ** (failures - 3) * 5, 300) * 1000
            : 0;
        this.backoffFloor = {failures, blockedUntil};
        await writeBackoff({failures, blockedUntil});
        throw e;
      }

      if (state.failures || state.blockedUntil) {
        this.backoffFloor = {failures: 0, blockedUntil: 0};
        await writeBackoff({failures: 0, blockedUntil: 0});
      }

      return result;
    } finally {
      this.unlockInFlight = false;
    }
  };

  unlockWallet = async (password: string) => {
    await this._unlockWith(password, true);
  };

  // createWallet passes useBackoff false: the password was just chosen, not
  // guessed, and a lockout must not fail a wallet that was already created.
  _unlockWith = async (password: string, useBackoff: boolean) => {
    const walletId = this.selectedID;
    const gen = this._selectionGen;
    const wallet = await this.wdb.get(walletId);
    if (!wallet) throw new Error("No wallet selected.");
    const check = () => wallet.unlock(password, ONE_MINUTE);
    await (useBackoff ? this._withPasswordBackoff(check) : check());
    // The password opened this wallet, not one selected meanwhile.
    if (this._selectionGen !== gen) {
      await wallet.lock();
      throw new Error("wallet changed.");
    }
    this.passphrase = password;
    this.locked = false;
    await wallet.lock();
    this.emit("unlocked", walletId);
    this.checkForRescan().catch((e) =>
      console.error("checkForRescan failed:", e)
    );
  };

  getState = async () => {
    // Reset Wallet deletes the tip records and nothing in the scan
    // path writes them back, so getTip() throws until the worker restarts.
    // Throwing here made every pushState() fail silently for that whole
    // rescan, and fetchWalletState fail in a freshly opened popup.
    let tip = {hash: "", height: -1, time: -1};
    try {
      const t = await this.wdb.getTip();
      tip = {hash: t.hash.toString("hex"), height: t.height, time: t.time};
    } catch (e) {
      // Leave the placeholder; nothing in the popup reads the wallet tip.
    }
    // Read again if an account was renamed or added, or another wallet was
    // selected, meanwhile. No await after this, so all of the state agrees.
    let walletId: string;
    let changes: number;
    let accountNames: string[];
    do {
      walletId = this.selectedID;
      changes = this._accountChanges;
      accountNames = walletId ? await this.getAccountNames(walletId) : [];
    } while (walletId !== this.selectedID || changes !== this._accountChanges);
    // The outcome of the last finished sync, for the header's status color.
    // Keyed by wallet so a switch does not show another wallet's result.
    const sync =
      this._syncStatus && this._syncStatus.walletId === this.selectedID
        ? this._syncStatus
        : null;
    return {
      // So the popup can tell which of two states is newer.
      version: {run: this._run, seq: ++this._stateSeq},
      // Changes with every wallet switch, so a switch away and back shows too.
      selection: this._selectionGen,
      selectedID: this.selectedID,
      selectedAccountIndex: this.selectedAccountIndex,
      selectedAccount: accountNames[this.selectedAccountIndex] || "default",
      accountNames,
      locked: this.locked,
      tip,
      rescanning: this.rescanning,
      // null until a sync of this wallet has finished.
      lastSync: sync ? {failed: sync.failed, skipped: sync.skipped} : null,
      watchOnly: this.watchOnly,
    };
  };

  getWalletInfo = async (id?: string) => {
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const balance = await wallet.getBalance();
    return wallet.getJSON(false, balance);
  };

  // Pure UI notification, and getState reads wdb.getTip(), which THROWS when
  // the tip record is missing — exactly what resetWallet leaves
  // behind. Awaiting this in sync code turned a cosmetic failure into a
  // latched rescanning flag that stopped the wallet syncing for the rest of
  // the worker's life. Nothing here is worth failing a caller over.
  pushState = async () => {
    try {
      await this._pushState();
    } catch (e) {
      console.error("Failed to push wallet state:", e);
    }
  };

  _pushState = async () => {
    const walletState = await this.getState();
    await pushMessage({
      type: WalletActionType.SET_WALLET_STATE,
      payload: walletState,
    });
  };

  pushShakeMessage = async (message: string) => {
    await pushMessage({
      type: AppActionType.SET_SHAKE_MESSAGE,
      payload: message,
    });
  };

  async generateNewMnemonic() {
    return new Mnemonic({bits: 256}).getPhrase().trim();
  }

  selectWallet = async (id: string) => {
    const walletIDs = await this.getWalletIDs();
    // depth -1 means "whatever hsd considers current" (receiveDepth - 1).
    // This used to pass depth: 0, which pins the answer to receive index 0 —
    // a different address from the one the popup shows via fetchReceiveAddress,
    // which sends no depth at all. The same redux field then held two different
    // answers depending on which path last wrote it, so the receive address
    // appeared to flip back and forth. WalletMenu still asks for depth 0 on
    // purpose, for a stable per-wallet avatar, and keeps it in local state.
    const walletOptions = {
      id: id,
      account: 0,
      depth: -1,
    };

    if (!walletIDs.includes(id)) {
      throw new Error(`Cannot find wallet - ${id}`);
    }

    if (this.selectedID !== id) {
      const wallet = await this.wdb.get(id);
      await wallet.lock();
      // No await until all of it is set, so nothing can see the new wallet with
      // the old one's account, password or lists, or the other way around.
      this._setSelectedID(id);
      this.selectedAccountIndex = 0;
      this.transactions = null;
      this.domains = null;
      this.locked = true;
      this.passphrase = undefined;
      this.emit("locked");
      await this.pushState();
      await pushMessage(setTransactions([], id));
      await pushMessage(setDomainNames([], id));
      await pushMessage(setTXQueue([], id));
      try {
        await this._pushBalance(id, 0);
      } catch (e) {
        console.error(e);
      }
    }

    const address = await this.getWalletReceiveAddress(walletOptions);
    await pushMessage(setReceiveAddress(id, 0, address));
  };

  // Every change of selection bumps _selectionGen. Comparing ids at the end of
  // a scan missed a switch away and back, or a wallet that was removed and made
  // again; comparing generations does not.
  _setSelectedID = (id: string) => {
    if (this.selectedID !== id) this._selectionGen++;
    this.selectedID = id;
  };

  getWalletIDs = async (): Promise<string[]> => {
    return await this.wdb.getWallets();
  };

  resetWallet = async () => {
    // Clear the local transaction index (coins, txs) and re-sync from the
    // chain. hsd's per-wallet remove() does async DB reads inside an IndexedDB
    // iterator, which throws "Iterator ended early" in the browser. The
    // callback here is synchronous, so it is browser-safe. With an empty
    // index the rescan re-adds every tx via hsd's insert() path instead of the
    // asserting confirm() path — which is what recovers a wallet whose own
    // broadcast covenant tx got stuck unconfirmed.
    // A scan that is still running would go on from where it is, without the
    // TXs before that, so it ends here.
    this._endScan();
    const unlock = await this.wdb.txLock.lock();

    try {
      const ids = (await this.wdb.getWallets()).filter(
        (w: string) => w !== "primary"
      );

      // Before the index, so that a reset that is cut short is still followed
      // by a full scan.
      for (const id of ids) {
        await del(this.store, `latest_block_${id}`);
        await del(this.store, `tx_queue_${id}`);
        await del(this.store, `sync_skipped_${id}`);
      }

      // The records wdb.wipe() deletes, and the pending TXs (T) and names (N)
      // it forgets, except for the blinds, t[wid]v[hash].
      await deleteKeys(this.wdb.db, (key) => {
        const type = String.fromCharCode(key[0]);
        if (type === "t" && key[5] === BLINDS) return false;
        return "bcetohRTN".includes(type);
      });

      this.transactions = null;
      this.domains = null;
    } finally {
      this._endScan();
      unlock();
    }

    // The caller kicks off a fresh rescan once this returns (firing it here
    // races with the wipe committing), which rebuilds the index via the insert
    // path. The last sync's outcome no longer describes the wiped index.
    this._syncStatus = null;
    this._skippedByWallet.clear();
    this.pushState();

    return {ok: true};
  };

  // Browser-safe reimplementation of hsd's wdb.remove(). hsd deletes a wallet
  // by doing async index cleanups inside IndexedDB cursors, which the browser
  // aborts ("Iterator ended early"). Here every cursor is drained with a
  // synchronous callback that only collects keys/hashes; the async map cleanups
  // run afterwards, outside any open cursor. The whole thing is one batch that
  // is written last, so a failure is atomic (nothing is removed).
  removeWallet = async (id?: string) => {
    const walletName = id || this.selectedID;

    if (!walletName || walletName === "primary") {
      throw new Error("Cannot remove this wallet.");
    }

    const wdb: any = this.wdb;
    const wl = walletLayout;

    const wid = await wdb.ensureWID(walletName);
    const stringId = wid !== -1 ? await wdb.getID(wid) : null;

    if (wid === -1 || !stringId) {
      throw new Error(`Cannot find wallet - ${walletName}`);
    }
    if (stringId === "primary") {
      throw new Error("Cannot remove primary wallet.");
    }

    this._endScan(walletName);

    // txLock first. A scan holds it and then reads the wallet, which takes the
    // readLock; in the other order the two waited for each other forever.
    const unlock1 = await wdb.txLock.lock();
    const unlock2 = await wdb.writeLock.lock();
    const unlock3 = await wdb.readLock.lock(wid);

    try {
      // Drop the extension's cached per-wallet data. Before the wallet, so that
      // a new one with this name is never taken for synced.
      await del(this.store, `latest_block_${walletName}`);
      await del(this.store, `tx_queue_${walletName}`);
      await del(this.store, `sync_skipped_${walletName}`);
      this._skippedByWallet.delete(walletName);

      // Waits for whatever still uses the wallet, like a new account, and stops
      // everything after that. Only then is it known what there is to delete.
      const wallet = wdb.wallets.get(wid);
      if (wallet) {
        await wallet.destroy();
        wdb.unregister(wallet);
      }

      const b = wdb.db.batch();

      b.del(wl.w.encode(wid));
      b.del(wl.W.encode(wid));
      b.del(wl.l.encode(stringId));

      await dropWids(wdb.db, b, SHARED_MAPS, (id) => id === wid);

      // Plain per-wid ranges (safe to delete inside the cursor: no await).
      const removeRange = async (opt: any) => {
        await wdb.db.iterator(opt).each((key: Buffer) => b.del(key));
      };
      await removeRange({gte: wl.P.min(wid), lte: wl.P.max(wid)});
      await removeRange({gte: wl.r.min(wid), lte: wl.r.max(wid)});
      await removeRange({gte: wl.a.min(wid), lte: wl.a.max(wid)});
      await removeRange({gte: wl.i.min(wid), lte: wl.i.max(wid)});
      await removeRange({gte: wl.n.min(wid), lte: wl.n.max(wid)});
      await removeRange({gt: wl.t.encode(wid), lt: wl.t.encode(wid + 1)});

      await b.write();
    } finally {
      this._endScan(walletName);
      unlock3();
      unlock2();
      unlock1();
    }

    // The last one may be the progress of the scan that was ended.
    await this.pushShakeMessage("");

    // Another wallet was selected while this one was being removed.
    if (this.selectedID !== walletName) {
      return {removed: walletName, selectedID: this.selectedID};
    }

    this.transactions = null;
    this.domains = null;

    // Select another wallet if one remains, otherwise clear the selection so
    // the app returns to onboarding.
    const remaining = (await wdb.getWallets()).filter(
      (w: string) => w !== "primary"
    );

    if (remaining.length) {
      await this.selectWallet(remaining[0]);
    } else {
      this._setSelectedID("");
      this.locked = true;
      this.passphrase = undefined;
      this.emit("locked");
    }

    return {removed: walletName, selectedID: this.selectedID};
  };

  getWalletsInfo = async () => {
    const wallets = (await this.wdb.getWallets()).filter((id: string) => id !== 'primary');
    const walletsInfo = [];

    for (const wid of wallets) {
      const info = await this.wdb.get(wid);
      const accounts = await this.getAccountNames(wid);
      const addresses = await this.genAddresses(0, info.accountDepth, 'receive', wid);
      const {
        accountDepth,
        master: {encrypted},
        watchOnly,
      } = info;
      walletsInfo.push({wid, accountDepth, encrypted, watchOnly, accounts, addresses, locked: this.locked});
    }

    return walletsInfo;
  };

  // In the order of their index.
  getAccountNames = async (walletID?: string) => {
    const wallet = await this.wdb.get(walletID || this.selectedID);
    if (wallet) {
    const accounts = await wallet.getAccounts();

    return accounts;
    } else {
      return [];
    }
  };

  getAccountsInfo = async (walletID = "primary") => {
    const wallet = await this.wdb.get(walletID);
    if (wallet) {
    const accounts = [];

    for (let i = 0; i < wallet.accountDepth; i++) {
      const account = await this.getAccountInfo(i, walletID);
      const {accountIndex, name, type, watchOnly, wid} = account;
      accounts.push({accountIndex, name, type, watchOnly, wid});
    }

    return accounts;
  } else {
    return [];
  }
  };

  getAccountInfo = async (accountIndex = 0, id?: string) => {
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);
    if (!wallet) return null;

    const account = await wallet.getAccount(accountIndex);
    if (!account) return null;

    const balance = await wallet.getBalance(accountIndex);
    return {
      wid: walletId,
      ...account.getJSON(balance),
    };
  };

  // Returns the account extended public key (xpub). Backs the GET_ACCOUNT_KEY
  // controller, which previously referenced this method before it existed.
  getAccountKey = async (accountIndex?: number, id?: string): Promise<string | null> => {
    const account = await this.getAccountInfo(accountIndex, id);
    return account ? account.accountKey : null;
  };

  renameAccount = async (accountIndex: number, rename: string) => {
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);

    await wallet.renameAccount(accountIndex, rename);
    this._accountChanges++;
    await this.pushState();
  };

  selectAccount = async (accountIndex: number) => {
    const walletId = this.selectedID;
    const account = await this.getAccountInfo(accountIndex, walletId);

    if (!account) {
      throw new Error(`Cannot find account - ${accountIndex}`);
    }

    const {name, type, watchOnly, wid} = account;
    const walletOptions = {
      id: walletId,
      account: accountIndex,
      depth: -1,
    };

    if (this.selectedID !== walletId) throw new Error("wallet changed.");

    if (this.selectedAccountIndex !== accountIndex) {
      this.selectedAccountIndex = accountIndex;
      this.transactions = null;
      this.domains = null;
      await this.pushState();
      await pushMessage(setTransactions([], walletId));
      await pushMessage(setDomainNames([], walletId));
      await pushMessage(setTXQueue([], walletId));

      try {
        await this._pushBalance(walletOptions.id, accountIndex);
      } catch (e) {
        console.error(e);
      }
    }

    const address = await this.getWalletReceiveAddress(walletOptions);
    await pushMessage(
      setReceiveAddress(walletOptions.id, accountIndex, address)
    );

    return {
      accountIndex,
      name,
      type,
      watchOnly,
      wid,
    };
  };

  getWalletReceiveAddress = async (
    options: {id?: string; account?: number; depth: number} = {
      depth: -1,
    }
  ) => {
    const wallet = await this.wdb.get(options.id || this.selectedID);
    const account = await wallet.getAccount(options.account || 0);
    return account
      .deriveReceive(
        options.depth > -1 ? options.depth : account.receiveDepth - 1
      )
      .getAddress()
      .toString(this.network);
  };

  _pushBalance = async (id: string, account: number) => {
    const balance = await this.getWalletBalance(id, account);
    await pushMessage(setWalletBalance(id, account, balance));
  };

  getWalletBalance = async (id?: string, account?: number) => {
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const balance = await wallet.getBalance(
      account ?? this.selectedAccountIndex
    );
    return wallet.getJSON(false, balance).balance;
  };

  // The default account's balance for dApps. Coinbase that has not matured is
  // left out of the totals, and spendable is what a new TX can use right now.
  getDappBalance = async () => {
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    let coins;
    let balance;

    // Read under the lock, so a TX added or removed in between cannot leave
    // the coins and the totals disagreeing. Nothing in here may take a wdb
    // lock (wdb.get does): removeWallet holds those and waits for this one.
    const unlock = await wallet.writeLock.lock();
    try {
      coins = await wallet.getCoins("default");
      balance = await wallet.getBalance("default");
      // Resetting the wallet ignores the lock. If that happened in between, the
      // totals are empty and the coins are gone too.
      if (balance.tx === 0) coins = [];
    } finally {
      unlock();
    }

    // Only coinbase depends on the height. Use the node's, as funding does, or
    // the last synced one if the node does not answer.
    let height = 0;
    if (coins.some((coin: any) => coin.coinbase)) {
      try {
        height = (await this.exec("node", "getLatestBlock")).height;
      } catch (e) {
        const synced = await get(this.store, `latest_block_${walletId}`);
        height = synced ? synced.height : 0;
      }
    }

    const totals = wallet.getJSON(false, balance).balance;
    let {confirmed, unconfirmed} = totals;
    let spendable = 0;

    for (const coin of coins) {
      // Already counted in the locked totals.
      if (coin.covenant.isNonspendable()) continue;

      if (
        coin.coinbase &&
        (coin.height === -1 ||
          height + 1 < coin.height + this.network.coinbaseMaturity)
      ) {
        unconfirmed -= coin.value;
        if (coin.height !== -1) confirmed -= coin.value;
      } else if (!wallet.txdb.isLocked(coin)) {
        spendable += coin.value;
      }
    }

    return {...totals, confirmed, unconfirmed, spendable};
  };

  getPendingTransactions = async (id: string, shouldBroadcast = true) => {
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const wtxs = await wallet.getPending();
    const txs = [];

    for (const wtx of wtxs) {
      if (!wtx.tx.isCoinbase()) {
        txs.push(wtx.tx);
      }
    }

    const sorted = common.sortDeps(txs);

    if (shouldBroadcast) {
      for (const tx of sorted) {
        await this.exec("node", "sendRawTransaction", tx.toHex());
      }
    }

    return txs.map(tx => tx.getJSON(this.network));
  };

  revealSeed = async (passphrase: string) => {
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const data = await wallet.master.getJSON(this.network, true);

    if (wallet.watchOnly) {
      throw new Error("Cannot reveal seed phrase for watch-only wallet.");
    } else {
      // should always be encrypted - seed cannot be revealed via the UI until
      // the user has finished onboarding. checking here for completeness' sake
      if (!data.encrypted) {
        return data.key.mnemonic.phrase;
      }

      const parsedData = {
        encrypted: data.encrypted,
        alg: data.algorithm,
        iv: Buffer.from(data.iv, "hex"),
        ciphertext: Buffer.from(data.ciphertext, "hex"),
        n: data.n,
        r: data.r,
        p: data.p,
      };

      const mk = new MasterKey(parsedData);
      await this._withPasswordBackoff(() => mk.unlock(passphrase, 100));
      try {
        return mk.mnemonic.getPhrase();
      } finally {
        await mk.lock();
      }
    }
  };

  resetNames = async () => {
    this._getNameNonce++;
  };

  getTransactions = async (opts?: {id?: string; offset: number}) => {
    const {id} = opts || {};
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);

    // The cached list is the selected wallet's.
    if (walletId === this.selectedID && this.transactions?.length) {
      await pushMessage(setTransactions(this.transactions, walletId));
    }

    const latestBlock = await this.exec("node", "getLatestBlock");

    let txs = await wallet.getHistory("default");

    // The cache used to be reused whenever the tx COUNT matched, which is not
    // the same question. A tx confirming leaves the count untouched while its
    // height, and everything the UI renders from it, changes — so a pending
    // send or finalize stayed "pending" in the list until something else
    // happened to move the count. Key on the hashes and heights instead.
    const signature = [
      walletId,
      ...txs.map((tx: any) => `${tx.hash.toString("hex")}:${tx.height}`).sort(),
    ].join(",");

    if (this.transactions && this._txsSignature === signature) {
      return this.transactions;
    }

    // Unconfirmed txs report height <= 0. Treat them as the newest so they
    // sort to the top after the reverse below, instead of being read as the
    // oldest and pinned to the bottom of the list.
    const sortHeight = (h: number) => (h > 0 ? h : Number.MAX_SAFE_INTEGER);

    txs = txs.sort((a: Transaction, b: Transaction) => {
      const ha = sortHeight(a.height);
      const hb = sortHeight(b.height);
      if (ha > hb) return 1;
      if (hb > ha) return -1;
      if (a.time > b.time) return 1;
      if (b.time > a.time) return -1;
      return 0;
    });

    txs = txs.reverse();

    let details = await wallet.toDetails(txs);

    const transactions = [];

    let i = 0;
    for (const item of details) {
      this.pushShakeMessage(`Loading ${++i} of ${details.length} TX...`);
      const json: Transaction = item.getJSON(this.network, latestBlock.height);
      const action = getTXAction(json);
      const blind = action === "BID" && getBidBlind(json);

      if (blind) {
        const bv = await wallet.txdb.getBlind(Buffer.from(blind, "hex"));
        json.blind = bv;
      }

      transactions.push(json);
    }

    if (walletId === this.selectedID) {
      this.transactions = transactions;
      this._txsSignature = signature;
    }
    this.pushShakeMessage("");
    return transactions;
  };

  getCoin = async (hash: string, index: number, id?: string) => {
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);
    return wallet.getCoin(Buffer.from(hash, "hex"), index);
  };

  getDomainName = async (name: string, id?: string) => {
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const res = await this.exec("node", "getNameInfo", name);

    // No result means the RPC call itself failed, which says nothing about
    // the name.
    if (!res || !res.result) {
      const reason = res?.error?.message;
      throw new Error(
        reason
          ? `The node returned an error: ${reason}`
          : "The node didn't return this name's details. Try again."
      );
    }

    // getnameinfo returns no info for a name it doesn't know, or one that has
    // expired.
    const {info} = res.result;
    if (!info) {
      throw new Error("The node has no record of this name. It may have expired.");
    }

    const {owner} = info;
    const coin = await wallet.getCoin(
      Buffer.from(owner.hash, "hex"),
      owner.index
    );

    // Match the pending-covenant detection used by getDomainNames so the domain
    // page can hide name actions while an unconfirmed covenant (e.g. a broadcast
    // renewal or transfer) is still in the mempool.
    let pendingCovenant: string | undefined;
    try {
      const nameHash = rules
        .hashName(Buffer.from(name, "ascii"))
        .toString("hex");
      const wtxs = await wallet.getPending();

      for (const wtx of wtxs) {
        for (const output of wtx.tx.outputs) {
          const {covenant} = output;

          if (!covenant.isName()) {
            continue;
          }

          if (covenant.getHash(0).toString("hex") === nameHash) {
            pendingCovenant = typesByVal[covenant.type];
          }
        }
      }
    } catch (e) {
      console.error("Failed to read pending name covenants:", e);
    }

    return {
      ...info,
      owned: !!coin,
      ownerCovenantType: typesByVal[coin?.covenant.type],
      pendingCovenant,
    };
  };

  // Last resort for a name whose local namestate has drifted out of date.
  //
  // hsd keeps a name's state only from the covenant transactions the wallet
  // itself indexed, and txdb.insert updates it only when the transaction is
  // confirmed AND no undo record already exists for that hash. Miss that
  // window once and the record sticks at whatever it last said, while the
  // transaction still lands in history — the name then shows in Activity and
  // vanishes from Domains. Worse, the transaction is now in history, so every
  // later sync skips it at the `wtx.height > 0` check and never reconsiders.
  // Nothing in the covenant replay path can recover from that.
  //
  // The node has the real answer, and the Domain detail page already trusts
  // it for exactly this reason. Adopt it only when the node's owner outpoint
  // is a coin THIS wallet holds — that is proof of ownership on its own, and
  // it is the one case where overwriting the local record cannot invent an
  // ownership the wallet does not have.
  _reconcileNameFromNode = async (
    wallet: any,
    walletId: string,
    name: string
  ): Promise<{ns: any; coin: any} | null> => {
    if (!name) return null;

    // One node call per hidden name per sync. A wallet that has lost auctions
    // keeps namestate for every one of them, and those never become ours.
    const key = `${walletId}:${name}`;

    if (this._reconciledNames.has(key)) return null;

    this._reconciledNames.add(key);

    try {
      const res = await this.exec("node", "getNameInfo", name);
      const info = res?.result?.info;

      if (!info) return null;

      const ns = new NameState().fromJSON(info);

      if (ns.isNull() || !ns.owner || ns.owner.isNull()) return null;

      const coin = await wallet.getCoin(ns.owner.hash, ns.owner.index);

      if (!coin) return null;

      await this._putNameState(wallet, ns);

      console.warn(
        `Adopted the node's namestate for "${name}": the local owner was ` +
          `stale, and the node's owner ${ns.owner.hash.toString("hex")}:` +
          `${ns.owner.index} is a coin this wallet holds.`
      );

      return {ns, coin};
    } catch (e) {
      console.error(`Could not reconcile "${name}" against the node:`, e);
      return null;
    }
  };

  getDomainNames = async (opts?: {id?: string; nonce: number}) => {
    const {id} = opts || {};
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);

    if (walletId === this.selectedID && this.domains?.length) {
      await pushMessage(setDomainNames(this.domains as any, walletId));
    }

    let domains = await wallet.getNames();

    const latestBlock = await this.exec("node", "getLatestBlock");

    domains = Object.keys(domains).map((name: string) => domains[name]);

    domains = domains.sort((a: any, b: any) => {
      if (a.renewal > b.renewal) return 1;
      if (b.renewal > a.renewal) return -1;
      return 0;
    });

    const result: any[] = [];

    // hsd only updates namestate on confirmation, so a broadcast-but-unmined
    // covenant leaves the name looking untouched. Track the pending covenant
    // per name so the UI can reflect it immediately and, more importantly,
    // refuse a second action that would spend an already-spent name output.
    // Note a cancelled transfer is an UPDATE covenant on-chain (hsd has no
    // CANCEL type), so it is covered by the generic case.
    const pendingCovenants = new Map<string, string>();

    try {
      const wtxs = await wallet.getPending();

      for (const wtx of wtxs) {
        for (const output of wtx.tx.outputs) {
          const {covenant} = output;

          if (!covenant.isName()) {
            continue;
          }

          pendingCovenants.set(
            covenant.getHash(0).toString("hex"),
            typesByVal[covenant.type]
          );
        }
      }
    } catch (e) {
      console.error("Failed to read pending name covenants:", e);
    }

    for (let i = 0; i < domains.length; i++) {
      let domain = domains[i];
      let owner = domain.owner;
      let state = domain.state(latestBlock?.height, this.network);
      let coin = await wallet.getCoin(owner.hash, owner.index);

      if (!coin) {
        const reconciled = await this._reconcileNameFromNode(
          wallet,
          walletId,
          domain.name?.toString("ascii")
        );

        if (reconciled) {
          domain = reconciled.ns;
          owner = domain.owner;
          coin = reconciled.coin;
          state = domain.state(latestBlock?.height, this.network);
        }
      }

      // Both of these drop a name the wallet tracks. Say which one and why:
      // without it a name silently missing from this tab is indistinguishable
      // from a name the wallet never knew about. Once per name per worker —
      // this runs after every sync, and a wallet that has lost auctions keeps
      // namestate for every one of them.
      const label = domain.name?.toString("ascii");

      if (!coin) {
        if (!this._loggedHiddenNames.has(`${walletId}:nocoin:${label}`)) {
          this._loggedHiddenNames.add(`${walletId}:nocoin:${label}`);
          console.warn(
            `Hiding "${label}": owner coin ${owner.hash?.toString("hex")}:` +
              `${owner.index} is not in this wallet. Expected for a name we ` +
              `bid on and lost or transferred away; otherwise a covenant TX ` +
              `is missing from the local index.`
          );
        }
        continue;
      }

      if (state !== 4) {
        if (!this._loggedHiddenNames.has(`${walletId}:state:${label}`)) {
          this._loggedHiddenNames.add(`${walletId}:state:${label}`);
          console.warn(
            `Hiding "${label}": local namestate is ${state}, not CLOSED, at ` +
              `height ${latestBlock?.height}.`
          );
        }
        continue;
      }

      const formatted = domain.format(latestBlock?.height, this.network);

      result.push({
        ...formatted,
        owned: !!coin,
        ownerCovenantType: typesByVal[coin.covenant.type],
        pendingCovenant: pendingCovenants.get(formatted.nameHash),
      });
    }

    if (walletId === this.selectedID) this.domains = result;

    await pushMessage(setDomainNames(result, walletId));

    return result;
  };

  getBidsByName = async (name: string, id?: string) => {
    const walletId = id || this.selectedID;
    const wallet = await this.wdb.get(walletId);

    if (!name) throw new Error("name must not be empty");

    const inputNameHash = name && rules.hashName(name);
    const iter = wallet.txdb.bucket.iterator({
      gte: inputNameHash ? layout.i.min(inputNameHash) : layout.i.min(),
      lte: inputNameHash ? layout.i.max(inputNameHash) : layout.i.max(),
      values: true,
    });

    const iter2 = wallet.txdb.bucket.iterator({
      gte: inputNameHash ? layout.i.min(inputNameHash) : layout.i.min(),
      lte: inputNameHash ? layout.i.max(inputNameHash) : layout.i.max(),
      values: true,
    });

    const raws = await iter.values();
    const keys = await iter2.keys();
    const bids: any[] = [];

    for (let i = 0; i < raws.length; i++) {
      const raw = raws[i];
      const key = keys[i];
      const [nameHash, hash, index] = layout.i.decode(key);

      const bb = BlindBid.decode(raw);

      bb.nameHash = nameHash;
      bb.prevout = new Outpoint(hash, index);

      const bv = await wallet.txdb.getBlind(bb.blind);

      if (bv) bb.value = bv.value;

      bids.push(bb.getJSON());
    }

    return bids;
  };

  addNameState = async (wallet: any, name: string) => {
    // Remember name -> hash from the name we were given, so the confirm
    // screen does not depend on the node answering getnamebyhash.
    if (typeof name === "string" && rules.verifyName(name)) {
      await this.exec(
        "node",
        "addNameHash",
        name,
        rules.hashName(name).toString("hex")
      );
    }
    const nameInfo = await this.exec("node", "getNameInfo", name);

    if (!nameInfo || !nameInfo.result) throw new Error("cannot get name info");
    const ns = new NameState().fromJSON(nameInfo.result.info);

    await this._putNameState(wallet, ns);
  };

  // A rebuild replaces the whole index, so this waits until it is done.
  _putNameState = async (wallet: any, ns: any) => {
    const unlock = await wallet.writeLock.lock();

    try {
      const b = wallet.txdb.bucket.batch();
      const key = layout.A.encode(ns.nameHash);

      if (ns.isNull()) b.del(key);
      else b.put(key, ns.encode());

      await b.write();
    } finally {
      unlock();
    }
  };

  getNonce = async (nameHash: string, addr: string, bid: number) => {
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const address = Address.fromString(addr, this.network);

    const name = await this.exec("node", "getNameByHash", nameHash);
    const nameHashBuf = Buffer.from(nameHash, "hex");
    const nonce = await wallet.generateNonce(nameHashBuf, address, bid);
    const blind = rules.blind(bid, nonce);

    return {
      address: address.toString(this.network),
      blind: blind.toString("hex"),
      nonce: nonce.toString("hex"),
      bid: bid,
      name: name,
      nameHash: nameHash,
    };
  };

  importNonce = async (nameHash: string, addr: string, value: number) => {
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);

    if (!nameHash) throw new Error("Invalid name.");

    if (addr == null) throw new Error("Invalid value.");

    if (value == null) throw new Error("Invalid value.");

    const nameHashBuf = Buffer.from(nameHash, "hex");
    const address = Address.fromString(addr, this.network);

    const blind = await wallet.generateBlind(nameHashBuf, address, value);

    return blind.toString("hex");
  };

  // Wallets with the same seed share the records of their addresses. hsd reads
  // and writes those without a lock, so everything that changes them, here and
  // in a scan, a reset or a removal, holds this one.
  _withTxLock = async (change: () => Promise<any>): Promise<any> => {
    const unlock = await this.wdb.txLock.lock();

    try {
      return await change();
    } finally {
      unlock();
    }
  };

  createWallet = async (options: {
    id: string;
    passphrase: string;
    mnemonic: string;
    optIn: boolean;
    accountKey: string;
    watchOnly: boolean;
  }) => {
    await this.exec("setting", "setAnalytics", options.optIn);
    
    const wallet = await this._withTxLock(() => this.wdb.create(options));
    const balance = await wallet.getBalance();

    await this.selectWallet(options.id);

    await this._unlockWith(options.passphrase, false);

    // Trigger blockchain scan to discover transactions
    this.checkForRescan().catch((e) =>
      console.error("checkForRescan failed:", e)
    );

    return wallet.getJSON(false, balance);
  };

  createWalletAccount = async (accountName: string) => {
    const {selectedID: walletId, passphrase} = this;
    const wallet = await this.wdb.get(walletId);
    const options = {
      name: accountName,
      type: "pubkeyhash",
      passphrase,
    };

    if (!wallet) return null;

    const result = await this._withTxLock(() =>
      wallet.createAccount(options, passphrase)
    );
    this._accountChanges++;
    await this.pushState();
    const balance = await wallet.getBalance(result.accountIndex);

    // The account may have been used before this wallet was restored.
    this.checkForRescan().catch((e) =>
      console.error("checkForRescan failed:", e)
    );

    return {
      wid: walletId,
      ...result.getJSON(balance),
    };
  };

  // Builds a TX with coins from one account, which also gets the change. With
  // no account, hsd takes coins from every account in the wallet.
  //
  // Near hsd's fee cap, dust change is added on top of the fee and hsd refuses
  // the TX. In that case build runs once more with 300 of the fee left out, so
  // the change is a real output. It has to start from an unfunded MTX: inputs
  // that are already set count as preferred ones.
  _withFunding = async (
    funding: FundingOptions,
    build: (options: any) => Promise<any>
  ) => {
    const options = {...funding, rate: funding.rate || undefined};

    try {
      return await build(options);
    } catch (e: any) {
      if (e.message !== "TX exceeds MAX_FEE.") throw e;

      const hardFee = MTX.Selector.MAX_FEE - 300;
      const mtx = await build({...options, hardFee});
      // The size once signed, with a 101 byte witness (signature and key) on
      // every input. Close to the size limit the fee is too little for nodes to
      // relay, and the wallet would keep the coins of a TX that never confirms.
      const size = Math.ceil(mtx.getBaseSize() + (101 * mtx.inputs.length) / 4);
      if (mtx.getFee() < policy.getMinFee(size, policy.MIN_RELAY)) throw e;
      return mtx;
    }
  };

  // Returns a funded copy of mtx.
  _fill = async (wallet: any, mtx: any, funding: FundingOptions) =>
    this._withFunding(funding, async (options) => {
      const funded = mtx.clone();
      await wallet.fill(funded, options);
      return funded;
    });

  // A missed reveal loses the bid, so if the default account cannot pay for it,
  // the others add what is missing, one account at a time. The last one added
  // gets the change.
  _fillReveal = async (
    wallet: any,
    mtx: any,
    rate?: number
  ): Promise<any> => {
    const coins: any[] = [];
    let account = 0;
    let funded: any;

    while (!funded) {
      try {
        funded = await this._fill(wallet, mtx, {account, rate, coins});
      } catch (e: any) {
        const isLast = account + 1 === wallet.accountDepth;
        if (e.type !== "FundingError" || isLast) throw e;
        const unused = await wallet.getCoins(account);
        coins.push(...wallet.txdb.filterLocked(unused));
        account += 1;
      }
    }

    // Change above what that account put in belongs to the ones before it, so
    // their coins were enough after all. hsd can miss that when an account has
    // many small coins. Leave the last account's coins out again.
    const change = funded.outputs[funded.changeIndex];
    for (; change && account > 0; account--) {
      const others = [];
      let own = 0;
      for (const input of funded.inputs) {
        const coin = funded.view.getOutputFor(input);
        const path = await wallet.getPath(coin.address);
        if (path.account === account) own += coin.value;
        else others.push(input);
      }
      if (change.value <= own) break;
      funded.inputs = others;
      change.value -= own;
      change.address = await wallet.changeAddress(account - 1);
    }

    // As hsd does, leave change that is too small for an output to the fee.
    if (change && change.isDust(policy.MIN_RELAY)) {
      funded.outputs.splice(funded.changeIndex, 1);
      funded.changeIndex = -1;
    }

    // That passes hsd's cap only if a coin arrived while this ran. Start again,
    // now that the first account can pay with it.
    if (funded.getFee() > MTX.Selector.MAX_FEE) {
      return this._fillReveal(wallet, mtx, rate);
    }

    return funded;
  };

  // The account holding a name pays for the name's transactions.
  _getNameAccount = async (wallet: any, name: string): Promise<number> => {
    const ns = await wallet.getNameState(rules.hashName(name));
    const coin = ns && (await wallet.getCoin(ns.owner.hash, ns.owner.index));
    const path = coin && (await wallet.getPath(coin.address));
    return path ? path.account : 0;
  };

  createReveal = async (opts: {name: string; rate?: number}) => {
    const {name, rate} = opts || {};
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");

    this.wdb.height = latestBlockNow.height;

    if (name && !rules.verifyName(name)) {
      throw new Error("Invalid name.");
    }

    const rawName = name && Buffer.from(name, "ascii");
    const inputNameHash = name && rules.hashName(rawName);
    const height = this.wdb.height + 1;
    const network = this.network;

    const iter = wallet.txdb.bucket.iterator({
      gte: inputNameHash ? layout.i.min(inputNameHash) : layout.i.min(),
      lte: inputNameHash ? layout.i.max(inputNameHash) : layout.i.max(),
      values: true,
    });

    const iter2 = wallet.txdb.bucket.iterator({
      gte: inputNameHash ? layout.i.min(inputNameHash) : layout.i.min(),
      lte: inputNameHash ? layout.i.max(inputNameHash) : layout.i.max(),
      values: true,
    });

    const raws = await iter.values();
    const keys = await iter2.keys();
    const bids: any[] = [];

    for (let i = 0; i < raws.length; i++) {
      const raw = raws[i];
      const key = keys[i];
      const [nameHash, hash, index] = layout.i.decode(key);

      const ns = await wallet.getNameState(nameHash);

      if (!ns) {
        throw new Error("Auction not found.");
      }

      ns.maybeExpire(height, network);

      const state = ns.state(height, network);

      if (state < states.REVEAL) {
        continue;
      }

      if (state > states.REVEAL) {
        continue;
      }

      const bb = BlindBid.decode(raw);

      bb.nameHash = nameHash;
      bb.prevout = new Outpoint(hash, index);

      const bv = await wallet.txdb.getBlind(bb.blind);

      if (bv) bb.value = bv.value;

      bids.push(bb);
    }

    const mtx = new MTX();

    for (const {prevout, own} of bids) {
      if (!own) continue;

      const {hash, index} = prevout;
      const coin = await wallet.getCoin(hash, index);

      if (!coin) {
        continue;
      }

      if (!(await wallet.txdb.hasCoinByAccount(0, hash, index))) {
        continue;
      }

      const nameHash = rules.hashName(coin.covenant.items[2].toString("utf-8"));
      const ns = await wallet.getNameState(nameHash);

      if (!ns) {
        throw new Error("Auction not found.");
      }

      ns.maybeExpire(height, network);

      const state = ns.state(height, network);

      if (state < states.REVEAL) {
        continue;
      }

      if (state > states.REVEAL) {
        continue;
      }

      // Is local?
      if (coin.height < ns.height) {
        continue;
      }

      const blind = coin.covenant.getHash(3);
      const bv = await wallet.getBlind(blind);

      if (!bv) {
        throw new Error("Blind value not found.");
      }

      const {value, nonce} = bv;

      const output = new Output();
      output.address = coin.address;
      output.value = value;
      output.covenant.type = types.REVEAL;
      output.covenant.pushHash(nameHash);
      output.covenant.pushU32(ns.height);
      output.covenant.pushHash(nonce);

      mtx.addOutpoint(prevout);
      mtx.outputs.push(output);
    }

    if (mtx.outputs.length === 0) {
      throw new Error("No bids to reveal.");
    }

    const funded = await this._fillReveal(wallet, mtx, rate);
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createRedeem = async (opts: {name: string; rate?: number}) => {
    const {name, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    await this.addNameState(wallet, name);
    this.wdb.height = latestBlockNow.height;

    if (!rules.verifyName(name)) {
      throw new Error("Invalid name.");
    }

    const rawName = Buffer.from(name, "ascii");
    const nameHash = rules.hashName(rawName);
    const ns = await wallet.getNameState(nameHash);
    const height = this.wdb.height + 1;
    const network = this.network;

    if (!ns) {
      throw new Error("Auction not found.");
    }

    if (ns.isExpired(height, network)) {
      throw new Error("Name has expired!");
    }

    const state = ns.state(height, network);

    if (state < states.CLOSED) {
      throw new Error("Auction is not yet closed.");
    }

    const iter = wallet.txdb.bucket.iterator({
      gte: nameHash ? layout.B.min(nameHash) : layout.B.min(),
      lte: nameHash ? layout.B.max(nameHash) : layout.B.max(),
      values: true,
    });

    const iter2 = wallet.txdb.bucket.iterator({
      gte: nameHash ? layout.B.min(nameHash) : layout.B.min(),
      lte: nameHash ? layout.B.max(nameHash) : layout.B.max(),
      values: true,
    });

    const raws = await iter.values();
    const keys = await iter2.keys();
    const reveals: any[] = [];

    for (let i = 0; i < raws.length; i++) {
      const raw = raws[i];
      const key = keys[i];
      const [nameHash, hash, index] = layout.B.decode(key);
      const brv = BidReveal.decode(raw);
      brv.nameHash = nameHash;
      brv.prevout = new Outpoint(hash, index);
      reveals.push(brv);
    }

    const mtx = new MTX();

    for (const {prevout, own} of reveals) {
      if (!own) continue;

      // Winner can not redeem
      if (prevout.equals(ns.owner)) continue;

      const {hash, index} = prevout;
      const coin = await wallet.getCoin(hash, index);

      if (!coin) {
        continue;
      }

      if (!(await wallet.txdb.hasCoinByAccount(0, hash, index))) {
        continue;
      }

      // Is local?
      if (coin.height < ns.height) {
        continue;
      }

      mtx.addOutpoint(prevout);

      const output = new Output();
      output.address = coin.address;
      output.value = coin.value;
      output.covenant.type = types.REDEEM;
      output.covenant.pushHash(nameHash);
      output.covenant.pushU32(ns.height);

      mtx.outputs.push(output);
    }

    if (mtx.outputs.length === 0) {
      throw new Error("No reveals to redeem.");
    }

    const funded = await this._fill(wallet, mtx, {account: "default", rate});
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createRegister = async (opts: ResourceOpts & {
    name: string;
    rate?: number;
  }, walletId = this.selectedID) => {
    const {name, rate} = opts;
    const wallet = await this.wdb.get(walletId);
    const raw = resourceBytes(opts);

    if (!rules.verifyName(name)) throw new Error("Invalid name.");

    const rawName = Buffer.from(name, "ascii");
    const nameHash = rules.hashName(rawName);
    const ns = await wallet.getNameState(nameHash);
    const height = this.wdb.height + 1;
    const network = this.network;

    if (!ns) throw new Error("Auction not found.");

    const {hash, index} = ns.owner;
    const coin = await wallet.getCoin(hash, index);

    if (!coin) throw new Error("Wallet did not win the auction.");

    if (ns.isExpired(height, network)) throw new Error("Name has expired!");

    // Is local?
    if (coin.height < ns.height)
      throw new Error("Wallet did not win the auction.");

    if (!coin.covenant.isReveal() && !coin.covenant.isClaim())
      throw new Error("Name must be in REVEAL or CLAIM state.");

    if (coin.covenant.isClaim()) {
      if (height < coin.height + network.coinbaseMaturity)
        throw new Error("Claim is not yet mature.");
    }

    const state = ns.state(height, network);

    if (state !== states.CLOSED) throw new Error("Auction is not yet closed.");

    const output = new Output();
    output.address = coin.address;
    output.value = ns.value;

    output.covenant.type = types.REGISTER;
    output.covenant.pushHash(nameHash);
    output.covenant.pushU32(ns.height);

    output.covenant.push(raw);

    let renewalHeight = height - this.network.names.renewalMaturity * 2;

    if (height < 0) renewalHeight = 0;

    const renewalBlock = await this.exec(
      "node",
      "getBlockByHeight",
      renewalHeight
    );

    output.covenant.pushHash(Buffer.from(renewalBlock.hash, "hex"));

    const mtx = new MTX();
    mtx.addOutpoint(ns.owner);
    mtx.outputs.push(output);

    const account = await this._getNameAccount(wallet, name);
    const funded = await this._fill(wallet, mtx, {account, rate});
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createUpdate = async (opts: ResourceOpts & {
    name: string;
    // The name's resource as hex when the records were loaded for editing.
    // If set and the name's current data differs, the update is refused
    // rather than overwrite records changed in the meantime.
    originalHex?: string;
    rate?: number;
  }) => {
    const {name, originalHex, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    await this.addNameState(wallet, name);

    const raw = resourceBytes(opts);

    if (!rules.verifyName(name)) throw new Error("Invalid name.");

    const rawName = Buffer.from(name, "ascii");
    const nameHash = rules.hashName(rawName);
    const ns = await wallet.getNameState(nameHash);
    const height = this.wdb.height + 1;
    const network = this.network;

    if (!ns) throw new Error("Auction not found.");

    if (
      originalHex != null &&
      ns.data.toString("hex") !== String(originalHex).toLowerCase()
    ) {
      throw new Error(
        "The records changed since you opened this page. Reload it and make your changes again."
      );
    }

    const {hash, index} = ns.owner;
    const coin = await wallet.getCoin(hash, index);

    if (!coin) throw new Error(`Wallet does not own: "${name}".`);

    if (!(await wallet.txdb.hasCoinByAccount(0, hash, index)))
      throw new Error(`Account does not own: "${name}".`);

    if (coin.covenant.isReveal() || coin.covenant.isClaim())
      return this.createRegister(opts, walletId);

    if (ns.isExpired(height, network)) throw new Error("Name has expired!");

    // Is local?
    if (coin.height < ns.height)
      throw new Error(`Wallet does not own: "${name}".`);

    const state = ns.state(height, network);

    if (state !== states.CLOSED) throw new Error("Auction is not yet closed.");

    if (
      !coin.covenant.isRegister() &&
      !coin.covenant.isUpdate() &&
      !coin.covenant.isRenew() &&
      !coin.covenant.isFinalize()
    ) {
      throw new Error("Name must be registered.");
    }

    const output = new Output();
    output.address = coin.address;
    output.value = coin.value;
    output.covenant.type = types.UPDATE;
    output.covenant.pushHash(nameHash);
    output.covenant.pushU32(ns.height);
    output.covenant.push(raw);

    const mtx = new MTX();
    mtx.addOutpoint(ns.owner);
    mtx.outputs.push(output);

    const funded = await this._fill(wallet, mtx, {account: "default", rate});
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createOpen = async (opts: {name: string; rate?: number}) => {
    const {name, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    if (!rules.verifyName(name)) throw new Error("Invalid name.");

    const rawName = Buffer.from(name, "ascii");
    const nameHash = rules.hashName(rawName);
    const height = this.wdb.height + 1;
    const network = this.network;

    if (rules.isReserved(nameHash, height, network))
      throw new Error("Name is reserved.");

    if (!rules.hasRollout(nameHash, height, network))
      throw new Error("Name not yet available.");

    const nameInfo = await this.exec("node", "getNameInfo", name);

    if (!nameInfo || !nameInfo.result) throw new Error("cannot get name info");

    if (nameInfo.result.info) {
      throw new Error("Name is already opened.");
    }

    await this.exec("node", "addNameHash", name, nameHash.toString("hex"));

    const addr = await wallet.receiveAddress(0);

    const output = new Output();
    output.address = addr;
    output.value = 0;
    output.covenant.type = types.OPEN;
    output.covenant.pushHash(nameHash);
    output.covenant.pushU32(0);
    output.covenant.push(rawName);

    const mtx = new MTX();
    mtx.outputs.push(output);

    if (await wallet.txdb.isDoubleOpen(mtx))
      throw new Error(`Already sent an open for: ${name}.`);

    const funded = await this._fill(wallet, mtx, {account: "default", rate});
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createBid = async (opts: {
    name: string;
    amount: number;
    lockup: number;
    feeRate?: number;
  }) => {
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    await this.addNameState(wallet, opts.name);

    // Bids stay in the default account, where createReveal looks for them.
    const createdTx = await this._withFunding(
      {account: "default", rate: opts.feeRate},
      (options) =>
        wallet.createBid(
          opts.name,
          +toDollaryDoos(opts.amount),
          +toDollaryDoos(opts.lockup),
          options
        )
    );
    return createdTx.toJSON();
  };

  createTransfer = async (opts: {
    name: string;
    address: string;
    rate?: number;
  }) => {
    const {name, address, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    await this.addNameState(wallet, name);

    if (!rules.verifyName(name)) throw new Error("Invalid name.");

    const recipient = Address.fromString(address, this.network);

    const account = await this._getNameAccount(wallet, name);
    const createdTx = await this._withFunding(
      {account, rate},
      (options) => wallet.createTransfer(name, recipient, options)
    );
    return createdTx.toJSON();
  };

  createFinalize = async (opts: {name: string; rate?: number}) => {
    const {name, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    await this.addNameState(wallet, name);

    if (!rules.verifyName(name)) throw new Error("Invalid name.");

    // Reimplements hsd wallet.createFinalize. hsd's makeFinalize commits a
    // renewal block via this.wdb.getRenewalBlock(), which reads a stored block
    // entry the headless (RPC) walletdb does not have and asserts on. Build the
    // covenant here and fetch the renewal block over RPC, like createRegister.
    const rawName = Buffer.from(name, "ascii");
    const nameHash = rules.hashName(rawName);
    const ns = await wallet.getNameState(nameHash);
    const height = this.wdb.height + 1;
    const network = this.network;

    if (!ns) throw new Error("Auction not found.");

    const {hash, index} = ns.owner;
    const coin = await wallet.getCoin(hash, index);

    if (!coin) throw new Error(`Wallet does not own: "${name}".`);

    if (ns.isExpired(height, network)) throw new Error("Name has expired!");

    if (coin.height < ns.height)
      throw new Error(`Wallet does not own: "${name}".`);

    const state = ns.state(height, network);

    if (state !== states.CLOSED) throw new Error("Auction is not yet closed.");

    if (!coin.covenant.isTransfer())
      throw new Error("Name is not being transferred.");

    if (height < coin.height + network.names.transferLockup)
      throw new Error("Transfer is still locked up.");

    const version = coin.covenant.getU8(2);
    const addr = coin.covenant.get(3);
    const address = Address.fromHash(addr, version);

    let flags = 0;
    if (ns.weak) flags |= 1;

    const output = new Output();
    output.address = address;
    output.value = coin.value;
    output.covenant.type = types.FINALIZE;
    output.covenant.pushHash(nameHash);
    output.covenant.pushU32(ns.height);
    output.covenant.push(rawName);
    output.covenant.pushU8(flags);
    output.covenant.pushU32(ns.claimed);
    output.covenant.pushU32(ns.renewals);

    let renewalHeight = height - network.names.renewalMaturity * 2;
    if (renewalHeight < 0) renewalHeight = 0;

    const renewalBlock = await this.exec(
      "node",
      "getBlockByHeight",
      renewalHeight
    );

    output.covenant.pushHash(Buffer.from(renewalBlock.hash, "hex"));

    const mtx = new MTX();
    mtx.addOutpoint(ns.owner);
    mtx.outputs.push(output);

    const account = await this._getNameAccount(wallet, name);
    const funded = await this._fill(wallet, mtx, {account, rate});
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createRenew = async (opts: {name: string; rate?: number}) => {
    const {name, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    await this.addNameState(wallet, name);

    if (!rules.verifyName(name)) throw new Error("Invalid name.");

    // Reimplements hsd wallet.makeRenewal. hsd commits the renewal block via
    // this.wdb.getRenewalBlock(), which reads a stored block entry the headless
    // (RPC) walletdb does not have and asserts on. Build the covenant here and
    // fetch the renewal block over RPC, like createRegister/createFinalize.
    const rawName = Buffer.from(name, "ascii");
    const nameHash = rules.hashName(rawName);
    const ns = await wallet.getNameState(nameHash);
    const height = this.wdb.height + 1;
    const network = this.network;

    if (!ns) throw new Error("Auction not found.");

    const {hash, index} = ns.owner;
    const coin = await wallet.getCoin(hash, index);

    if (!coin) throw new Error(`Wallet does not own: "${name}".`);

    if (ns.isExpired(height, network)) throw new Error("Name has expired!");

    // Is local?
    if (coin.height < ns.height)
      throw new Error(`Wallet does not own: "${name}".`);

    const state = ns.state(height, network);

    if (state !== states.CLOSED) throw new Error("Auction is not yet closed.");

    if (
      !coin.covenant.isRegister() &&
      !coin.covenant.isUpdate() &&
      !coin.covenant.isRenew() &&
      !coin.covenant.isFinalize()
    ) {
      throw new Error("Name must be registered.");
    }

    if (height < ns.renewal + network.names.treeInterval)
      throw new Error("Must wait to renew.");

    const output = new Output();
    output.address = coin.address;
    output.value = coin.value;
    output.covenant.type = types.RENEW;
    output.covenant.pushHash(nameHash);
    output.covenant.pushU32(ns.height);

    let renewalHeight = height - network.names.renewalMaturity * 2;
    if (renewalHeight < 0) renewalHeight = 0;

    const renewalBlock = await this.exec(
      "node",
      "getBlockByHeight",
      renewalHeight
    );

    output.covenant.pushHash(Buffer.from(renewalBlock.hash, "hex"));

    const mtx = new MTX();
    mtx.addOutpoint(ns.owner);
    mtx.outputs.push(output);

    const account = await this._getNameAccount(wallet, name);
    const funded = await this._fill(wallet, mtx, {account, rate});
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createCancel = async (opts: {name: string; rate?: number}) => {
    const {name, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    await this.addNameState(wallet, name);

    if (!rules.verifyName(name)) throw new Error("Invalid name.");

    const account = await this._getNameAccount(wallet, name);
    const createdTx = await this._withFunding(
      {account, rate},
      (options) => wallet.createCancel(name, options)
    );
    return createdTx.toJSON();
  };

  createTx = async (txOptions: any) => {
    const walletId = this.selectedID;
    const {rate} = txOptions;
    // Read before any await: the selection can change while this runs.
    const account = txOptions.account ?? this.selectedAccountIndex;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;
    const mtx = MTX.fromJSON(txOptions);
    const funded = await this._fill(wallet, mtx, {account, rate});
    const createdTx = await wallet.finalize(funded);
    return createdTx.toJSON();
  };

  createRosenBridgeData = async (opts: {
    receiver: string;
    amount: number;
    data: string;
    rate?: number;
  }) => {
    const {receiver, amount, data, rate} = opts;
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;

    const MIN_UTXO_VALUE = 1000; // Minimum dollarydoos for data outputs

    // Validate inputs
    if (!receiver) throw new Error("Receiver address required");
    if (!amount || amount <= 0) throw new Error("Invalid amount");
    // Outputs are sorted by value and the bridge only reads data outputs that
    // come before the lock.
    if (amount < MIN_UTXO_VALUE + 4) throw new Error("Amount too small");
    if (!data) throw new Error("Data hex required");

    // Validate data is valid hex
    if (!/^[0-9a-fA-F]*$/.test(data)) {
      throw new Error("Data must be valid hex string");
    }

    // Split data into 20-byte chunks (40 hex chars each)
    const dataChunks: string[] = [];
    for (let i = 0; i < data.length; i += 40) {
      const chunk = data.slice(i, i + 40).padEnd(40, '0');
      dataChunks.push(chunk);
    }

    // Rosen's Handshake extractor only reads the first 4 data chunks (the
    // outputs valued 1000..1003), i.e. at most 80 bytes of metadata. Emitting
    // more would silently drop the tail of the payload and produce a lock the
    // bridge cannot decode, so fail before building the tx.
    if (dataChunks.length > 4) {
      throw new Error(
        `Rosen bridge data too large: ${dataChunks.length} chunks (max 4 / 80 bytes)`,
      );
    }

    const mtx = new MTX();

    // Output 0: HNS to receiver (Rosen lock address)
    mtx.addOutput({
      address: Address.fromString(receiver, this.network.type),
      value: amount,
    });

    // Outputs 1+: Data chunks encoded as P2WPKH addresses
    for (let i = 0; i < dataChunks.length; i++) {
      const chunk = dataChunks[i];
      const dataHash = Buffer.from(chunk, 'hex');

      // Create P2WPKH address from data (version 0)
      const dataAddress = Address.fromHash(dataHash, 0);

      // Value ordered by index for extraction
      const outputValue = MIN_UTXO_VALUE + i;

      console.log(`[Rosen Bridge] Data output ${i}: ${outputValue} dollarydoos to ${dataAddress.toString(this.network.type)}`);

      mtx.addOutput({
        address: dataAddress,
        value: outputValue,
      });
    }

    // Fund the transaction (wallet adds inputs for fees). Only from the default
    // account: that is the balance dApps are shown.
    let funded;
    try {
      funded = await this._fill(wallet, mtx, {account: "default", rate});
    } catch (e) {
      console.error('[Rosen Bridge] Fill error:', e);
      throw new Error(`Failed to fund transaction: ${e.message}`);
    }

    // The bridge finds data outputs by value, so change must not have the value
    // of one. Leave up to 4 dollarydoos of it to the fee, or take 4 from the fee
    // if that would pass hsd's cap.
    const change = funded.outputs[funded.changeIndex];
    if (
      change &&
      change.value >= MIN_UTXO_VALUE &&
      change.value < MIN_UTXO_VALUE + 4
    ) {
      const atCap = funded.getFee() + 4 > MTX.Selector.MAX_FEE;
      change.value = MIN_UTXO_VALUE + (atCap ? 4 : -1);
    }

    try {
      const createdTx = await wallet.finalize(funded);
      return createdTx.toJSON();
    } catch (e) {
      console.error('[Rosen Bridge] Finalize error:', e);
      throw new Error(`Failed to finalize transaction: ${e.message}`);
    }
  };

  createSend = async (txOptions: any) => {
    const walletId = this.selectedID;
    const {rate} = txOptions;
    // Read before any await: the selection can change while this runs.
    const account = txOptions.account ?? this.selectedAccountIndex;
    const wallet = await this.wdb.get(walletId);
    const latestBlockNow = await this.exec("node", "getLatestBlock");
    this.wdb.height = latestBlockNow.height;
    const createdTx = await this._withFunding(
      {account, rate},
      (options) => wallet.createTX({...txOptions, ...options})
    );
    // Kept on the queue entry, so editing it spends from the same account.
    return {...createdTx.toJSON(), account};
  };

  // An edit replaces a queued TX with one that has a new hash. Whoever queued
  // the original (the dApp popup's close handler, say) still holds the old
  // JSON, so the replacement carries the original's hash as `queueId` and
  // removeTxFromQueue matches on either.
  updateTxFromQueue = async (opts: {oldJSON: any; txJSON: any}) => {
    const walletId = this.selectedID;
    let txQueue = (await get(this.store, `tx_queue_${walletId}`)) || [];
    txQueue = txQueue.map((tx: any) => {
      if (tx.hash === opts.oldJSON.hash) {
        // Editing a dApp request (fee, say) changes its hash; keep the tags
        // that tie it to the waiting dApp, and never take them from the edit.
        // queueId keeps the original hash so closing the popup removes the
        // edited entry too.
        const {origin, requestId, queueId, ...edited} = opts.txJSON;
        const kept = {...edited, queueId: tx.queueId || tx.hash};
        return tx.requestId
          ? {...kept, origin: tx.origin, requestId: tx.requestId}
          : kept;
      } else {
        return tx;
      }
    });
    await put(this.store, `tx_queue_${walletId}`, txQueue);
    await this.updateTxQueue();
  };

  addTxToQueue = async (txJSON: any, walletId?: string | null) => {
    const id = walletId || this.selectedID;
    const txQueue = (await get(this.store, `tx_queue_${id}`)) || [];
    if (!txQueue.filter((tx: any) => tx.hash === txJSON.hash)[0]) {
      txQueue.push(txJSON);
    }
    await put(this.store, `tx_queue_${id}`, txQueue);
    await this.updateTxQueue();
  };

  removeTxFromQueue = async (txJSON: any, walletId = this.selectedID) => {
    let txQueue = (await get(this.store, `tx_queue_${walletId}`)) || [];
    // Remove by exact hash when that entry is queued. Only when it is not
    // (the original of an edited tx) fall back to the entry that replaced it.
    const exact = txQueue.some((tx: any) => tx.hash === txJSON.hash);
    const id = txJSON.queueId || txJSON.hash;
    txQueue = txQueue.filter((tx: any) =>
      exact ? tx.hash !== txJSON.hash : (tx.queueId || tx.hash) !== id
    );
    await put(this.store, `tx_queue_${walletId}`, txQueue);
    await this.updateTxQueue();
  };

  // Drops the queue entry of a dApp request that was rejected, closed or timed
  // out. Matched by request id because editing the tx changes its hash.
  removeQueuedRequest = async (requestId: string, walletId?: string | null) => {
    if (!requestId) return;
    const id = walletId || this.selectedID;
    let txQueue = (await get(this.store, `tx_queue_${id}`)) || [];
    txQueue = txQueue.filter((tx: any) => tx.requestId !== requestId);
    await put(this.store, `tx_queue_${id}`, txQueue);
    await this.updateTxQueue();
  };

  // The stored queue entry is the only thing submit/reject act on, so what
  // gets signed is what the confirmation screen showed.
  _getQueuedTx = async (hash: string, walletId: string) => {
    if (typeof hash !== "string" || !hash) {
      throw new Error("Missing transaction hash.");
    }

    const txQueue = (await get(this.store, `tx_queue_${walletId}`)) || [];
    const txJSON = txQueue.find((tx: any) => tx.hash === hash);

    if (!txJSON) {
      throw new Error("Transaction is no longer pending.");
    }

    return txJSON;
  };

  getTxQueue = async (id?: string) => {
    const walletId = id || this.selectedID;
    const txQueue = (await get(this.store, `tx_queue_${walletId}`)) || [];
    await this._addOutputPathToTxQueue(txQueue, walletId);
    return txQueue;
  };

  rejectTx = async (opts: {hash: string}) => {
    const walletId = this.selectedID;
    const txJSON = await this._getQueuedTx(opts?.hash, walletId);
    await this.removeTxFromQueue(txJSON, walletId);
    this.emit("txRejected", {requestId: txJSON.requestId});
    const action = getTXAction(txJSON);
    this.exec("analytics", "track", {
      name: "Reject",
      data: {
        action,
      },
    });
  };

  submitTx = async (opts: {hash: string}) => {
    // The password is read with the wallet it belongs to.
    const {selectedID: walletId, passphrase} = this;
    const wallet = await this.wdb.get(walletId);
    const txJSON: (Transaction | SignMessageRequest) & {requestId?: string} =
      await this._getQueuedTx(opts?.hash, walletId);
    const meta = {requestId: txJSON.requestId};
    const action = getTXAction(txJSON);

    this.exec("analytics", "track", {
      name: "Submit",
      data: {
        action,
      },
    });

    let returnValue;

    if (wallet.watchOnly) {
      if (txJSON.method === SIGN_MESSAGE_WITH_NAME_METHOD) {
        await pushMessage(
          ledgerConnectErr(
            "cannot sign message with name with watch-only wallet"
          )
        );
        return;
      }

      if (txJSON.method === SIGN_MESSAGE_METHOD) {
        await pushMessage(
          ledgerConnectErr("cannot sign message with watch-only wallet")
        );
        return;
      }

      await pushMessage(ledgerConnectShow());
    } else {
      // Reached only from the popup's Confirm button (submit_tx is refused to
      // web pages), so the cached passphrase is used after the user confirmed
      // this exact queue entry.
      if (this.locked || !passphrase) {
        throw new Error("Wallet is locked.");
      }

      try {
        if (txJSON.method === SIGN_MESSAGE_WITH_NAME_METHOD) {
          returnValue = await this.signMessageWithName(
            txJSON.data.name!,
            txJSON.data.message,
            passphrase,
            walletId
          );
        }

        if (txJSON.method === SIGN_MESSAGE_METHOD) {
          returnValue = await this.signMessage(
            txJSON.data.address!,
            txJSON.data.message,
            passphrase,
            walletId
          );
        }

        if (!txJSON.method) {
          const latestBlockNow = await this.exec("node", "getLatestBlock");
          this.wdb.height = latestBlockNow.height;

          const mtx = MTX.fromJSON(txJSON);

          try {
            let tx;
            try {
              tx = await wallet.sendMTX(mtx, passphrase);
            } finally {
              // sendMTX leaves the master key decrypted on hsd's 60 second
              // timer, during which hsd accepts any passphrase for it. Lock
              // before broadcasting; a lock failure is not a send failure.
              await wallet.lock().catch((e: any) =>
                console.error("Failed to lock wallet after signing:", e)
              );
            }
            await this.exec("node", "sendRawTransaction", tx.toHex());
            returnValue = tx.getJSON(this.network);
          } catch (e) {
            console.error('[Submit TX] Error:', e);
            throw e;
          }
        }
      } catch (e: any) {
        this.emit("txSubmitFailed", {...meta, message: e?.message});
        throw e;
      }

      // Signed and sent; a failure to tidy the queue must not hide that.
      await this.removeTxFromQueue(txJSON, walletId).catch((e: any) =>
        console.error("Failed to remove submitted tx from queue:", e)
      );
      this.emit("txAccepted", returnValue, meta);
      return returnValue;
    }
  };

  async _addOutputPathToTxQueue(
    queue: Transaction[] | SignMessageRequest[],
    walletId: string
  ): Promise<Transaction[] | SignMessageRequest[]> {
    for (let i = 0; i < queue.length; i++) {
      const tx = queue[i];

      if (tx.method) {
        continue;
      }

      if (!tx.method) {
        for (
          let outputIndex = 0;
          outputIndex < tx.outputs.length;
          outputIndex++
        ) {
          const output = tx.outputs[outputIndex];
          output.owned = await this.hasAddress(output.address, walletId);
        }
      }
    }

    return queue;
  }

  updateTxQueue = async () => {
    const walletId = this.selectedID;
    const txQueue = walletId ? await this.getTxQueue(walletId) : [];
    await pushMessage(setTXQueue(txQueue, walletId));
  };

  // hsd derives a name's state purely from the covenant txs the wallet has
  // seen, and connectNames asserts when the next covenant does not follow from
  // the state it already holds: an incoming FINALIZE on a name we already track
  // asserts ns.transfer !== 0, a TRANSFER asserts ns.transfer === 0, a REVOKE
  // asserts ns.revoked === 0. An assert there rejects the whole _addTX, so one
  // disagreement costs the entire transaction, not just its namestate.
  //
  // The wallet can disagree for reasons that are not its fault. Catch-up is an
  // address scan, and /tx/address only indexes a tx under the addresses in its
  // inputs and outputs — an incoming TRANSFER names us inside the covenant and
  // pays the sender's own address, so it is invisible to the scan even though
  // hsd needs it to set ns.transfer before the matching FINALIZE will connect.
  // addNameState also overwrites the local record with the node's view before
  // every name action, which can drop a transfer the wallet had recorded.
  //
  // Dropping the local record lets hsd rebuild it from the covenant itself
  // (the ns.isNull() branch of each case reconstructs name, start, flags,
  // claimed and renewals from the covenant items). The undo record goes with
  // it, because it doubles as "already processed this tx" in txdb.insert.
  // Deliberately limited to FINALIZE outputs paying an address we hold.
  // FINALIZE is one of the few covenants connectNames can rebuild from
  // nothing: its null-state branch reads the name, start height, flags,
  // claimed count and renewals straight out of the covenant items, then takes
  // ownership of the output. REVEAL, REGISTER, UPDATE, RENEW, TRANSFER and
  // REVOKE all `break` on a null namestate (txdb.js 1994-2158), so clearing
  // the record for one of those would not repair anything — it would delete a
  // name the wallet owns and leave hsd no way to put it back.
  _resetLocalNameState = async (
    wallet: any,
    tx: any
  ): Promise<{nameHash: Buffer; raw: Buffer}[]> => {
    const cleared: {nameHash: Buffer; raw: Buffer}[] = [];
    const b = wallet.txdb.bucket.batch();

    for (const output of tx.outputs) {
      const {covenant} = output;

      if (covenant.type !== types.FINALIZE) continue;

      // No path means the name is leaving us; there is nothing to rebuild.
      if (!(await wallet.txdb.getPath(output))) continue;

      const nameHash = covenant.getHash(0);
      const raw = await wallet.txdb.bucket.get(layout.A.encode(nameHash));

      if (!raw) continue;

      // The exact precondition of the assert this repairs. An ERR_ASSERTION
      // can come from anywhere inside the insert — ChainEntry's own asserts,
      // txdb's assert(path), a TRANSFER or REVOKE output sharing the tx — so
      // the error code alone is not evidence that THIS record is the problem.
      // Only a tracked name whose local state says "no transfer in progress"
      // can trip assert(ns.transfer !== 0) on an incoming FINALIZE.
      if (NameState.decode(raw).transfer !== 0) continue;

      b.del(layout.A.encode(nameHash));
      cleared.push({nameHash, raw});
    }

    if (!cleared.length) return cleared;

    // The undo record doubles as "already connected this tx" in txdb.insert,
    // so it has to go with the namestate or connectNames is skipped entirely.
    b.del(layout.U.encode(tx.hash()));
    await b.write();

    return cleared;
  };

  // If the retry fails anyway, the diagnosis was wrong and the records go
  // back. Losing a name's local state is worse than failing to insert one
  // transaction, which a later sync can still retry.
  _restoreLocalNameState = async (
    wallet: any,
    saved: {nameHash: Buffer; raw: Buffer}[]
  ) => {
    const b = wallet.txdb.bucket.batch();

    for (const {nameHash, raw} of saved) {
      b.put(layout.A.encode(nameHash), raw);
    }

    await b.write();
  };

  _startScan = (): Scan => {
    const scan: Scan = {
      walletId: this.selectedID,
      stopped: false,
      tip: {hash: "", height: 0},
      blocks: new Map(),
      depths: new Map(),
    };
    this._scan = scan;
    this.rescanning = true;
    return scan;
  };

  // Ends the running scan, or only one of the given wallet, and lets the next
  // one start. Reset Wallet and removing a wallet do this with the txLock held,
  // so the old scan cannot write anything afterwards, see _lockScan.
  _endScan = (walletId?: string) => {
    if (!this._scan || (walletId && this._scan.walletId !== walletId)) return;
    this._scan.stopped = true;
    this._scan = null;
    this.rescanning = false;
  };

  _checkScan = (scan?: Scan) => {
    if (scan?.stopped) throw new Error("rescan stopped.");
  };

  // Everything a scan writes is written with this lock held.
  _lockScan = async (scan: Scan) => {
    const unlock = await this.wdb.txLock.lock();
    if (!scan.stopped) return unlock;
    unlock();
    throw new Error("rescan stopped.");
  };

  _getEntry = async (scan: Scan, {height, block}: any) => {
    const entryOption =
      scan.blocks.get(height) ||
      (await this.exec("node", "getBlockEntry", height, block));

    if (block && entryOption.hash !== block) {
      throw new Error(`Block ${block} is not on the chain.`);
    }

    // TODO figure out why chainwork param fails assertion
    delete entryOption.chainwork;

    return new ChainEntry({
      ...entryOption,
      version: Number(entryOption.version),
      hash: Buffer.from(entryOption.hash, "hex"),
      prevBlock: Buffer.from(entryOption.prevBlock, "hex"),
      merkleRoot: Buffer.from(entryOption.merkleRoot, "hex"),
      witnessRoot: Buffer.from(entryOption.witnessRoot, "hex"),
      treeRoot: Buffer.from(entryOption.treeRoot, "hex"),
      reservedRoot: Buffer.from(entryOption.reservedRoot, "hex"),
      extraNonce: Buffer.from(entryOption.extraNonce, "hex"),
      mask: Buffer.from(entryOption.mask, "hex"),
      height: Number(entryOption.height),
      chainwork:
        entryOption.chainwork && BN.from(entryOption.chainwork, 16, "be"),
    });
  };

  // Adds TXs to a wallet, each in a write of its own. A rebuild passes a copy
  // of the wallet and all the block entries, and holds the locks already.
  insertTransactions = async (
    scan: Scan,
    wallet: any,
    transactions: any[],
    entries?: Map<string, any>
  ): Promise<string[]> => {
    const found = transactions;
    transactions = sortByChain(found.filter(({height}) => height > 0));

    await this.pushShakeMessage(`Found ${transactions.length} transaction.`);

    // Bound retries PER transaction. The previous single counter reset on any
    // success, so backing up 2 and re-inserting the earlier txs reset it too,
    // letting a tx that can never be inserted (e.g. a covenant whose parent
    // coin is unconfirmed in this wallet) wedge the whole sync in an endless
    // back-up-and-retry loop.
    const attempts: {[index: number]: number} = {};
    const repaired: {[index: number]: boolean} = {};
    const reverts: {[index: number]: {nameHash: Buffer; raw: Buffer}[]} = {};
    const skipped = new Set<string>();
    const MAX_TX_ATTEMPTS = 25;
    let rebuild = false;
    for (let i = 0; i < transactions.length; i++) {
      this._checkScan(scan);
      const unlock = entries ? null : await this._lockScan(scan);
      try {
        const tx = mapOneTx(transactions[i]);
        const wtx = await wallet.getTX(
          Buffer.from(transactions[i].hash, "hex")
        );

        await this.pushShakeMessage(
          `Inserting TX # ${i} of ${transactions.length}....`
        );

        if (wtx && wtx.height > 0) {
          continue;
        }

        const entry =
          entries?.get(transactions[i].hash) ||
          (await this._getEntry(scan, transactions[i]));

        // If the wallet already holds this tx unconfirmed (it broadcast it),
        // drop it so the confirmed re-add takes hsd's insert path instead of
        // confirm(), which asserts on an input spent while unconfirmed (our own
        // finalize/transfer). txdb.remove is browser-safe. It also removes
        // every pending tx that spends this one, so then rebuild instead.
        if (wtx) {
          for (let k = 0; k < tx.outputs.length && !rebuild; k++) {
            rebuild = await wallet.txdb.isSpent(wtx.hash, k);
          }
          if (rebuild) break;
          await wallet.remove(wtx.hash);
        }

        // Only to this wallet. The others get it, in order, from their own scan.
        await (entries ? wallet._add(tx, entry) : wallet.add(tx, entry));

        // A later index can back up over this one; if it lands the second
        // time it is no longer a casualty, and a successful insert means the
        // reset was right, so there is nothing to roll back.
        skipped.delete(transactions[i].hash);
        delete reverts[i];
      } catch (e) {
        // A namestate disagreement is deterministic: backing up and retrying
        // replays it unchanged until the attempt cap drops the transaction for
        // good. Clear the stale local namestate once and retry the same index
        // so hsd can rebuild it from this tx's own covenant.
        // Only an hsd assertion means "your namestate disagrees with this
        // covenant". A network blip on getBlockEntry, a failed DB read or a
        // dropped push are all transient and must take the ordinary backoff,
        // or the repair would delete name records over a flaky connection.
        if (!repaired[i] && (e as any)?.code === "ERR_ASSERTION") {
          repaired[i] = true;

          try {
            const cleared = await this._resetLocalNameState(
              wallet,
              mapOneTx(transactions[i])
            );

            if (cleared.length) {
              reverts[i] = cleared;
              console.warn(
                `Reset local namestate for ` +
                  `${cleared
                    .map((c) => c.nameHash.toString("hex"))
                    .join(", ")} after TX ${transactions[i]?.hash} failed ` +
                  `to insert; retrying.`,
                e
              );
              i -= 1;
              continue;
            }
          } catch (repairErr) {
            console.error("Namestate repair failed:", repairErr);
          }
        } else if (reverts[i]) {
          // The retry after a reset failed too, so the reset did not explain
          // this failure. Put the records back before falling through to the
          // ordinary backoff.
          const toRestore = reverts[i];
          delete reverts[i];

          try {
            await this._restoreLocalNameState(wallet, toRestore);
            console.warn(
              `Restored local namestate for ` +
                `${toRestore
                  .map((c) => c.nameHash.toString("hex"))
                  .join(", ")}: resetting it did not fix TX ` +
                `${transactions[i]?.hash}.`
            );
          } catch (restoreErr) {
            console.error("Namestate restore failed:", restoreErr);
          }
        }

        attempts[i] = (attempts[i] || 0) + 1;

        await new Promise((r) => setTimeout(r, 10));

        if (attempts[i] > MAX_TX_ATTEMPTS) {
          // Give up on this one so the rest of the sync can finish rather than
          // spinning forever. Missing it is recoverable on a later rescan.
          console.error(
            `Skipping TX ${i} (${transactions[i]?.hash}) after ` +
              `${attempts[i]} attempts:`,
            e
          );
          skipped.add(transactions[i]?.hash);
          continue;
        }

        // -1, not 0: the loop's own i++ runs after this, so clamping at 0 made
        // a failure at index 0 step forward to 1 instead of retrying. That tx
        // got a single attempt, never reached the cap, and was never recorded
        // as skipped.
        i = Math.max(i - 2, -1);
      } finally {
        if (unlock) unlock();
      }
    }

    if (rebuild) return this._rebuildIndex(scan, wallet, found);

    // A skipped transaction leaves the wallet quietly wrong — a missing name,
    // a missing balance. Hand it back rather than pushing a message here:
    // fullRescan clears the shake message immediately afterwards, and
    // checkForRescan then writes "I am synchonized" over anything left.
    if (skipped.size) {
      console.error(
        `Sync skipped ${skipped.size} transaction(s): ` +
          `${[...skipped].join(", ")}`
      );
    }

    return [...skipped];
  };

  hasAddress = async (address: string, walletId: string): Promise<boolean> => {
    if (!address) {
      return false;
    }

    const wallet = await this.wdb.get(walletId);

    try {
      const key = await wallet.getKey(Address.from(address));
      return !!key;
    } catch (e) {
      return false;
    }
  };

  createSignMessageRequest = async (
    message: string,
    address?: string,
    name?: string
  ): Promise<SignMessageRequest> => {
    const walletId = this.selectedID;

    if (typeof address === "string") {
      return {
        hash: crypto
          .createHash("sha256")
          .update(Buffer.from(address + message + Date.now()).toString("hex"))
          .digest("hex"),
        method: SIGN_MESSAGE_METHOD,
        walletId: walletId,
        data: {
          address,
          message,
        },
        bid: undefined,
        height: 0,
      };
    }

    if (typeof name === "string") {
      return {
        hash: crypto
          .createHash("sha256")
          .update(Buffer.from(name + message + Date.now()).toString("hex"))
          .digest("hex"),
        method: SIGN_MESSAGE_WITH_NAME_METHOD,
        walletId: walletId,
        data: {
          name,
          message,
        },
        bid: undefined,
        height: 0,
      };
    }

    throw new Error("name or address must be present");
  };

  // Callers pass the passphrase explicitly: submitTx after the user confirmed a
  // queued request, or signMessageWithNameDirect for the in-wallet form.
  signMessage = async (
    address: string,
    msg: string,
    passphrase: string,
    walletId = this.selectedID
  ): Promise<string> => {
    if (!address || !msg) {
      throw new Error(
        "Requires parameters address of type string and msg of type string."
      );
    }

    const wallet = await this.wdb.get(walletId);

    if (!passphrase) {
      throw new Error("Wallet is locked. Enter your password to sign.");
    }

    try {
      await wallet.unlock(passphrase, 60000);
      const key = await wallet.getKey(Address.from(address));

      if (!key) {
        throw new Error("Address not found.");
      }

      if (!wallet.master.key) {
        throw new Error("Wallet is locked");
      }

      const _msg = Buffer.from(MAGIC_STRING + msg, "utf8");
      const hash = blake2b.digest(_msg);

      const sig = key.sign(hash);

      return sig.toString("base64");
    } finally {
      await wallet.lock();
    }
  };

  signMessageWithName = async (
    name: string,
    msg: string,
    passphrase: string,
    walletId = this.selectedID
  ): Promise<string> => {
    if (!name || !msg) {
      throw new Error(
        "Requires parameters name of type string and msg of type string."
      );
    } else if (!rules.verifyName(name)) {
      throw new Error("Requires valid name per Handshake protocol rules.");
    }

    const wallet = await this.wdb.get(walletId);

    if (!passphrase) {
      throw new Error("Wallet is locked. Enter your password to sign.");
    }

    try {
      await wallet.unlock(passphrase, 60000);

      const ns = await wallet.getNameStateByName(name);

      if (!ns || !ns.owner) {
        throw new Error("Cannot find the name owner.");
      }

      const coin = await wallet.getCoin(ns.owner.hash, ns.owner.index);

      if (!coin) {
        throw new Error("Cannot find the address of the name owner.");
      }

      const address = coin.address.toString(this.network);

      return this.signMessage(address, msg, passphrase, walletId);
    } finally {
      await wallet.lock();
    }
  };

  // The Settings sign form. The user is inside the wallet and asked for this
  // signature, so the session passphrase may stand in for a typed password
  // while the wallet is unlocked. A typed password goes through the backoff.
  signMessageWithNameDirect = async (
    name: string,
    msg: string,
    password?: string
  ): Promise<string> => {
    const walletId = this.selectedID;

    if (password) {
      // Check the password on its own so name lookup errors do not count as
      // failed guesses.
      const wallet = await this.wdb.get(walletId);
      await this._withPasswordBackoff(async () => {
        try {
          await wallet.unlock(password, ONE_MINUTE);
        } finally {
          await wallet.lock();
        }
      });
      return this.signMessageWithName(name, msg, password, walletId);
    }

    if (this.locked || !this.passphrase) {
      throw new Error("Wallet is locked. Enter your password to sign.");
    }

    return this.signMessageWithName(name, msg, this.passphrase, walletId);
  };

  async genAddresses(
    startDepth: number,
    endDepth: number,
    changeOrReceive: "change" | "receive",
    walletId = this.selectedID,
    accountIndex = 0,
    scan?: Scan
  ): Promise<string[]> {
    const wallet = await this.wdb.get(walletId);
    const account = await wallet.getAccount(accountIndex);
    const addresses: string[] = [];
    const paths: any[] = [];

    for (let i = startDepth; i < endDepth; i++) {
      this._checkScan(scan);
      const key =
        changeOrReceive === "change"
          ? account.deriveChange(i)
          : account.deriveReceive(i);
      const path = key.toPath();
      if (!(await this.wdb.hasPath(account.wid, path.hash))) paths.push(path);
      addresses.push(key.getAddress().toString(this.network));
    }

    if (!paths.length) return addresses;

    const unlock = scan
      ? await this._lockScan(scan)
      : await this.wdb.txLock.lock();

    try {
      // It may have been removed by now, and must not get addresses again.
      if (!(await this.wdb.getID(account.wid))) {
        throw new Error(`Cannot find wallet - ${walletId}`);
      }

      const b = this.wdb.db.batch();
      for (const path of paths) {
        await this.wdb.savePath(b, account.wid, path);
      }
      await b.write();
    } finally {
      unlock();
    }

    return addresses;
  }

  // Every TX of one branch of an account, up to the first window of addresses
  // that was never used.
  _getBranchTXs = async (
    scan: Scan,
    wallet: any,
    accountIndex: number,
    branch: "change" | "receive",
    startBlock: number,
    endBlock: number
  ): Promise<any[]> => {
    let transactions: any[] = [];
    const account = await wallet.getAccount(accountIndex);
    this._checkScan(scan);
    const used = account[`${branch}Depth`];

    for (let depth = 0; ; depth += LOOKAHEAD) {
      await this.pushShakeMessage(
        `Scanning ${branch} depth ${depth}-${depth + LOOKAHEAD}...`
      );
      const addresses = await this.genAddresses(
        depth,
        depth + LOOKAHEAD,
        branch,
        scan.walletId,
        accountIndex,
        scan
      );

      const newTXs = await this.exec(
        "node",
        "getTXByAddresses",
        addresses,
        startBlock,
        endBlock
      );

      if (!newTXs.length && depth + LOOKAHEAD >= used) {
        scan.depths.set(`${accountIndex}/${branch}`, depth + LOOKAHEAD);
        return transactions;
      }

      transactions = transactions.concat(newTXs);
    }
  };

  // Adding TXs can move an account past the addresses that were scanned. It can
  // also make hsd save an address that a TX it already has pays. hsd does not
  // add that part later: the output then has no coin, spent or not. The other
  // way around, a coin is left unspent if its spender was added before it.
  _isComplete = async (scan: Scan, wallet: any): Promise<boolean> => {
    for (const [id, depth] of scan.depths) {
      const [accountIndex, branch] = id.split("/");
      const account = await wallet.getAccount(Number(accountIndex));
      this._checkScan(scan);
      if (account[`${branch}Depth`] > depth) return false;
    }

    const toId = (hash: Buffer, index: number) =>
      `${hash.toString("hex")}/${index}`;
    const getIds = async (type: string): Promise<Set<string>> => {
      const ids = await wallet.txdb.bucket.keys({
        gte: layout[type].min(),
        lte: layout[type].max(),
        parse: (key: Buffer) => {
          const [hash, index] = layout[type].decode(key);
          return toId(hash, index);
        },
      });
      return new Set(ids);
    };

    const hashes = await this.wdb.getWalletHashes(wallet.wid);
    const ours = new Set(hashes.map((hash: Buffer) => hash.toString("hex")));
    const history = await wallet.getHistory();
    const coins = await getIds("c");
    const spent = await getIds("d");

    for (const {hash, tx} of history) {
      for (let i = 0; i < tx.inputs.length; i++) {
        const {prevout} = tx.inputs[i];
        const id = toId(prevout.hash, prevout.index);
        if (spent.has(toId(hash, i))) coins.add(id);
        else if (coins.has(id)) return false;
      }
    }

    return history.every(({hash, tx}: any) =>
      tx.outputs.every((output: any, i: number) => {
        const address = output.getHash();
        if (!address || !ours.has(address.toString("hex"))) return true;
        return coins.has(toId(hash, i));
      })
    );
  };

  // The blocks that a reorg can still replace, from the tip down to the oldest
  // one that has a TX of ours. Each names the one below it, so they are all on
  // one chain, also if the node changes to another one during the scan. The TXs
  // found have to be on it too, or the scan stops and the next one tries again.
  _loadBlocks = async (scan: Scan, wallet: any, transactions: any[]) => {
    const {tip, blocks} = scan;
    let lowest = Infinity;
    let {hash} = tip;

    for (const {height} of [...transactions, ...(await wallet.getHistory())]) {
      if (height <= 0 || height > tip.height) continue;
      if (height >= tip.height - REORG_LIMIT) lowest = Math.min(lowest, height);
    }

    blocks.clear();

    for (let height = tip.height; height >= lowest; height--) {
      this._checkScan(scan);
      const entry = await this.exec("node", "getBlockEntry", height, hash);
      if (entry.hash !== hash) throw new Error("The chain has changed.");
      blocks.set(height, entry);
      hash = entry.prevBlock;
    }

    for (const {height, block} of transactions) {
      const entry = blocks.get(height);
      if (entry && block && entry.hash !== block) {
        throw new Error("The chain has changed.");
      }
    }
  };

  // Whether the block of a TX that the wallet has is still on the chain. One
  // that is above the tip may be, the node is behind then.
  _isOnChain = (scan: Scan, {height, block}: any): boolean => {
    const entry = scan.blocks.get(height);
    return !entry || entry.hash === block.toString("hex");
  };

  // Whether the TXs found cannot just be added to the ones the wallet has. hsd
  // needs them in order: it takes a coin for unspent if its spender came first,
  // and gets the result of an auction wrong. After a reorg some of the ones it
  // has are in another block, or in none.
  _needsRebuild = async (
    scan: Scan,
    wallet: any,
    transactions: any[]
  ): Promise<boolean> => {
    if (!(await this._isComplete(scan, wallet))) return true;

    const found = new Map(transactions.map((tx) => [tx.hash, tx]));
    let newest = 0;

    for (const wtx of await wallet.getHistory()) {
      const id = wtx.hash.toString("hex");
      const tx = found.get(id);

      if (wtx.height > 0) {
        newest = Math.max(newest, wtx.height);
        found.delete(id);

        if (tx?.height > 0) {
          if (tx.height !== wtx.height) return true;
          if (tx.block && tx.block !== wtx.block.toString("hex")) return true;
        } else if (!this._isOnChain(scan, wtx)) {
          return true;
        }
      } else if (!tx) {
        // One that came from a reorg, and that the node has dropped since.
        const credits = await wallet.txdb.getSpentCredits(wtx.tx);
        if (!credits.some((credit: any) => credit)) return true;
      }
    }

    return [...found.values()].some(
      ({height}) => height > 0 && height <= newest
    );
  };

  // Makes the TX index of a wallet again from all its TXs. This happens on a
  // copy in memory, which then replaces the stored index in a single write. A
  // stop, an error or a restart of the worker before that changes nothing.
  _rebuildIndex = async (
    scan: Scan,
    wallet: any,
    transactions: any[]
  ): Promise<string[]> => {
    const found = new Map(transactions.map((tx) => [tx.hash, tx]));
    const confirmed = transactions.filter(({height}) => height > 0);
    const entries = new Map<string, any>();
    const blocks = new Map<string, any>();
    const reverted = new Map<string, any>();

    for (const tx of confirmed) {
      this._checkScan(scan);
      const id = `${tx.height}/${tx.block}`;
      if (!blocks.has(id)) blocks.set(id, await this._getEntry(scan, tx));
      entries.set(tx.hash, blocks.get(id));
    }

    // Confirmed TXs that the node did not return stay in the wallet, unless
    // their block is gone. hsd does not keep their position in the block, only
    // the order they were added in.
    for (const wtx of await wallet.getHistory()) {
      const {hash, height, tx} = wtx;
      const id = hash.toString("hex");
      if (height <= 0 || entries.has(id)) continue;

      if (!this._isOnChain(scan, wtx)) {
        reverted.set(id, tx);
        continue;
      }

      const block = await wallet.txdb.getBlock(height);
      let index = -1;

      for (const other of block ? block.hashes : []) {
        const known = found.get(other.toString("hex"));
        index = known?.height > 0 ? known.index : index + 1e-6;
        if (other.equals(hash)) break;
      }

      confirmed.push({...tx.getJSON(this.network), height, index});
      entries.set(id, wtx.getBlock());
    }

    const unlock1 = await this._lockScan(scan);

    try {
      const unlock2 = await wallet.writeLock.lock();

      try {
        const history = await wallet.getHistory();
        const {copy, commit} = await this._copyWallet(wallet, [
          ...reverted.values(),
        ]);
        const skipped = await this.insertTransactions(
          scan,
          copy,
          confirmed,
          entries
        );

        // The pending ones, and the ones that a reorg has made pending. hsd
        // refuses those that lost their coins to a confirmed TX, but not the
        // ones that spend them. One that spends none of our coins only stays
        // while the node has it.
        const pending = history.filter(
          ({hash, height}: any) =>
            height <= 0 || reverted.has(hash.toString("hex"))
        );
        const lost = new Set<string>();
        const spent = new Set<string>();

        for (const {inputs} of confirmed) {
          for (const {prevout} of inputs) spent.add(prevout.hash.toString("hex"));
        }

        for (const tx of common.sortDeps(pending.map(({tx}: any) => tx))) {
          let keep = found.has(tx.txid());

          // Confirmed by now.
          if (await copy.txdb.hasTX(tx.hash())) continue;

          // It has to be confirmed as well then. The node contradicts itself.
          if (spent.has(tx.txid())) {
            throw new Error(`TX ${tx.txid()} is pending but already spent.`);
          }

          for (const {prevout} of tx.inputs) {
            const {hash, index} = prevout;
            if (await copy.txdb.hasCoin(hash, index)) keep = true;
            if (lost.has(hash.toString("hex"))) {
              keep = false;
              break;
            }
          }

          try {
            if (keep) await copy._add(tx);
          } catch (e: any) {
            // hsd cannot hold every TX as pending, for example a reveal whose
            // bid is not confirmed any more. If it confirms, a scan finds it.
            if (e?.code !== "ERR_ASSERTION") throw e;
            console.warn(`Dropped pending TX ${tx.txid()}:`, e);
          }

          if (!(await copy.txdb.hasTX(tx.hash()))) lost.add(tx.txid());
        }

        // Whatever the reason, never store an index that has less in it.
        for (const {hash, height} of history) {
          const id = hash.toString("hex");
          if (height <= 0 || reverted.has(id)) continue;
          const wtx = await copy.getTX(hash);
          if (wtx && wtx.height > 0) continue;
          throw new Error(`Rebuild failed for TX ${id}.`);
        }

        this._checkScan(scan);
        await commit();
        return skipped;
      } finally {
        unlock2();
      }
    } finally {
      unlock1();
    }
  };

  // A copy of a wallet whose TX index is empty and in memory, and a function
  // that stores that index in place of the old one. Needs the txLock and the
  // wallet's writeLock until then. Nothing that is done to the copy before that
  // reaches the wallet, also not the addresses that hsd adds. The reverted TXs
  // are the ones that are no longer in a block.
  _copyWallet = async (wallet: any, reverted: any[]) => {
    const prefix = layout.prefix.encode(wallet.wid);
    const stored = new Map<string, Buffer>();
    const names = new Set<string>();
    const wdb = Object.create(this.wdb);
    wdb.db = bdb.create({memory: true});
    wdb.emit = () => {};
    await wdb.db.open();

    for (const tx of reverted) {
      for (const {covenant} of tx.outputs) {
        if (covenant.isName()) names.add(covenant.getHash(0).toString("hex"));
      }
    }

    const b = wdb.db.batch();

    await this.wdb.db
      .iterator({...ALL_KEYS, values: true})
      .each((key: Buffer, value: Buffer) => {
        const isIndex = key[0] === prefix[0];
        if (isIndex && !key.slice(0, prefix.length).equals(prefix)) return;
        const type = isIndex ? key[prefix.length] : -1;
        // Some come from the node, for names that no TX of ours is about. Not
        // in the list, so commit only replaces the ones that were made again.
        // The state of a name that a reverted TX was about is out of date.
        if (type === NAME_STATES) {
          const name = key.slice(prefix.length + 1).toString("hex");
          if (!names.has(name)) return;
        }
        stored.set(key.toString("hex"), value);
        if (!isIndex || type === BLINDS) b.put(key, value);
      });

    await b.write();

    // The old index is in these as well. They are made again with the new one.
    const b2 = wdb.db.batch();
    await dropWids(wdb.db, b2, ["b", "o", "T", "N"], (id) => id === wallet.wid);
    await b2.write();

    const copy = Object.create(wallet);
    copy.wdb = wdb;
    copy.db = wdb.db;
    copy.emit = () => {};
    copy.txdb = new TXDB(wdb);
    await copy.txdb.open(copy);
    copy.txdb.emit = () => {};

    const commit = async () => {
      const b = this.wdb.db.batch();
      const shared: Buffer[] = [];
      const isShared = (key: Buffer) =>
        SHARED_MAPS.includes(String.fromCharCode(key[0]));

      await wdb.db
        .iterator({...ALL_KEYS, values: true})
        .each((key: Buffer, value: Buffer) => {
          const id = key.toString("hex");
          const old = stored.get(id);
          stored.delete(id);
          if (old && old.equals(value)) return;
          if (isShared(key)) shared.push(key);
          else b.put(key, value);
        });

      for (const id of stored.keys()) {
        const key = Buffer.from(id, "hex");
        if (isShared(key)) shared.push(key);
        else b.del(key);
      }

      // Another wallet may have written to these since. Only change our part.
      for (const key of shared) {
        const [ours, all] = await Promise.all(
          [wdb.db, this.wdb.db].map(async (db) => {
            const value = await db.get(key);
            return value ? MapRecord.decode(value) : new MapRecord();
          })
        );

        if (ours.wids.has(wallet.wid)) all.add(wallet.wid);
        else all.remove(wallet.wid);

        if (all.wids.size) b.put(key, all.encode());
        else b.del(key);
      }

      await b.write();
    };

    return {copy, commit};
  };

  stopRescan = async () => {
    // Only the scan that is running now. Its own finally clears rescanning:
    // doing that here let a second scan start while this one was still inside a
    // long address query.
    if (!this._scan) return;
    this._scan.stopped = true;
    await this.pushState();
  };

  // Also reachable directly over MessageTypes.FULL_RESCAN, not only through
  // checkForRescan — hence the try/finally here as well. Without it a throw
  // from that entry point left rescanning latched true, and the guard at the
  // top of checkForRescan then declined every later sync.
  // The scan itself. The rescanning flag is owned by whoever called this, so
  // the two entry points cannot drop it under one another: checkForRescan
  // used to set it, call a fullRescan that set it again and cleared it in its
  // own finally, leaving the outer function running with the guard open.
  _runFullRescan = async (start: number, scan: Scan): Promise<string[]> => {
    // A scan can change what is true about any name, so let the node be
    // consulted again, and let a name that is still hidden say so again.
    this._reconciledNames.clear();
    this._loggedHiddenNames.clear();

    // Pinned, so switching wallets mid-scan cannot stamp the new wallet as
    // synced to tip on the strength of a scan of the old one.
    const {walletId} = scan;
    const gen = this._selectionGen;

    await this.pushShakeMessage("Start rescanning...");
    const latestBlockEnd = await this.exec("node", "getLatestBlock");

    const end = latestBlockEnd.height;
    scan.tip = latestBlockEnd;

    const wallet = await this.wdb.get(walletId);
    const accounts = wallet.accountDepth;
    let skipped: string[] = [];

    for (let pass = 1; ; pass++) {
      const found: any[] = [];

      for (let i = 0; i < accounts; i++) {
        for (const branch of ["change", "receive"] as const) {
          found.push(
            ...(await this._getBranchTXs(scan, wallet, i, branch, start, end))
          );
        }
      }

      await this.wdb.watch();

      // A block can arrive between two requests. Its TXs wait for the next
      // scan, or one could be inserted without another that it spends.
      const transactions = found.filter(({height}) => height <= end);
      await this._loadBlocks(scan, wallet, transactions);

      skipped = (await this._needsRebuild(scan, wallet, transactions))
        ? await this._rebuildIndex(scan, wallet, transactions)
        : await this.insertTransactions(scan, wallet, transactions);

      if (await this._isComplete(scan, wallet)) break;
      if (pass === MAX_SCAN_PASSES) throw new Error("The sync does not end.");
    }

    const unlock = await this._lockScan(scan);

    try {
      // Another wallet was selected during the scan: do not mark it synced.
      if (this._selectionGen !== gen) return skipped;

      // Persisted with the height it belongs to, so the header can still say
      // so after a worker restart, when nothing new triggers another scan.
      // Written first: if the worker dies between the two, the height is still
      // old and the next check rescans instead of trusting a stale list.
      this._skippedByWallet.set(walletId, skipped);
      await put(this.store, `sync_skipped_${walletId}`, skipped);
      await put(this.store, `latest_block_${walletId}`, {
        ...latestBlockEnd,
        accounts,
      });
      return skipped;
    } finally {
      unlock();
    }
  };

  _getSkipped = async (walletId: string): Promise<string[]> => {
    const cached = this._skippedByWallet.get(walletId);
    if (cached) return cached;
    const stored = await get(this.store, `sync_skipped_${walletId}`);
    const skipped = Array.isArray(stored) ? stored : [];
    this._skippedByWallet.set(walletId, skipped);
    return skipped;
  };

  // Public entry, also reachable directly over MessageTypes.FULL_RESCAN. It
  // needs the same guard and the same try/finally as checkForRescan: without
  // them a direct call could run concurrently with a poller scan, and a throw
  // left rescanning latched true so every later sync declined at the guard.
  fullRescan = async (start = 0): Promise<string[]> => {
    if (this.rescanning) {
      return this._skippedByWallet.get(this.selectedID) || [];
    }

    const scan = this._startScan();
    const {walletId} = scan;
    const gen = this._selectionGen;
    let skipped: string[] | null = null;
    let failed = false;

    try {
      await this.pushState();
      skipped = await this._runFullRescan(start, scan);
      return skipped;
    } catch (e: any) {
      // A user stop is not a failure; it leaves the last outcome standing.
      if (e?.message !== "rescan stopped.") failed = true;
      throw e;
    } finally {
      // Unless it was ended, and the flag belongs to the next scan.
      if (this._scan === scan) {
        this._endScan();
        // A wallet switch during the scan leaves it unclear which wallet the
        // result describes; record nothing and let the next check settle it.
        if ((skipped || failed) && this._selectionGen === gen) {
          this._syncStatus = {
            walletId,
            failed,
            skipped: skipped ? skipped.length : 0,
          };
        }
        await this.pushState();
        await this.pushShakeMessage("");
      }
    }
  };

  checkForRescan = async () => {
    if (!this.selectedID || this.rescanning || this.locked) return;

    const scan = this._startScan();
    const {walletId} = scan;
    const gen = this._selectionGen;
    let didRescan = false;
    let failed = false;
    let stopped = false;
    let skipped: string[] = [];

    try {
      // Inside the try. pushState used to throw on the tip that a reset
      // leaves missing (getState now tolerates it); outside, that threw with
      // the flag already set and stalled sync permanently.
      await this.pushState();
      await this.pushShakeMessage("Checking status...");

      // Both of these used to sit outside the try. A node that was down or
      // answering 5xx made getLatestBlock reject here, and the rejection
      // escaped with rescanning still true — which every later call bails on
      // at the guard above. The wallet then stopped syncing for the rest of
      // the worker's life while still reporting itself as fine.
      const latestBlockNow = await this.exec("node", "getLatestBlock");
      const latestBlockLast = await get(
        this.store,
        `latest_block_${walletId}`
      );

      const wallet = await this.wdb.get(walletId);

      // Another block at the same height is a reorg. A lower one can also be a
      // node that is behind.
      const isSynced =
        latestBlockLast &&
        (latestBlockLast.height > latestBlockNow.height ||
          (latestBlockLast.height === latestBlockNow.height &&
            latestBlockLast.hash === latestBlockNow.hash));

      if (
        isSynced &&
        scannedAccounts(latestBlockLast) >= wallet.accountDepth
      ) {
        // Nothing new to scan, so nothing has repaired an earlier failure
        // either — carry the last scan's casualties forward, if that scan was
        // of this wallet and not one the user has since switched away from.
        skipped = await this._getSkipped(walletId);
      } else {
        // Catching up used to walk the missed blocks whenever the gap was 100
        // or less, and only fall back to this when it was larger. That had it
        // backwards: a block averages 709KB and is downloaded whole to find a
        // handful of our transactions, while an address scan asks only about
        // our own addresses. Measured against a live node, a 100-address window
        // for a wallet holding 13 transactions came back in 40KB — 5.6% of ONE
        // block, and ~1770x less than the 71MB a full 100-block gap cost.
        //
        // The scan re-reads the wallet's whole history rather than just the new
        // range, because hsd ignores the block range on /tx/address. So its cost
        // tracks wallet size, not time away, and it only loses to walking blocks
        // for a wallet with tens of thousands of transactions.
        // Set first: a scan that inserted transactions and then threw has
        // still changed what the lists should show.
        didRescan = true;
        skipped = await this._runFullRescan(0, scan);
      }
    } catch (e: any) {
      // A user-initiated stop unwinds through here as an exception; it is not
      // a failure and should not be reported as one. Neither is a scan whose
      // wallet was removed, or is no longer the one on screen.
      if (e?.message === "rescan stopped." || this._selectionGen !== gen) {
        stopped = true;
      } else {
        console.error(e);
        failed = true;
      }
    } finally {
      // If it was ended, the flag and the rest of this belong to the next scan.
      if (this._scan !== scan) return;

      this._endScan();
      // As in fullRescan: after a switch mid-check the scan may have run on
      // the other wallet, so the result is not recorded against either.
      if (!stopped && this._selectionGen === gen) {
        this._syncStatus = {walletId, failed, skipped: skipped.length};
      }
      await this.pushState();

      // A sync can confirm a name covenant, so both cached views are stale by
      // definition once one has run. The domains tab used to be left behind
      // entirely, which is why a finalize only showed up after closing and
      // reopening the popup — that remounts Home, which refetches. Each push
      // is isolated so one failure cannot swallow the others.
      //
      // Neither cache is dropped here. getTransactions now keys on the hashes
      // and heights it actually read, so it re-derives when something moved
      // and short-circuits when nothing did; nulling it would force a full
      // toDetails rebuild of the entire history on every poller tick.
      try {
        const id = this.selectedID;
        await pushMessage(setTransactions(await this.getTransactions(), id));
      } catch (e) {
        console.error("Failed to refresh transactions after sync:", e);
      }

      // getDomainNames has no short-circuit — it walks every name doing an
      // async getCoin — so it only runs when a scan actually happened, not on
      // the ticks that find nothing new.
      if (didRescan) {
        try {
          this.domains = null;
          await this.getDomainNames();
        } catch (e) {
          console.error("Failed to refresh domains after sync:", e);
        }
      }

      // Update balance in Redux store when new transactions are detected
      try {
        await this._pushBalance(this.selectedID, this.selectedAccountIndex);
      } catch (e) {
        console.error("Failed to refresh balance after sync:", e);
      }

      // Last, deliberately. getTransactions ends by clearing the shake
      // message, so anything written before these refreshes is wiped — which
      // is how the "could not read N transactions" warning used to disappear
      // the moment it mattered.
      await this.pushShakeMessage(
        stopped
          ? ``
          : failed
          ? `Something went wrong while rescanning.`
          : skipped.length
          ? `Synced, but ${skipped.length} transaction(s) could not be read.`
          : `I am synchonized.`
      );
    }
  };

  async initPoller() {
    // MV3: Use chrome.alarms instead of setInterval for service worker persistence
    const ALARM_NAME = 'walletPoller';

    // Clear any existing alarm
    await chrome.alarms.clear(ALARM_NAME);

    // Create a new alarm that fires every minute
    await chrome.alarms.create(ALARM_NAME, {
      periodInMinutes: 1
    });

    // Run immediately once
    await this.runPollerTick();
  }

  async runPollerTick() {
    try {
      await this.checkForRescan();
      const {hash, height, time} = await this.exec(
        "node",
        "getLatestBlock"
      );
      await pushMessage(setInfo(hash, height, time));
      this.emit("newBlock", {hash, height, time});
    } catch (e) {
      console.error('Poller tick failed:', e);
    }
  }

  useLedgerProxy = async (opts: {hash: string}) => {
    const walletId = this.selectedID;
    const wallet = await this.wdb.get(walletId);
    const txJSON = await this._getQueuedTx(opts?.hash, walletId);

    if (txJSON.method) {
      throw new Error("Ledger cannot sign messages.");
    }

    const meta = {requestId: txJSON.requestId};
    const mtx = MTX.fromJSON(txJSON);
    const res = txJSON;
    let extra: any;

    // // Prepare extra TX data for Ledger.
    // // Unfortunately the MTX returned from the wallet.create____()
    // // functions does not include what we need, so we have to compute it.
    const options: any = {
      inputs: await this._ledgerInputs(wallet, mtx),
    };
    if (extra) Object.assign(options, extra);
    for (let index = 0; index < res.outputs.length; index++) {
      const output = res.outputs[index];

      // The user does not have to verify change outputs on the device.
      // What we do is pass metadata about the change output to Ledger,
      // and the app will verify the change address belongs to the wallet.
      const address = Address.fromString(output.address, this.network);
      const key = await wallet.getKey(address);

      if (!key) continue;
      if (key.branch === 1) {
        if (options.change)
          throw new Error("Transaction should only have one change output.");

        const path =
          "m/" + // master
          "44'/" + // purpose
          `${this.network.keyPrefix.coinType}'/` + // coin type
          `${key.account}'/` + // should be 0 ("default")
          `${key.branch}/` + // should be 1 (change)
          `${key.index}`;

        options.change = new LedgerChange({
          index,
          version: address.version,
          path,
        });
      }

      // The user needs to verify the raw ASCII name for every covenant.
      // Because some covenants contain a name's hash but not the preimage,
      // we must pass the device the name as an extra virtual covenant item.
      // The device will confirm the nameHash before asking the user to verify.
      switch (output.covenant.type) {
        case types.NONE:
        case types.OPEN:
        case types.BID:
        case types.FINALIZE:
          break;

        case types.REVEAL:
        case types.REDEEM:
        case types.REGISTER:
        case types.UPDATE:
        case types.RENEW:
        case types.TRANSFER:
        case types.REVOKE: {
          if (options.covenants == null) options.covenants = [];

          // We could try to just pass the name in from the functions that
          // call _ledgerProxy(), but that wouldn't work for send____All()
          const hash = output.covenant.items[0];
          const nameByHash = await this.exec("node", "getNameByHash", hash);
          const name = nameByHash.result;

          options.covenants.push(new LedgerCovenant({index, name}));
          break;
        }
        default:
          throw new Error("Unrecognized covenant type.");
      }
    }

    const syncedDevices = await Device.getDevices();
    const device = syncedDevices[0];

    try {
      await device.set({
        timeout: ONE_MINUTE,
      });
    } catch (e) {
      // await pushMessage(ledgerConnectErr("Device not connected."));
      throw new Error("Device not connected.");
    }

    try {
      await device.open();
      const ledger = new LedgerHSD({device, network: this.network});
      // Ensure the correct device is connected.
      // This assumes everything in our world is "default" account (0).
      const {accountKey} = await this.getAccountInfo(0, walletId);
      const deviceKey = await ledger.getAccountXPUB(0);
      if (accountKey !== deviceKey.xpubkey(this.network))
        throw new Error(
          "Ledger public key does not match wallet. (Wrong device?)"
        );

      const latestBlockNow = await this.exec("node", "getLatestBlock");
      this.wdb.height = latestBlockNow.height;

      const retMtx = await ledger.signTransaction(mtx, options);
      retMtx.check();

      await pushMessage(ledgerConfirmed(true));

      const tx = retMtx.toTX();
      await this.wdb.addTX(tx);

      await this.exec("node", "sendRawTransaction", retMtx.toHex());
      await pushMessage(ledgerConnectHide());

      const json = retMtx.getJSON(this.network);
      await this.removeTxFromQueue(txJSON, walletId).catch((e: any) =>
        console.error("Failed to remove submitted tx from queue:", e)
      );
      this.emit("txAccepted", json, meta);

      return json;
    } catch (e: any) {
      console.error("error:", e.message);
      this.emit("txSubmitFailed", {...meta, message: e.message});
      await pushMessage(ledgerConnectErr(e.message));
    } finally {
      if (device) {
        try {
          await device.close();
        } catch (e) {
          console.error("failed to close ledger", e);
        }
      }
    }
  };

  async _ledgerInputs(wallet: any, tx: any) {
    // For mtx created in Shake Wallet (instead of hsd), the inputs don't include
    // path, so they need to be recreated as LedgerInput
    const ledgerInputs = [];

    for (const [idx, input] of tx.inputs.entries()) {
      const coin = await wallet.getCoin(
        input.prevout.hash,
        input.prevout.index
      );
      const key = await wallet.getKey(coin.address);
      const publicKey = key.publicKey;
      const path =
        "m/" + // master
        "44'/" + // purpose
        `${this.network.keyPrefix.coinType}'/` + // coin type
        `${key.account}'/` + // should be 0 ("default")
        `${key.branch}/` + // should be 1 (change)
        `${key.index}`;
      const ledgerInput = new LedgerInput({
        publicKey,
        path,
        coin,
        input,
        index: idx,
      });
      ledgerInputs.push(ledgerInput);
    }

    return ledgerInputs;
  }

  // IndexedDB fails a batch that has nothing in it, and hsd writes such batches,
  // for example after adding a TX that pays none of our addresses.
  _allowEmptyBatches = (db: any) => {
    const {binding} = db;
    const create = binding.batch;

    binding.batch = (...args: any[]) => {
      const b = create.apply(binding, args);
      const write = b.write;
      b.write = (callback: any) => {
        if (b.ops.length) return write.call(b, callback);
        Promise.resolve().then(() => callback());
        return b;
      };
      return b;
    };
  };

  // Before 0.3.3, removing a wallet left references to it behind. hsd fails
  // every TX that touches one, also in a new wallet with the same seed.
  _dropOrphans = async () => {
    if (await get(this.store, "orphans_dropped")) return;

    const wids = new Set<number>();
    const b = this.wdb.db.batch();

    await this.wdb.db
      .iterator({gte: walletLayout.W.min(), lte: walletLayout.W.max()})
      .each((key: Buffer) => wids.add(walletLayout.W.decode(key)[0]));

    await dropWids(this.wdb.db, b, SHARED_MAPS, (wid) => !wids.has(wid));
    await b.write();
    await put(this.store, "orphans_dropped", true);
  };

  async start() {
    this.network = Network.get(networkType);

    this.wdb = new WalletDB({
      network: this.network,
      memory: false,
      location:
        this.network.type === "main"
          ? "/walletdb"
          : `/${this.network}/walletdb`,
      cacheSize: 512 << 20,
      maxFileSize: 256 << 20,
    });

    this.store = bdb.create("/wallet-store");

    this.wdb.on("error", (err: Error) => console.error("wdb error", err));
    await this.wdb.open();
    this._allowEmptyBatches(this.wdb.db);
    await this.store.open();
    await this._dropOrphans();
    await this._countRun();

    if (!this.selectedID) {
      const walletIDs = await this.getWalletIDs();
      this.selectedID = walletIDs.filter((id) => id !== "primary")[0];
    }

    // A fresh worker has no dApp waiting on anything. Queue entries left by
    // dApp requests from a previous worker would be confirmed out of context.
    await this._dropOrphanedDappRequests();

    this.checkForRescan().catch((e) =>
      console.error("checkForRescan failed:", e)
    );
    await this.initPoller();
  }

  // Numbers the workers, so the popup can tell a late state of the last one from
  // one of this one. A stored count, because the clock can be set back.
  async _countRun() {
    this._run = ((await get(this.store, "worker_run")) || 0) + 1;
    await put(this.store, "worker_run", this._run);
  }

  async _dropOrphanedDappRequests() {
    try {
      const ids = await this.getWalletIDs();
      for (const id of ids) {
        const txQueue = (await get(this.store, `tx_queue_${id}`)) || [];
        const kept = txQueue.filter((tx: any) => !tx.requestId);
        if (kept.length !== txQueue.length) {
          await put(this.store, `tx_queue_${id}`, kept);
        }
      }
    } catch (e) {
      console.error("Failed to clear stale dApp requests:", e);
    }
  }

  async stop() {
    // MV3: Clear the chrome.alarm instead of setInterval
    await chrome.alarms.clear('walletPoller');
  }
}

const BACKOFF_KEY = "passwordBackoff";

type BackoffState = {failures: number; blockedUntil: number};

async function readBackoff(): Promise<BackoffState> {
  try {
    const stored = (await chrome.storage.session.get(BACKOFF_KEY))[BACKOFF_KEY];
    return {
      failures: Number(stored?.failures) || 0,
      blockedUntil: Number(stored?.blockedUntil) || 0,
    };
  } catch (e) {
    return {failures: 0, blockedUntil: 0};
  }
}

async function writeBackoff(state: BackoffState) {
  try {
    await chrome.storage.session.set({[BACKOFF_KEY]: state});
  } catch (e) {
    console.error("Failed to store password backoff:", e);
  }
}

// Deletes the keys that match, all at once.
async function deleteKeys(db: any, match: (key: Buffer) => boolean) {
  const b = db.batch();

  await db.iterator(ALL_KEYS).each((key: Buffer) => {
    if (match(key)) b.del(key);
  });

  await b.write();
}

// Which wallets an address, a block, an outpoint, a pending TX or a name belongs
// to. All wallets share these records, and hsd fails every TX that touches one
// with a wallet it does not have.
const SHARED_MAPS = ["p", "b", "o", "T", "N"];

async function dropWids(
  db: any,
  b: any,
  types: string[],
  isGone: (wid: number) => boolean
) {
  for (const type of types) {
    await db
      .iterator({
        gte: walletLayout[type].min(),
        lte: walletLayout[type].max(),
        values: true,
      })
      .each((key: Buffer, value: Buffer) => {
        const map = MapRecord.decode(value);
        const gone = ([...map.wids] as number[]).filter(isGone);
        if (!gone.length) return;
        for (const wid of gone) map.remove(wid);
        if (map.wids.size) b.put(key, map.encode());
        else b.del(key);
      });
  }
}

// The order of the chain, without duplicates. hsd does not keep the position of
// a TX in its block (-1), so a TX also goes after the ones it spends.
function sortByChain(transactions: any[]): any[] {
  const byHash = new Map(transactions.map((tx) => [tx.hash, tx]));
  const sorted: any[] = [];
  const add = (tx: any) => {
    if (!tx || !byHash.delete(tx.hash)) return;
    for (const {prevout} of tx.inputs) {
      add(byHash.get(prevout.hash.toString("hex")));
    }
    sorted.push(tx);
  };

  [...byHash.values()]
    .sort((a, b) => a.height - b.height || a.index - b.index)
    .forEach(add);

  return sorted;
}

// How many accounts the last scan covered. Before 0.3.3 it was only the first.
function scannedAccounts(latestBlock: any): number {
  return latestBlock?.accounts || 1;
}

function mapOneTx(txOptions: any) {
  if (txOptions.witnessHash) {
    txOptions.witnessHash = Buffer.from(txOptions.witnessHash, "hex");
  }

  txOptions.inputs = txOptions.inputs.map((input: any) => {
    if (input.prevout.hash) {
      input.prevout.hash = Buffer.from(input.prevout.hash, "hex");
    }

    if (input.coin && input.coin.covenant) {
      input.coin.covenant = new Covenant(
        input.coin.covenant.type,
        input.coin.covenant.items.map((item: any) => Buffer.from(item, "hex"))
      );
    }

    if (input.witness) {
      input.witness = input.witness.map((wit: any) => Buffer.from(wit, "hex"));
    }

    return input;
  });

  txOptions.outputs = txOptions.outputs.map((output: any) => {
    if (output.covenant) {
      output.covenant = new Covenant(
        output.covenant.type,
        output.covenant.items.map((item: any) => Buffer.from(item, "hex"))
      );
    }
    return output;
  });
  const tx = new TX(txOptions);
  return tx;
}

export default WalletService;
