import React, {
  ReactElement,
  ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import {
  RegularView,
  RegularViewContent,
  RegularViewHeader,
} from "@src/ui/components/RegularView";
import {Route, Switch, useHistory} from "react-router";
import {useDispatch} from "react-redux";
import Icon from "@src/ui/components/Icon";
import "./settings.scss";
import Input from "@src/ui/components/Input";
import postMessage from "@src/util/postMessage";
import MessageTypes from "@src/util/messageTypes";
import Button, {ButtonProps, ButtonType} from "@src/ui/components/Button";
import {
  fetchWalletIDs,
  fetchWallets,
  fetchWalletState,
  selectAccount,
  useCurrentWallet,
  useWalletState,
} from "@src/ui/ducks/wallet";
import {setMultiAccountsEnabled, useMultiAccountsEnabled} from "@src/ui/ducks/app";
import Modal from "@src/ui/components/Modal";
import Textarea from "@src/ui/components/Textarea";
import copy from "copy-to-clipboard";
import {fetchDomainNames, useDomainNames} from "@src/ui/ducks/domains";
import SwitchButton from "@src/ui/components/SwitchButton";
import Select from "@src/ui/components/Select";
import {EXPLORERS} from "@src/util/explorer";
import {useExplorer, setExplorer} from "@src/ui/ducks/app";

// The manifest is the version the store and chrome://extensions show;
// package.json was never kept in step with it.
const APP_VERSION = chrome.runtime.getManifest().version;

const AUTO_LOCK_CHOICES = [
  {value: "1", children: "1 minute"},
  {value: "5", children: "5 minutes"},
  {value: "15", children: "15 minutes"},
  {value: "30", children: "30 minutes"},
  {value: "60", children: "1 hour"},
  {value: "240", children: "4 hours"},
];

export default function Settings(): ReactElement {
  const history = useHistory();

  useEffect(() => {
    postMessage({
      type: MessageTypes.MP_TRACK,
      payload: {
        name: "Screen View",
        data: {
          view: "Settings",
        },
      },
    });
  }, []);

  return (
    <RegularView className="settings">
      <Switch>
        <Route path="/settings/general">
          <RegularViewHeader onClose={() => history.push("/")}>
            <Icon
              size={1.25}
              fontAwesome="fa-arrow-left"
              onClick={() => history.goBack()}
            />
            <div className="settings__title">General</div>
          </RegularViewHeader>
        </Route>
        <Route path="/settings/network">
          <RegularViewHeader onClose={() => history.push("/")}>
            <Icon
              size={1.25}
              fontAwesome="fa-arrow-left"
              onClick={() => history.goBack()}
            />
            <div className="settings__title">Network</div>
          </RegularViewHeader>
        </Route>
        <Route path="/settings/wallet">
          <RegularViewHeader onClose={() => history.push("/")}>
            <Icon
              size={1.25}
              fontAwesome="fa-arrow-left"
              onClick={() => history.goBack()}
            />
            <div className="settings__title">Wallet</div>
          </RegularViewHeader>
        </Route>
        <Route path="/settings/security">
          <RegularViewHeader onClose={() => history.push("/")}>
            <Icon
              size={1.25}
              fontAwesome="fa-arrow-left"
              onClick={() => history.goBack()}
            />
            <div className="settings__title">Security</div>
          </RegularViewHeader>
        </Route>
        <Route path="/settings/about">
          <RegularViewHeader onClose={() => history.push("/")}>
            <Icon
              size={1.25}
              fontAwesome="fa-arrow-left"
              onClick={() => history.goBack()}
            />
            <div className="settings__title">About</div>
          </RegularViewHeader>
        </Route>
        <Route path="/settings/sign-message">
          <RegularViewHeader onClose={() => history.push("/")}>
            <Icon
              size={1.25}
              fontAwesome="fa-arrow-left"
              onClick={() => history.goBack()}
            />
            <div className="settings__title">Sign Message</div>
          </RegularViewHeader>
        </Route>
        <Route path="/settings/verify-message">
          <RegularViewHeader onClose={() => history.push("/")}>
            <Icon
              size={1.25}
              fontAwesome="fa-arrow-left"
              onClick={() => history.goBack()}
            />
            <div className="settings__title">Verify Message</div>
          </RegularViewHeader>
        </Route>
        <Route path="/settings">
          <RegularViewHeader onClose={() => history.push("/")}>
            Settings
          </RegularViewHeader>
        </Route>
      </Switch>
      <RegularViewContent>
        <Switch>
          <Route path="/settings/general">
            <GeneralContent />
          </Route>
          <Route path="/settings/network">
            <NetworkContent />
          </Route>
          <Route path="/settings/wallet">
            <WalletContent />
          </Route>
          <Route path="/settings/security">
            <SecurityContent />
          </Route>
          <Route path="/settings/about">
            <SettingGroup name="Version">{APP_VERSION}</SettingGroup>
          </Route>
          <Route path="/settings/sign-message">
            <SignMessageContent />
          </Route>
          <Route path="/settings/verify-message">
            <VerifyMessageContent />
          </Route>
          <Route path="/settings">
            <SettingsSelectContent />
          </Route>
        </Switch>
      </RegularViewContent>
    </RegularView>
  );
}

function GeneralContent(): ReactElement {
  const explorer = useExplorer();
  const multiAccountsEnabled = useMultiAccountsEnabled();
  const dispatch = useDispatch();

  const explorerOptions = EXPLORERS.map((explorerOption) => ({
    value: explorerOption.id,
    children: explorerOption.label,
  }));
  if (explorer && !EXPLORERS.find((e) => e.id === explorer.id)) {
    explorerOptions.push({
      value: "custom",
      children: "Custom",
    });
  }

  const onExplorerChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newId = e.target.value;
    if (newId === "custom") return;
    const newExplorer = EXPLORERS.find((e) => e.id === newId) || EXPLORERS[0];
    await postMessage({
      type: MessageTypes.SET_EXPLORER,
      payload: newExplorer,
    });
    dispatch(setExplorer(newExplorer));
  }, [dispatch]);

  const updateMultiAccountsEnabled = useCallback(
    async (e) => {
      const checked = e.target.checked;
      // persist setting
      await postMessage({
        type: MessageTypes.SET_MULTI_ACCOUNTS_ENABLED,
        payload: checked,
      });
      // update UI
      dispatch(setMultiAccountsEnabled(checked));
      if (!checked) {
        dispatch(selectAccount(0));
      }
    },
    [dispatch]
  );

  return (
    <>
      <SettingGroup
        name="Block Explorer"
        selectProps={{
          value: explorer.id,
          onChange: onExplorerChange,
          options: explorerOptions,
        }}
      >
        <small>Select the block explorer to open names, transactions, addresses, and blocks.</small>
      </SettingGroup>
      <SettingGroup
        name="Enable Multi-Accounts"
        switchBtnProps={{
          update: updateMultiAccountsEnabled,
          active: multiAccountsEnabled,
        }}
      >
        <small>Use more than one account per wallet. Funds in extra accounts only show up in wallets that support multiple accounts.</small>
      </SettingGroup>
    </>
  );
}

function NetworkContent(): ReactElement {
  const [rpcUrl, setRPCUrl] = useState("");
  const [defaultRpcUrl, setDefaultRPCUrl] = useState("");
  const [rpcAPIKey, setAPIKey] = useState("");
  const [defaultRpcAPIKey, setDefaultAPIKey] = useState("");
  const [rpcURLError, setRPCUrlError] = useState("");
  const [rpcAPIKeyError, setRPCApiKeyError] = useState("");
  const [savingUrl, setSavingUrl] = useState(false);
  const [savingAPIKey, setSavingApiKey] = useState(false);

  useEffect(() => {
    (async function onNetworkContentMount() {
      const {apiHost, apiKey} = await postMessage({
        type: MessageTypes.GET_API,
      });
      setDefaultRPCUrl(apiHost);
      setRPCUrl(apiHost);
      setAPIKey(apiKey);
      setDefaultAPIKey(apiKey);
    })();
  }, []);


  const onSaveURL = useCallback(async () => {
    setSavingUrl(true);
    try {
      await postMessage({
        type: MessageTypes.SET_RPC_HOST,
        payload: rpcUrl,
      });
      setDefaultRPCUrl(rpcUrl);
    } catch (e: any) {
      setRPCUrlError(e.message);
    }
    setSavingUrl(false);
  }, [rpcUrl]);

  const onSaveAPIKey = useCallback(async () => {
    setSavingApiKey(true);
    try {
      await postMessage({
        type: MessageTypes.SET_RPC_KEY,
        payload: rpcAPIKey,
      });
      setDefaultAPIKey(rpcAPIKey);
    } catch (e: any) {
      setRPCApiKeyError(e.message);
    }
    setSavingApiKey(false);
  }, [rpcAPIKey]);

  return (
    <>
      <SettingGroup
        name="RPC URL"
        primaryBtnProps={{
          children: "Save",
          onClick: onSaveURL,
          disabled: defaultRpcUrl === rpcUrl || savingUrl,
          loading: savingUrl,
        }}
      >
        <Input
          value={rpcUrl}
          errorMessage={rpcURLError}
          onChange={(e) => setRPCUrl(e.target.value)}
        />
      </SettingGroup>
      <SettingGroup
        name="RPC API Key"
        primaryBtnProps={{
          children: "Save",
          onClick: onSaveAPIKey,
          disabled: defaultRpcAPIKey === rpcAPIKey || savingAPIKey,
          loading: savingAPIKey,
        }}
      >
        <Input
          value={rpcAPIKey}
          errorMessage={rpcAPIKeyError}
          onChange={(e) => setAPIKey(e.target.value)}
        />
      </SettingGroup>
    </>
  );
}

function WalletContent(): ReactElement {
  const {rescanning} = useWalletState();
  const history = useHistory();
  const dispatch = useDispatch();
  const [isShowingResetModal, setShowingResetModal] = useState(false);
  const [resetError, setResetError] = useState("");
  const [resetting, setResetting] = useState(false);
  const [isShowingRemoveModal, setShowingRemoveModal] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [removing, setRemoving] = useState(false);

  const resetWallet = useCallback(async () => {
    setResetting(true);
    setResetError("");
    try {
      await postMessage({type: MessageTypes.RESET_WALLET});
      // Kick off the rescan after the reset returns (doing it inside reset
      // races with the wipe committing). Fire and forget; the home screen
      // shows rescan progress, and gets the new lists and balance at the end.
      postMessage({type: MessageTypes.CHECK_FOR_RESCAN});
      setShowingResetModal(false);
      history.push("/");
    } catch (e: any) {
      setResetError(e.message);
    }
    setResetting(false);
  }, [history]);

  const removeWallet = useCallback(async () => {
    setRemoving(true);
    setRemoveError("");
    try {
      await postMessage({type: MessageTypes.REMOVE_WALLET});
      await dispatch(fetchWallets());
      await dispatch(fetchWalletIDs());
      await dispatch(fetchWalletState());
      setShowingRemoveModal(false);
      history.push("/");
    } catch (e: any) {
      setRemoveError(e.message);
    }
    setRemoving(false);
  }, [dispatch, history]);

  return (
    <>
      {isShowingResetModal && (
        <Modal
          className="confirm-modal reveal-seed"
          onClose={() => !resetting && setShowingResetModal(false)}
        >
          <p>Reset wallet data</p>
          <small>
            This clears the extension's local transaction data and re-syncs from
            the network. Your keys and funds are not affected. Use it if
            balances or domains look wrong or stuck.
          </small>
          {resetError && (
            <small className="error-message">{resetError}</small>
          )}
          <Button
            className="reveal-seed__confirm-button"
            btnType={ButtonType.secondary}
            disabled={resetting}
            onClick={resetWallet}
            small
          >
            {resetting ? "Resetting…" : "Reset Wallet Data"}
          </Button>
        </Modal>
      )}
      <SettingGroup
        name="Reset"
        primaryBtnProps={{
          children: "Reset",
          onClick: () => {
            setResetError("");
            setShowingResetModal(true);
          },
        }}
      >
        <small>Clear local data and re-sync. Fixes stuck balances or domains.</small>
      </SettingGroup>
      {isShowingRemoveModal && (
        <Modal
          className="confirm-modal reveal-seed"
          onClose={() => !removing && setShowingRemoveModal(false)}
        >
          <p>Remove wallet</p>
          <small>
            This deletes the wallet from this extension. Make sure your recovery
            phrase is backed up — you can only restore it by re-importing the
            seed.
          </small>
          {removeError && (
            <small className="error-message">{removeError}</small>
          )}
          <Button
            className="reveal-seed__confirm-button"
            btnType={ButtonType.secondary}
            disabled={removing}
            onClick={removeWallet}
            small
          >
            {removing ? "Removing…" : "Remove Wallet"}
          </Button>
        </Modal>
      )}
      <SettingGroup
        name="Remove Wallet"
        primaryBtnProps={{
          children: "Remove",
          onClick: () => {
            setRemoveError("");
            setShowingRemoveModal(true);
          },
        }}
      >
        <small>
          Delete this wallet from the extension. You can restore it by
          re-importing its recovery phrase.
        </small>
      </SettingGroup>
    </>
  );
}

function SecurityContent(): ReactElement {
  const currentWallet = useCurrentWallet();
  const [isShowingRevealModal, setShowingRevealModal] = useState(false);
  const [password, setPassword] = useState("");
  const [revealError, setRevealError] = useState("");
  const [mnemonic, setMnemonic] = useState("");
  const [optInAnalytics, setOptInAnalytics] = useState(false);
  const [isShowingKeyModal, setShowingKeyModal] = useState(false);
  const [accountKey, setAccountKey] = useState("");
  const [keyError, setKeyError] = useState("");
  const [keyCopied, setKeyCopied] = useState(false);
  const [autoLockMinutes, setAutoLockMinutes] = useState(15);
  const [connectedOrigins, setConnectedOrigins] = useState<string[]>([]);

  useEffect(() => {
    (async function () {
      const optIn = await postMessage({
        type: MessageTypes.GET_ANALYTICS,
      });
      setOptInAnalytics(optIn);
    })();
  }, []);

  const loadConnectedOrigins = useCallback(async () => {
    try {
      const origins: any = await postMessage({
        type: MessageTypes.GET_CONNECTED_ORIGINS,
      });
      setConnectedOrigins(origins || []);
    } catch (e) {
      setConnectedOrigins([]);
    }
  }, []);

  useEffect(() => {
    (async function () {
      try {
        const minutes: any = await postMessage({
          type: MessageTypes.GET_AUTO_LOCK_MINUTES,
        });
        setAutoLockMinutes(minutes);
      } catch (e) {
        console.error(e);
      }
    })();
    loadConnectedOrigins();
  }, [loadConnectedOrigins]);

  const onAutoLockChange = useCallback(
    async (e: React.ChangeEvent<HTMLSelectElement>) => {
      const minutes = Number(e.target.value);
      await postMessage({
        type: MessageTypes.SET_AUTO_LOCK_MINUTES,
        payload: minutes,
      });
      setAutoLockMinutes(minutes);
    },
    []
  );

  const revokeOrigin = useCallback(
    async (origin: string) => {
      await postMessage({
        type: MessageTypes.REVOKE_ORIGIN,
        payload: origin,
      });
      await loadConnectedOrigins();
    },
    [loadConnectedOrigins]
  );

  const updateAnalytics = useCallback(
    async (e) => {
      await postMessage({
        type: MessageTypes.SET_ANALYTICS,
        payload: e.target.checked,
      });
      const optIn = await postMessage({
        type: MessageTypes.GET_ANALYTICS,
      });
      setOptInAnalytics(optIn);
    },
    [optInAnalytics]
  );

  const revealSeed = useCallback(async () => {
    try {
      const mnemonic = await postMessage({
        type: MessageTypes.REVEAL_SEED,
        payload: password,
      });
      setMnemonic(mnemonic);
      setRevealError("");
    } catch (e: any) {
      setRevealError(e.message);
    }
  }, [password]);

  const closeRevealModal = useCallback(() => {
    setMnemonic("");
    setPassword("");
    setRevealError("");
    setShowingRevealModal(false);
  }, []);

  const viewAccountKey = useCallback(async () => {
    try {
      const info: any = await postMessage({
        type: MessageTypes.GET_ACCOUNT_INFO,
        payload: {id: currentWallet},
      });
      setAccountKey(info?.accountKey || "");
      setKeyError(info?.accountKey ? "" : "Account key unavailable.");
    } catch (e: any) {
      setKeyError(e.message);
    }
    setShowingKeyModal(true);
  }, [currentWallet]);

  const copyAccountKey = useCallback(() => {
    if (!accountKey) return;
    copy(accountKey);
    setKeyCopied(true);
  }, [accountKey]);

  const closeKeyModal = useCallback(() => {
    setAccountKey("");
    setKeyError("");
    setKeyCopied(false);
    setShowingKeyModal(false);
  }, []);

  return (
    <>
      {isShowingRevealModal && (
        <Modal className="confirm-modal reveal-seed" onClose={closeRevealModal}>
          {mnemonic ? (
            <>
              <p>Reveal your seed phrase</p>
              <small>
                You need this to restore your wallet if use change browser or
                computer.
              </small>
              <Textarea value={mnemonic} />
              <Button
                className="reveal-seed__confirm-button"
                onClick={closeRevealModal}
                small
              >
                Close
              </Button>
            </>
          ) : (
            <>
              <p>Reveal your seed phrase</p>
              <small>
                You need this to restore your wallet if use change browser or
                computer.
              </small>
              <Input
                type="password"
                className="reveal-seed__password-input"
                label="Enter password to continue"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {revealError && (
                <small className="error-message">{revealError}</small>
              )}
              <Button
                className="reveal-seed__confirm-button"
                disabled={!password}
                onClick={revealSeed}
                small
              >
                Reveal Seedphrase
              </Button>
            </>
          )}
        </Modal>
      )}
      {isShowingKeyModal && (
        <Modal className="confirm-modal reveal-seed" onClose={closeKeyModal}>
          <p>View Account Key</p>
          <small>
            Anyone with this public key has read-only access to this wallet
            account and all its transaction history.
          </small>
          {keyError ? (
            <small className="error-message">{keyError}</small>
          ) : (
            <Textarea value={accountKey} />
          )}
          <Button
            className="reveal-seed__confirm-button"
            disabled={!accountKey}
            onClick={copyAccountKey}
            small
          >
            {keyCopied ? "Copied!" : "Copy Account Key"}
          </Button>
          <Button
            className="reveal-seed__confirm-button"
            onClick={closeKeyModal}
            small
          >
            Close
          </Button>
        </Modal>
      )}
      <SettingGroup
        name="Reveal Seedphrase"
        primaryBtnProps={{
          children: "Reveal",
          onClick: () => setShowingRevealModal(true),
        }}
      >
        <small>Reveal wallet seed phrase.</small>
      </SettingGroup>
      <SettingGroup
        name="View Account Key"
        primaryBtnProps={{
          children: "View",
          onClick: viewAccountKey,
        }}
      >
        <small>View wallet account public key (xpub).</small>
      </SettingGroup>
      <SettingGroup
        name="Auto-Lock"
        selectProps={{
          value: String(autoLockMinutes),
          onChange: onAutoLockChange,
          options: AUTO_LOCK_CHOICES,
        }}
      >
        <small>Lock the wallet after this long without using it.</small>
      </SettingGroup>
      <SettingGroup name="Connected Sites">
        <small>
          {connectedOrigins.length
            ? "Sites that can read your balance, address and names, and ask you to confirm transactions."
            : "No sites are connected."}
        </small>
      </SettingGroup>
      {connectedOrigins.map((origin) => (
        <SettingGroup
          key={origin}
          name={origin}
          secondaryBtnProps={{
            children: "Disconnect",
            onClick: () => revokeOrigin(origin),
          }}
        >
          <></>
        </SettingGroup>
      ))}
      {/* <SettingGroup
        name="Analytics Opt-in"
        switchBtnProps={{
          update: updateAnalytics,
          active: optInAnalytics,
        }}
      >
        <small>Send analytics to Aco to help improve Shake Wallet.</small>
      </SettingGroup> */}
    </>
  );
}

function SignMessageContent(): ReactElement {
  const dispatch = useDispatch();
  const names = useDomainNames(9999);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);

  useEffect(() => {
    dispatch(fetchDomainNames());
  }, []);

  const nameOptions = [
    {value: "", children: "Select a name…"},
    ...names.map((n) => ({value: n, children: n})),
  ];

  const onSign = useCallback(async () => {
    setError("");
    setSignature("");
    setCopied(false);
    try {
      const sig: any = await postMessage({
        type: MessageTypes.SIGN_MESSAGE_WITH_NAME_DIRECT,
        payload: {name, msg: message, password: password || undefined},
      });
      setSignature(sig || "");
      setNeedsPassword(false);
      setPassword("");
    } catch (e: any) {
      // Chrome tears down the background worker when idle, which drops the
      // cached passphrase. Fall back to asking for the password.
      if (!password) setNeedsPassword(true);
      setError(e.message);
    }
  }, [name, message, password]);

  const copySignature = useCallback(() => {
    if (!signature) return;
    copy(signature);
    setCopied(true);
  }, [signature]);

  return (
    <>
      <SettingGroup
        name="Select Name to Sign"
        selectProps={{
          value: name,
          onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
            setName(e.target.value),
          options: nameOptions,
        }}
      >
        <small>Sign a message with the key that owns one of your names.</small>
      </SettingGroup>
      <div className="message-form">
        <Textarea
          label="Message"
          rows={5}
          placeholder="Message to sign"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        {needsPassword && (
          <Input
            label="Password"
            type="password"
            placeholder="Wallet password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
        {error && <small className="error-message">{error}</small>}
        <Button
          disabled={!name || !message || (needsPassword && !password)}
          onClick={onSign}
        >
          Sign Message
        </Button>
        {signature && (
          <>
            <Textarea label="Signature" rows={5} value={signature} readOnly />
            <Button
              btnType={ButtonType.secondary}
              onClick={copySignature}
              small
            >
              {copied ? "Copied!" : "Copy Signature"}
            </Button>
          </>
        )}
      </div>
    </>
  );
}

function VerifyMessageContent(): ReactElement {
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [signature, setSignature] = useState("");
  const [result, setResult] = useState<boolean | null>(null);
  const [error, setError] = useState("");

  const onVerify = useCallback(async () => {
    setError("");
    setResult(null);
    try {
      const valid: any = await postMessage({
        type: MessageTypes.VERIFY_MESSAGE_WITH_NAME,
        payload: {msg: message, signature, name},
      });
      setResult(!!valid);
    } catch (e: any) {
      setError(e.message);
    }
  }, [message, signature, name]);

  return (
    <div className="message-form">
      <Input
        label="Name"
        type="text"
        placeholder="name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Textarea
        label="Message"
        rows={5}
        placeholder="Original message"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      <Textarea
        label="Signature"
        rows={5}
        placeholder="Base64 signature"
        value={signature}
        onChange={(e) => setSignature(e.target.value)}
      />
      {error && <small className="error-message">{error}</small>}
      {result !== null &&
        (result ? (
          <small className="message-form__valid">✓ Signature is valid.</small>
        ) : (
          <small className="error-message">✗ Signature is invalid.</small>
        ))}
      <Button
        disabled={!name || !message || !signature}
        onClick={onVerify}
      >
        Verify Message
      </Button>
    </div>
  );
}

function SettingsSelectContent(): ReactElement {
  const history = useHistory();

  return (
    <>
      <SettingSelectGroup
        name="General"
        description="Explorer selection and features"
        onClick={() => history.push("/settings/general")}
      />
      <SettingSelectGroup
        name="Network"
        description="Edit RPC network"
        onClick={() => history.push("/settings/network")}
      />
      <SettingSelectGroup
        name="Wallet"
        description="Rescan, backup, seed phrase"
        onClick={() => history.push("/settings/wallet")}
      />
      <SettingSelectGroup
        name="Security &amp; Privacy"
        description="Privacy settings and wallet seed phrase"
        onClick={() => history.push("/settings/security")}
      />
      <SettingSelectGroup
        name="Sign Message"
        description="Sign a message with one of your names"
        onClick={() => history.push("/settings/sign-message")}
      />
      <SettingSelectGroup
        name="Verify Message"
        description="Verify a signed message"
        onClick={() => history.push("/settings/verify-message")}
      />
      <SettingSelectGroup
        name="About"
        description="Version and general info"
        onClick={() => history.push("/settings/about")}
      />
    </>
  );
}

type SelectGroupProps = {
  name: string;
  description: string;
  onClick: () => void;
  hover?: boolean;
};

function SettingSelectGroup(props: SelectGroupProps) {
  return (
    <div
      className="setting-group  setting-group--clickable"
      onClick={props.onClick}
    >
      <div className="setting-group__l">
        <div className="setting-group__title">{props.name}</div>
        <div className="setting-group__description">{props.description}</div>
      </div>
      <Icon fontAwesome="fa-chevron-right" size={1} />
    </div>
  );
}

type GroupProps = {
  name: string;
  children: ReactNode;
  primaryBtnProps?: ButtonProps;
  secondaryBtnProps?: ButtonProps;
  switchBtnProps?: {
    update: (e: any) => Promise<void>;
    active: boolean;
  };
  selectProps?: {
    value: string;
    onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
    options: Array<{value: string; children: string}>;
  };
};

function SettingGroup(props: GroupProps) {
  return (
    <div className="setting-group">
      <div className="setting-group__l">
        <div className="setting-group__title">{props.name}</div>
        <div className="setting-group__row">
          <div className="setting-group__children">{props.children}</div>
          <div className="setting-group__actions">
            {props.switchBtnProps && (
              <SwitchButton
                className="setting-group__toggle"
                onChange={props.switchBtnProps.update}
                checked={props.switchBtnProps.active}
              />
            )}
            {props.secondaryBtnProps && (
              <Button
                btnType={ButtonType.secondary}
                {...props.secondaryBtnProps}
              >
                {props.secondaryBtnProps.children}
              </Button>
            )}
            {props.primaryBtnProps && (
              <Button btnType={ButtonType.primary} {...props.primaryBtnProps}>
                {props.primaryBtnProps.children}
              </Button>
            )}
            {props.selectProps && (
              <Select
                value={props.selectProps.value}
                onChange={props.selectProps.onChange}
                options={props.selectProps.options}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
