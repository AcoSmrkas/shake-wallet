import {applyMiddleware, combineReducers, createStore, Middleware} from "redux";
import {createLogger} from "redux-logger";
import thunk from "redux-thunk";
import app from "@src/ui/ducks/app";
import wallet from "@src/ui/ducks/wallet";
import ledger from "@src/ui/ducks/ledger";
import node from "@src/ui/ducks/node";
import transactions from "@src/ui/ducks/transactions";
import domains from "@src/ui/ducks/domains";
import queue from "@src/ui/ducks/queue";
import {setShownWallet} from "@src/util/postMessage";

const rootReducer = combineReducers({
  app,
  wallet,
  ledger,
  node,
  transactions,
  domains,
  queue,
});

export type AppRootState = ReturnType<typeof rootReducer>;

// Lists say whose they are. One that arrives after a switch is another wallet's.
const ignoreOtherWallets: Middleware = ({getState}) => (next) => (action) => {
  const walletId = action.meta?.walletId;
  if (walletId && walletId !== getState().wallet.currentWallet) return;
  return next(action);
};

export default function configureAppStore() {
  const store = createStore(
    rootReducer,
    process.env.NODE_ENV !== 'production'
      ? applyMiddleware(thunk, ignoreOtherWallets, createLogger({
        collapsed: (getState, action = {}) => [''].includes(action.type),
      }))
      : applyMiddleware(thunk, ignoreOtherWallets),
  );

  setShownWallet(() => store.getState().wallet.currentWallet);

  return store;
}
