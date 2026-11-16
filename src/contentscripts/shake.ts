import MessageTypes from "@src/util/messageTypes";
import {MessageAction} from "@src/util/postMessage";


const promises: {
  [k: string]: {
    resolve: Function;
    reject: Function;
  };
} = {};

let nonce = 0;


/**
 * Connect to Shake Wallet
 * @returns Wallet client
 */
async function connect() {
  await post({ type: MessageTypes.CONNECT });
  return wallet;
}

/**
 * Get Wallet balance
 */
async function getBalance() {
  await assertunLocked();
  return post({ type: MessageTypes.GET_WALLET_BALANCE });
}

/**
 * Get the current receiving address.
 */
async function getAddress() {
  await assertunLocked();
  return post({ type: MessageTypes.GET_WALLET_RECEIVE_ADDRESS });
}

/**
 * Send to address
 * @param address - Handshake address to send funds to
 * @param amount - Amount (in HNS) to send
 */
async function send(address: string, amount: number) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_TX,
    payload: {
      address,
      amount,
    },
  });
}

/**
 * Send open
 * @param name - name to open bidding on
 */
async function sendOpen(name: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_OPEN,
    payload: {
      name,
    },
  });
}

/**
 * Send bid
 * @param name - name to bid on
 * @param amount - amount to bind (in HNS)
 * @param lockup - amount to lock up to blind your bid (must be greater than bid amount)
 */
async function sendBid(name: string, amount: number, lockup: number) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_BID,
    payload: {
      name,
      amount,
      lockup,
    },
  });
}

/**
 * Create reveal
 * @param name - name to reveal bid for (`null` for all names)
 */
async function createReveal(name: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.CREATE_REVEAL,
    payload: {name},
  });
}

/**
 * Send reveal
 * @param name - name to reveal bid for (`null` for all names)
 */
async function sendReveal(name: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_REVEAL,
    payload: name,
  });
}

/**
 * Send redeem
 * @param name - name to redeem a losing bid for (`null` for all names)
 */
async function sendRedeem(name: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_REDEEM,
    payload: name,
  });
}


/**
 * Send update
 * @param name - name to update the data for
 * @param data - JSON-encoded resource
 */
async function sendUpdate(name: string, records: UpdateRecordType[]) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_UPDATE,
    payload: {
      name,
      data: { records },
    },
  });
}

/**
 * Renew a domain you own.
 * Resets the name's expiry by committing to a recent block hash. hsd requires
 * waiting one tree interval (~36 blocks on mainnet) after the last renewal or
 * registration before a name can be renewed again.
 * @param name - name to renew
 */
async function sendRenewal(name: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_RENEW,
    payload: {
      name,
    },
  });
}

/**
 * Send a domain transfer (step 1 of 2).
 * Announces the transfer of a name you own to a recipient address and starts
 * the transfer lockup (~2 days / 288 blocks on mainnet). After the lockup you
 * must call `finalizeTransfer` to complete it; until then `cancelTransfer` aborts it.
 * @param name - name to transfer
 * @param address - Handshake address of the recipient
 */
async function sendTransfer(name: string, address: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_TRANSFER,
    payload: {
      name,
      address,
    },
  });
}

/**
 * Finalize a domain transfer (step 2 of 2).
 * Completes a previously-initiated transfer once its lockup has elapsed, moving
 * ownership of the name to the recipient. Irreversible.
 * @param name - name whose pending transfer to finalize
 */
async function finalizeTransfer(name: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_FINALIZE,
    payload: {
      name,
    },
  });
}

/**
 * Cancel a pending domain transfer before it is finalized.
 * @param name - name whose pending transfer to cancel
 */
async function cancelTransfer(name: string) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_CANCEL,
    payload: {
      name,
    },
  });
}

/**
 * Send Rosen Bridge lock transaction with data-encoded outputs
 * @param receiver - address to receive the lock amount
 * @param amount - amount (in dollarydoos) to send to receiver
 * @param data - hex-encoded Rosen bridge metadata (will be split into 20-byte chunks)
 */
async function sendRosenBridgeData(opts: {
  receiver: string;
  amount: number;
  data: string;
}) {
  await assertunLocked();
  return post({
    type: MessageTypes.SEND_ROSEN_BRIDGE_DATA,
    payload: opts,
  });
}

/**
 * Event listener for when wallet is disconnected. Only invoked once.
 * @param callback - invoke when wallet is locked
 */
async function onNewBlock(callback: () => void) {
  promises.newBlock = {
    resolve: callback,
    reject: callback,
  };
  return null;
}

/**
 * Event listener for when wallet is disconnected. Only invoked once.
 * @param callback - invoke when wallet is locked
 */
async function onDisconnect(callback: () => void) {
  promises.disconnect = {
    resolve: callback,
    reject: callback,
  };
  return null;
}

/**
 * Get Pending Tx
 */
async function getPending(name: string) {
  return await post({
    type: MessageTypes.GET_PENDING_TRANSACTIONS,
    payload: {
      shouldBroadcast: true,
    },
  });
}

/**
 * Get Bids by Name
 * @param name - name to get bids for
 */
async function getBidsByName(name: string) {
  return await post({
    type: MessageTypes.GET_BIDS_BY_NAME,
    payload: name,
  });
}

/**
 * Get Names
 * @param name - name to get bids for
 */
async function getNames() {
  return await post({
    type: MessageTypes.GET_DOMAIN_NAMES,
  });
}

/**
 * Get namehash by name
 * @param name - name to get hash for
 */
async function hashName(name: string) {
  return await post({
    type: MessageTypes.HASH_NAME,
    payload: name,
  });
}

// utilities
async function assertunLocked() {
  const res: any = await post({ type: MessageTypes.GET_WALLET_STATE });
  if (res && res.locked) throw new Error('wallet is locked.');
}

async function isLocked() {
  const res: any = await post({ type: MessageTypes.GET_WALLET_STATE });
  return !!(res && res.locked);
}

/**
 * Sign and Verify
 */
async function sign(address: string, msg: string) {
  return await post({
    type: MessageTypes.SIGN_MESSAGE,
    payload: {
      address,
      msg
    }
  });
}
async function signWithName(name: string, msg: string) {
  return await post({
    type: MessageTypes.SIGN_MESSAGE_WITH_NAME,
    payload: {
      name,
      msg
    }
  });
}
async function verify(msg: string, signature: string, address: string) {
  return await post({
    type: MessageTypes.VERIFY_MESSAGE,
    payload: {
      msg,
      signature,
      address
    }
  });
}
async function verifyWithName(msg: string, signature: string, name: string) {
  return await post({
    type: MessageTypes.VERIFY_MESSAGE_WITH_NAME,
    payload: {
      msg,
      signature,
      name
    }
  });
}

/**
 * Wallet Client
 */
const wallet = {
  sign,
  signWithName,
  // Aliases matching Bob Wallet / hsd RPC method names, so dApps written
  // "like on Bob" bind regardless of which spelling they expect.
  // signMessageWithName(name, message) matches Bob's arg order exactly.
  signMessageWithName: signWithName,
  verify,
  verifyWithName,
  verifyMessageWithName: verifyWithName,
  getBalance,
  getAddress,
  createReveal,
  send,
  sendRosenBridgeData,
  sendOpen,
  sendBid,
  sendReveal,
  sendRedeem,
  sendUpdate,
  sendRenewal,
  // Alias matching Bob Wallet / hsd RPC naming so dApps written "like on Bob" bind.
  sendRenew: sendRenewal,
  sendTransfer,
  finalizeTransfer,
  cancelTransfer,
  onDisconnect,
  onNewBlock,
  getBidsByName,
  getNames,
  getPending,
  hashName,
};

window.shake = {
  connect,
  isLocked,
};

declare global {
  interface Window {
    shake: {
      connect: () => Promise<typeof wallet>;
      isLocked: () => Promise<boolean>;
    };
  }
}

// Connect injected script messages with content script messages
async function post(message: MessageAction) {
  return new Promise((resolve, reject) => {
    const messageNonce = nonce++;
    window.postMessage({
      target: 'shake-contentscript',
      message,
      nonce: messageNonce,
    }, '*');

    promises[messageNonce] = { resolve, reject };
  });
}

window.addEventListener('message', (event) => {
  // Replies come from the content script in this same window. Ignore anything
  // another frame posts here, or it could forge wallet responses.
  if (event.source !== window) return;
  const data = event.data;
  if (data && data.target === 'shake-injectedscript') {
    if (!promises[data.nonce]) return;

    const [err, res] = data.payload;
    const {resolve, reject} = promises[data.nonce];

    if (err) {
      return reject(new Error(err));
    }

    resolve(res);

    if (data.nonce === 'newBlock') {
      return;
    }

    delete promises[data.nonce];
  }
});


export type DSRecord = {
  type: 'DS';
  keyTag: number;
  algorithm: number;
  digestType: number;
  digest: string;
}

export type NSRecord = {
  type: 'NS';
  ns: string;
}

export type GLUE4Record = {
  type: 'GLUE4';
  ns: string;
  address: string;
}

export type GLUE6Record = {
  type: 'GLUE6';
  ns: string;
  address: string;
}

export type SYNTH4Record = {
  type: 'SYNTH4';
  address: string;
}

export type SYNTH6Record = {
  type: 'SYNTH6';
  address: string;
}

export type TXTRecord = {
  type: 'TXT';
  txt: string[];
}

export type UpdateRecordType = DSRecord | NSRecord | GLUE4Record | GLUE6Record | SYNTH4Record | SYNTH6Record | TXTRecord;




