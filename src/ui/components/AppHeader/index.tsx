import React, {ReactElement, useCallback} from "react";
import ReactTooltip from "react-tooltip";
import ShakeIcon from "../../../static/icons/shake-black.svg";
import ShakeMoveIcon from "../../../static/icons/shake-moves.svg";
import "./app-header.scss";
import Icon from "@src/ui/components/Icon";
import WalletMenu from "@src/ui/components/WalletMenu";
import {useShakeMessage, useShakeMoving} from "@src/ui/ducks/app";
import classNames from "classnames";
import {useInitialized, useWalletState} from "@src/ui/ducks/wallet";
import {useCurrentBlockHeight} from "@src/ui/ducks/node";
import {getExplorerUrl} from "@src/util/explorer";
import {useExplorer} from "@src/ui/ducks/app";

type SyncStatus = {
  tone: "green" | "yellow" | "red";
  text: string;
};

function useSyncStatus(): SyncStatus {
  const initialized = useInitialized();
  const {locked, rescanning, lastSync} = useWalletState();
  const shakeMessage = useShakeMessage();
  const height = useCurrentBlockHeight();

  // The popup fetches the height before it renders, so a missing one means
  // the node did not answer.
  if (height < 0) {
    return {tone: "red", text: "Can't reach the Handshake node."};
  }
  if (!initialized || locked) {
    return {tone: "green", text: "Connected to the Handshake network."};
  }
  if (rescanning) {
    return {tone: "yellow", text: shakeMessage || "Syncing..."};
  }
  if (!lastSync) {
    return {tone: "yellow", text: "Waiting to sync."};
  }
  if (lastSync.failed) {
    return {tone: "red", text: "The last sync failed. It retries every minute."};
  }
  if (lastSync.skipped) {
    return {
      tone: "yellow",
      text: `Synced, but ${lastSync.skipped} transaction(s) could not be read.`,
    };
  }
  return {tone: "green", text: "Synced."};
}

export default function AppHeader(): ReactElement {
  const {rescanning} = useWalletState();
  const shakeMoving = useShakeMoving();
  const currentBlockHeight = useCurrentBlockHeight();
  const explorer = useExplorer();
  const sync = useSyncStatus();

  const handleBlockClick = useCallback(() => {
    if (currentBlockHeight < 0) return;
    window.open(
      getExplorerUrl(explorer, "block", String(currentBlockHeight)),
      "_blank"
    );
  }, [explorer, currentBlockHeight]);

  return (
    <>
      <div className="app-header">
        <div className="app-header__l">
          <Icon
            className={classNames("app-header__shake-icon", {
              "app-header__shake-icon--moving": rescanning || shakeMoving,
            })}
            url={ShakeIcon}
            size={2.5}
          />
          <Icon
            className={classNames("app-header__shake-move-icon", {
              "app-header__shake-move-icon--moving": rescanning || shakeMoving,
            })}
            url={ShakeMoveIcon}
            size={2.625}
          />
        </div>
        <div className="app-header__m">
          <div
            className={classNames(
              "app-header__block-height",
              `app-header__block-height--${sync.tone}`
            )}
            onClick={handleBlockClick}
            data-for="sync-status"
            data-tip
          >
            <div className="app-header__block-height__dot" />
            <div className="app-header__block-height__label">
              Current Block:
            </div>
            <div className="app-header__block-height__value">
              {currentBlockHeight < 0 ? "--" : currentBlockHeight}
            </div>
          </div>
        </div>
        <div className="app-header__r">
          <WalletMenu />
        </div>
      </div>
      <ReactTooltip
        id="sync-status"
        place="bottom"
        type="light"
        getContent={() => sync.text}
      />
    </>
  );
}
