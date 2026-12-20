import MessageTypes from "@src/util/messageTypes";

export type MessageAction = {
  type: MessageTypes;
  payload?: any;
  error?: boolean;
  meta?: any;
}

let shownWallet = (): string => "";

// The popup's store registers itself here, so that every request says which
// wallet was on screen. The background refuses to act on any other.
export const setShownWallet = (getWallet: () => string) => {
  shownWallet = getWallet;
};

export default async function postMessage(message: MessageAction) {
  const request = {
    ...message,
    meta: {...message.meta, walletId: shownWallet()},
  };

  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(request, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      const [err, res] = response || [null, null];

      if (err) {
        reject(new Error(err));
      } else {
        resolve(res);
      }
    });
  });
}
