import MessageTypes from "@src/util/messageTypes";

// Every message type the injected window.shake API (src/contentscripts/shake.ts)
// sends. The content script relays only these, and the background serves only
// these to senders that are not extension pages. Keep in sync with shake.ts.
export const DAPP_MESSAGE_TYPES: ReadonlySet<string> = new Set<string>([
  MessageTypes.CONNECT,
  MessageTypes.GET_WALLET_STATE,
  MessageTypes.GET_WALLET_BALANCE,
  MessageTypes.GET_WALLET_RECEIVE_ADDRESS,
  MessageTypes.GET_PENDING_TRANSACTIONS,
  MessageTypes.GET_BIDS_BY_NAME,
  MessageTypes.GET_DOMAIN_NAMES,
  MessageTypes.HASH_NAME,
  MessageTypes.CREATE_REVEAL,
  MessageTypes.SEND_TX,
  MessageTypes.SEND_OPEN,
  MessageTypes.SEND_BID,
  MessageTypes.SEND_REVEAL,
  MessageTypes.SEND_REDEEM,
  MessageTypes.SEND_UPDATE,
  MessageTypes.SEND_RENEW,
  MessageTypes.SEND_TRANSFER,
  MessageTypes.SEND_FINALIZE,
  MessageTypes.SEND_CANCEL,
  MessageTypes.SEND_ROSEN_BRIDGE_DATA,
  MessageTypes.SIGN_MESSAGE,
  MessageTypes.SIGN_MESSAGE_WITH_NAME,
  MessageTypes.VERIFY_MESSAGE,
  MessageTypes.VERIFY_MESSAGE_WITH_NAME,
]);
