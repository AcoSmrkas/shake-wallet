import React, {ReactElement, useEffect, useState} from "react";
import "./popup.scss";
import Onboarding from "@src/ui/pages/Onboarding";
import {useDispatch} from "react-redux";
import {
  fetchWallets,
  fetchWalletIDs,
  fetchWalletState,
  useInitialized,
  useWalletState,
  useCurrentAccount,
  useCurrentAccountIndex,
  fetchAccountsInfo,
  fetchReceiveAddress,
} from "@src/ui/ducks/wallet";
import {useLedgerConnect} from "@src/ui/ducks/ledger";
import AppHeader from "@src/ui/components/AppHeader";
import Login from "@src/ui/pages/Login";
import {Redirect, Route, Switch} from "react-router";
import ShakeMoveIcon from "@src/static/icons/shake-moves.svg";
import Icon from "@src/ui/components/Icon";
import Home from "@src/ui/pages/Home";
import {fetchLatestBlock} from "@src/ui/ducks/node";
import SendTx from "@src/ui/pages/SendTx";
import ReceiveTx from "@src/ui/pages/ReceiveTx";
import MessageTypes from "@src/util/messageTypes";
import ConfirmTx from "@src/ui/pages/ConfirmTx";
import postMessage from "@src/util/postMessage";
import {useTXQueue} from "@src/ui/ducks/queue";
import {fetchMultiAccountsEnabled, fetchExplorer} from "@src/ui/ducks/app";
import Settings from "@src/ui/pages/Settings";
import DomainPage from "@src/ui/pages/Domain";
import EditRecords from "@src/ui/pages/EditRecords";
import ConfirmLedger from "@src/ui/pages/ConfirmLedger";
import CreateAccount from "@src/ui/pages/CreateAccount";
import AccountInfo from "@src/ui/pages/AccountInfo";
import ConnectRequest, {PendingConnect} from "@src/ui/pages/ConnectRequest";

export default function Popup(): ReactElement {
  const dispatch = useDispatch();
  const initialized = useInitialized();
  const currentAccount = useCurrentAccount();
  const currentAccountIndex = useCurrentAccountIndex();
  const {locked, currentWallet} = useWalletState();
  const queuedTXHashes = useTXQueue();
  const ledgerConnect = useLedgerConnect();
  const [loading, setLoading] = useState(true);
  const [darkTheme, setDarkTheme] = useState(true);
  const [pendingConnect, setPendingConnect] = useState<PendingConnect | null>(null);

  const theme = darkTheme ? "theme--dark" : "theme--default";

  // A site waiting on shake.connect() is answered here once the wallet is
  // unlocked.
  useEffect(() => {
    if (locked) return;
    postMessage({type: MessageTypes.GET_PENDING_CONNECT})
      .then((req: any) => setPendingConnect(req || null))
      .catch(() => setPendingConnect(null));
  }, [locked]);

  useEffect(() => {
    (async () => {
      try {
        postMessage({
          type: MessageTypes.MP_TRACK,
          payload: {
            name: "Screen View",
            data: {
              view: "Home",
            },
          },
        });
        await dispatch(fetchWallets());
        await dispatch(fetchWalletIDs());
        await dispatch(fetchWalletState());
      } catch (e) {
        console.error(e);
      }
      // Separate, so one failure cannot skip the others. The header reads a
      // missing height as "node unreachable", and a node that is down used
      // to leave the explorer and multi-account settings unloaded too.
      try {
        await dispatch(fetchLatestBlock());
      } catch (e) {
        console.error(e);
      }
      try {
        await dispatch(fetchMultiAccountsEnabled());
        await dispatch(fetchExplorer());
      } catch (e) {
        console.error(e);
      }
      setLoading(false);
    })();
  }, []);

  useEffect(() => {
    if (!locked && currentWallet && currentAccount) {
      (async () => {
        await dispatch(fetchAccountsInfo(currentWallet));
        await dispatch(fetchReceiveAddress(currentWallet, currentAccountIndex));
      })();
    }
  }, [currentWallet, currentAccount, currentAccountIndex, locked]);

  useEffect(() => {
    if (!locked && currentWallet) {
      postMessage({type: MessageTypes.CHECK_FOR_RESCAN});
    }
  }, [currentWallet, locked]);

  if (loading) {
    return (
      <div className={`popup__loading ${theme}`}>
        <Icon url={ShakeMoveIcon} size={4} />
        <small>Initializing...</small>
      </div>
    );
  }

  if (initialized && !locked && pendingConnect) {
    return (
      <div className={`popup ${theme}`}>
        <AppHeader />
        <ConnectRequest
          request={pendingConnect}
          onDone={() => setPendingConnect(null)}
        />
      </div>
    );
  }

  if (initialized && !locked && !ledgerConnect && queuedTXHashes.length) {
    return (
      <div className={`popup ${theme}`}>
        <AppHeader />
        <ConfirmTx />
      </div>
    );
  }

  if (initialized && !locked && ledgerConnect) {
    return (
      <div className={`popup ${theme}`}>
        <AppHeader />
        <ConfirmLedger />
      </div>
    );
  }

  if (!initialized) {
    return (
      <div className={`popup ${theme}`}>
        <AppHeader />
        <Onboarding />
      </div>
    );
  }

  if (locked) {
    return (
      <div className={`popup ${theme}`}>
        <AppHeader />
        <Switch>
          <Route path="/onboarding">
            <Onboarding />
          </Route>
          <Route path="/login">
            <Login />
          </Route>
          <Route path="/settings">
            <Settings />
          </Route>
          <Route>
            <Redirect to="/login" />
          </Route>
        </Switch>
      </div>
    );
  }

  return (
    <div className={`popup ${theme}`}>
      <AppHeader />
      <Switch>
        <Route path="/onboarding">
          <Onboarding />
        </Route>
        <Route path="/receive">
          <ReceiveTx />
        </Route>
        <Route path="/send">
          <SendTx />
        </Route>
        <Route path="/create-account">
          <CreateAccount />
        </Route>
        <Route path="/account-info">
          <AccountInfo />
        </Route>
        <Route path="/settings">
          <Settings />
        </Route>
        <Route path="/domains/:name/records">
          <EditRecords />
        </Route>
        <Route path="/domains/:name">
          <DomainPage />
        </Route>
        <Route path="/">
          <Home />
        </Route>
        <Route>
          <Redirect to="/" />
        </Route>
      </Switch>
    </div>
  );
}
