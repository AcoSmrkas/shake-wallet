import postMessage from "@src/util/postMessage";
import MessageTypes from "@src/util/messageTypes";
import {Dispatch} from "redux";
import {useSelector} from "react-redux";
import deepEqual from "fast-deep-equal";
import {AppRootState} from "@src/ui/store/configureAppStore";
import {ThunkDispatch} from "redux-thunk";

export enum ActionType {
  SET_WALLET_IDS = "wallet/setWalletIDs",
  SET_WALLETS = "wallet/setWallets",
  SET_WALLET_STATE = "wallet/setWalletState",
  SET_WALLET_BALANCE = "wallet/setWalletBalance",
  SET_ACCOUNT_INFO = "wallet/setAccountInfo",
  SET_ACCOUNTS_INFO = "wallet/setAccountsInfo",
  SET_RECEIVE_ADDRESS = "wallet/setReceiveAddress",
}

type Action = {
  type: ActionType;
  payload?: any;
  error?: boolean;
  meta?: any;
};

type State = {
  // Which state from the background this is, see SET_WALLET_STATE.
  version: {run: number; seq: number};
  wallets: {
    accountDepth: number;
    encrypted: string;
    watchOnly: boolean;
    wid: string;
    accounts: string[];
  }[];
  walletIDs: string[];
  currentWallet: string;
  accountInfo: {
    accountIndex: number;
    name: string;
    type: string;
    watchOnly: boolean;
    wid: string;
  };
  // Of the current wallet, in the order of their index.
  accountNames: string[];
  currentAccount: string;
  // What requests name the account by, since a name can be changed and reused.
  currentAccountIndex: number;
  locked: boolean;
  receiveAddress: string;
  rescanning: boolean;
  // Outcome of the last finished sync of this wallet; null until one ends.
  lastSync: {failed: boolean; skipped: number} | null;
  watchOnly: boolean;
  tip: {
    hash: string;
    height: number;
    time: number;
  };
  balance: {
    unconfirmed: number;
    lockedUnconfirmed: number;
  };
};

const initialState: State = {
  version: {run: 0, seq: 0},
  wallets: [],
  walletIDs: [],
  currentWallet: "",
  accountInfo: {
    accountIndex: 0,
    name: "",
    type: "",
    watchOnly: false,
    wid: "",
  },
  accountNames: [],
  currentAccount: "default",
  currentAccountIndex: 0,
  locked: true,
  receiveAddress: "",
  rescanning: false,
  lastSync: null,
  watchOnly: false,
  tip: {
    hash: "",
    height: -1,
    time: -1,
  },
  balance: {
    unconfirmed: 0,
    lockedUnconfirmed: 0,
  },
};

export const createWallet =
  (opt: {
    walletName: string;
    seedphrase: string;
    password: string;
    optIn: boolean;
    isLedger: boolean;
    xpub: string | undefined;
  }) =>
  async (dispatch: ThunkDispatch<AppRootState, any, Action>) => {
    const {walletName, seedphrase, password, optIn, isLedger, xpub} = opt;
    if (!walletName) throw new Error("Wallet name cannot be empty.");
    if (!seedphrase && !isLedger) throw new Error("Invalid seedphrase.");
    if (!password) throw new Error("Password cannot be empty.");

    if (isLedger) {
      await postMessage({
        type: MessageTypes.CREATE_NEW_WALLET,
        payload: {
          id: walletName,
          passphrase: password,
          optIn,
          watchOnly: true,
          accountKey: xpub,
        },
      });
    } else {
      await postMessage({
        type: MessageTypes.CREATE_NEW_WALLET,
        payload: {
          id: walletName,
          mnemonic: seedphrase,
          passphrase: password,
          optIn,
          watchOnly: false,
        },
      });
    }

    await new Promise((r) => setTimeout(r, 1000));
    await dispatch(fetchWalletIDs());
    await dispatch(fetchWallets());
    await dispatch(selectWallet(walletName));
    await dispatch(fetchReceiveAddress(walletName, 0));
    return;
  };

export const lockWallet =
  () => async (dispatch: ThunkDispatch<AppRootState, any, Action>) => {
    await postMessage({type: MessageTypes.LOCK_WALLET});
    await dispatch(fetchWalletState());
  };

export const unlockWallet =
  (password: string) =>
  async (dispatch: ThunkDispatch<AppRootState, any, Action>) => {
    await postMessage({
      type: MessageTypes.UNLOCK_WALLET,
      payload: password,
    });
    await dispatch(fetchWalletState());
  };

export const fetchWalletState = () => async (dispatch: Dispatch) => {
  const resp = await postMessage({type: MessageTypes.GET_WALLET_STATE});
  dispatch({
    type: ActionType.SET_WALLET_STATE,
    payload: resp,
  });
};

export const fetchWalletBalance =
  () => async (dispatch: Dispatch, getState: () => AppRootState) => {
    const {currentWallet: id, currentAccountIndex: account} =
      getState().wallet;
    const balance: any = await postMessage({
      type: MessageTypes.GET_WALLET_BALANCE,
      payload: {id, account},
    });
    dispatch(setWalletBalance(id, account, balance));
  };

export const setWalletBalance = (
  id: string,
  account: number,
  balance: {
    unconfirmed: number;
    lockedUnconfirmed: number;
  }
) => {
  return {
    type: ActionType.SET_WALLET_BALANCE,
    payload: {id, account, balance},
  };
};

export const fetchWallets = () => async (dispatch: Dispatch) => {
  const wallets = await postMessage({type: MessageTypes.GET_WALLETS_INFO});
  dispatch({
    type: ActionType.SET_WALLETS,
    payload: wallets,
  });
};

export const fetchAccountsInfo =
  (walletId: string) => async (dispatch: Dispatch) => {
    const accountsInfo = await postMessage({
      type: MessageTypes.GET_ACCOUNTS_INFO,
      payload: walletId,
    });
    dispatch({
      type: ActionType.SET_ACCOUNTS_INFO,
      payload: accountsInfo,
    });
  };

export const selectAccount =
  (accountIndex: number) =>
  async (dispatch: ThunkDispatch<AppRootState, any, Action>) => {
    const selected = await postMessage({
      type: MessageTypes.SELECT_ACCOUNT,
      payload: accountIndex,
    });
    dispatch({
      type: ActionType.SET_ACCOUNT_INFO,
      payload: selected,
    });
    // Sends use the background's selection, so show that one. This reply may be
    // late, with another account selected since.
    await dispatch(fetchWalletState());
  };

export const fetchWalletIDs = () => async (dispatch: Dispatch) => {
  const walletIDs = await postMessage({type: MessageTypes.GET_WALLET_IDS});
  dispatch({
    type: ActionType.SET_WALLET_IDS,
    payload: walletIDs.filter((id: string) => id !== "primary"),
  });
};

export const selectWallet =
  (id: string) =>
  async (dispatch: ThunkDispatch<AppRootState, any, Action>) => {
    await postMessage({
      type: MessageTypes.SELECT_WALLET,
      payload: id,
    });
    await dispatch(fetchWalletState());
    await dispatch(fetchAccountsInfo(id));
    await dispatch(selectAccount(0));
  };

export const fetchReceiveAddress =
  (id: string, account: number) => async (dispatch: Dispatch) => {
    const address: any = await postMessage({
      type: MessageTypes.GET_WALLET_RECEIVE_ADDRESS,
      payload: {
        id,
        account,
      },
    });
    dispatch(setReceiveAddress(id, account, address));
  };

export const setReceiveAddress = (
  id: string,
  account: number,
  address: string
) => {
  return {
    type: ActionType.SET_RECEIVE_ADDRESS,
    payload: {id, account, address},
  };
};

// Replies and pushes can arrive after another account was selected.
const isShown = (state: State, id: string, account: number) =>
  id === state.currentWallet && account === state.currentAccountIndex;

export default function wallet(state = initialState, action: Action): State {
  switch (action.type) {
    case ActionType.SET_WALLET_BALANCE: {
      const {id, account, balance} = action.payload;
      if (!isShown(state, id, account)) return state;
      return {
        ...state,
        balance: {
          unconfirmed: balance.unconfirmed,
          lockedUnconfirmed: balance.lockedUnconfirmed,
        },
      };
    }
    case ActionType.SET_WALLETS:
      return {
        ...state,
        wallets: action.payload,
      };
    case ActionType.SET_WALLET_IDS:
      return {
        ...state,
        walletIDs: action.payload,
      };
    case ActionType.SET_WALLET_STATE: {
      const {version, selectedID, selectedAccount, selectedAccountIndex} =
        action.payload;
      // Ignore a state older than the one shown. seq starts over when the
      // background restarts, and run goes up.
      const shown = state.version;
      if (
        version.run < shown.run ||
        (version.run === shown.run && version.seq < shown.seq)
      ) {
        return state;
      }
      // Do not show the last account's balance and address under this one.
      const {balance, receiveAddress} = isShown(
        state,
        selectedID,
        selectedAccountIndex
      )
        ? state
        : initialState;
      return {
        ...state,
        version,
        balance,
        receiveAddress,
        currentWallet: selectedID,
        currentAccount: selectedAccount,
        currentAccountIndex: selectedAccountIndex,
        accountNames: action.payload.accountNames,
        locked: action.payload.locked,
        tip: action.payload.tip,
        rescanning: action.payload.rescanning,
        lastSync: action.payload.lastSync || null,
        watchOnly: action.payload.watchOnly,
      };
    }
    // case ActionType.SET_ACCOUNTS_INFO:
    //   return {
    //     ...state,
    //     accounts: action.payload,
    //   };
    case ActionType.SET_ACCOUNT_INFO:
      return {
        ...state,
        accountInfo: action.payload,
      };
    case ActionType.SET_RECEIVE_ADDRESS: {
      const {id, account, address} = action.payload;
      if (!isShown(state, id, account)) return state;
      return {
        ...state,
        receiveAddress: address,
      };
    }
    default:
      return state;
  }
}

export const useWallets = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.wallets;
  }, deepEqual);
};

export const useWalletIDs = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.walletIDs.filter((id) => id !== "primary");
  }, deepEqual);
};

export const useCurrentWallet = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.currentWallet;
  }, deepEqual);
};

export const useWalletState = () => {
  return useSelector((state: AppRootState) => {
    return {
      currentWallet: state.wallet.currentWallet,
      locked: state.wallet.locked,
      tip: state.wallet.tip,
      rescanning: state.wallet.rescanning,
      lastSync: state.wallet.lastSync,
      watchOnly: state.wallet.watchOnly,
    };
  }, deepEqual);
};

export const useAccountNames = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.accountNames;
  }, deepEqual);
};

export const useAccountInfo = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.accountInfo;
  }, deepEqual);
};

// export const useWalletAccounts = () => {
//   return useSelector((state: AppRootState) => {
//     return state.wallet.accounts;
//   }, deepEqual);
// };

export const useCurrentAccount = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.currentAccount;
  }, deepEqual);
};

export const useCurrentAccountIndex = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.currentAccountIndex;
  }, deepEqual);
};

export const useWalletBalance = () => {
  return useSelector((state: AppRootState) => {
    const {unconfirmed, lockedUnconfirmed} = state.wallet.balance;
    return {
      unconfirmed,
      lockedUnconfirmed,
      spendable: unconfirmed - lockedUnconfirmed,
    };
  }, deepEqual);
};

export const useInitialized = () => {
  return useSelector((state: AppRootState) => {
    const {
      wallet: {walletIDs},
    } = state;
    return !!walletIDs.length;
  }, deepEqual);
};

export const useReceiveAddress = () => {
  return useSelector((state: AppRootState) => {
    return state.wallet.receiveAddress;
  }, deepEqual);
};
