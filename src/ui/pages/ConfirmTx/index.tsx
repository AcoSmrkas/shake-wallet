import React, {ReactElement, useCallback, useEffect, useState} from "react";
import {useDispatch} from "react-redux";
import {useQueuedTXByHash, useTXQueue} from "@src/ui/ducks/queue";
import Button, {ButtonType} from "@src/ui/components/Button";
import {getTXAction, getTXNameHash, getTXRecipient, getTXRecords, getTXTransferRecipient, getTXValue} from "@src/util/transaction";
import {fetchPendingTransactions, SignMessageRequest, Transaction} from "@src/ui/ducks/transactions";
import Input from "@src/ui/components/Input";
import {formatNumber, fromDollaryDoos} from "@src/util/number";
import postMessage from "@src/util/postMessage";
import MessageTypes from "@src/util/messageTypes";
import {ellipsify} from "@src/util/address";
import {toUnicode} from "@src/util/name";
import Textarea from "@src/ui/components/Textarea";
import {decodeRecords, toBIND} from "@src/util/records";
import ErrorMessage from "@src/ui/components/ErrorMessage";
import {getExplorerUrl} from "@src/util/explorer";
import {useExplorer} from "@src/ui/ducks/app";
import {
  RegularView,
  RegularViewContent,
  RegularViewFooter,
  RegularViewHeader,
} from "@src/ui/components/RegularView";
import UpdateTx from "@src/ui/pages/UpdateTx";
import {useHistory} from "react-router";
import "./confirm-tx.scss";

const {Resource} = require("hsd/lib/dns/resource");
const Address = require("hsd/lib/primitives/address");
const Network = require("hsd/lib/protocol/network");
const networkType = process.env.NETWORK_TYPE || "main";

const actionToTitle: {
  [k: string]: string;
} = {
  SEND: "Confirm Send",
  OPEN: "Confirm Open",
  BID: "Confirm Bid",
  REVEAL: "Confirm Reveal",
  REDEEM: "Confirm Redeem",
  REGISTER: "Confirm Register",
  UPDATE: "Confirm Update",
  RENEW: "Confirm Renewal",
  TRANSFER: "Confirm Transfer",
  FINALIZE: "Confirm Finalize"
};

export default function ConfirmTx(): ReactElement {
  const pendingTXHashes = useTXQueue();
  const [currentIndex, setCurrentIndex] = useState(0);
  const pendingTx = useQueuedTXByHash(pendingTXHashes[currentIndex]);
  const action = getTXAction(pendingTx);
  const [isUpdating, setUpdating] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const dispatch = useDispatch();
  const history = useHistory();

  useEffect(() => {
    postMessage({
      type: MessageTypes.MP_TRACK,
      payload: {
        name: "Screen View",
        data: {
          view: "Confirm Transaction",
        },
      },
    });
  }, []);

  const submitTx = useCallback(async (txJSON: Transaction|SignMessageRequest) => {
    setConfirming(true);

    try {
      await postMessage({
        type: MessageTypes.SUBMIT_TX,
        payload: {txJSON},
      });
      await dispatch(fetchPendingTransactions());

      // Return to the main screen rather than the page the tx was started
      // from, which cannot reflect the tx until it confirms.
      history.push("/");
    } catch (e: any) {
      setErrorMessage(e.message);
    }

    setConfirming(false);
  }, [history]);

  const removeTx = useCallback((txJSON: Transaction|SignMessageRequest) => {
    return postMessage({
      type: MessageTypes.REJECT_TX,
      payload: txJSON,
    });
  }, []);

  if (isUpdating) {
    return (
      <UpdateTx hash={pendingTx.hash} onCancel={() => setUpdating(false)} />
    );
  }

  if (pendingTx.method) {
    return (
      <RegularView className="confirm-tx">
        <RegularViewHeader>Signature Request</RegularViewHeader>
        <RegularViewContent>
          {
            pendingTx.data.address && (
              <Input
                label="Address"
                value={pendingTx.data.address}
                spellCheck={false}
                disabled
              />
            )
          }
          {
            pendingTx.data.name && (
              <Input
                label="Name"
                value={pendingTx.data.name}
                spellCheck={false}
                disabled
              />
            )
          }
          <Textarea
            label="Message"
            value={pendingTx.data.message}
            spellCheck={false}
            disabled
          />
        </RegularViewContent>
        { errorMessage && <small className="error-message">{errorMessage}</small> }
        <RegularViewFooter>
          <Button
            btnType={ButtonType.secondary}
            onClick={() => removeTx(pendingTx)}
          >
            Reject
          </Button>
          <Button
            onClick={() => submitTx(pendingTx)}
            disabled={confirming}
            loading={confirming}
          >
            Confirm
          </Button>
        </RegularViewFooter>
      </RegularView>
    );
  }

  return (
    <RegularView className="confirm-tx">
      <RegularViewHeader onClose={() => setUpdating(true)} actionText="Edit">
        {actionToTitle[action] || "Send Raw Transaction"}
      </RegularViewHeader>
      <RegularViewContent>
        <ConfirmContent hash={pendingTXHashes[currentIndex]} />
        <TxDetail hash={pendingTXHashes[currentIndex]} />
        <NetTotal hash={pendingTXHashes[currentIndex]} />
      </RegularViewContent>

      {errorMessage && <ErrorMessage>{errorMessage}</ErrorMessage>}

      <RegularViewFooter>
        <Button
          btnType={ButtonType.secondary}
          onClick={() => removeTx(pendingTx)}
        >
          Reject
        </Button>
        <Button
          onClick={() => submitTx(pendingTx)}
          disabled={confirming}
          loading={confirming}
        >
          Confirm
        </Button>
      </RegularViewFooter>
    </RegularView>
  );
}

function NetTotal(props: {hash: string}): ReactElement {
  const pendingTx = useQueuedTXByHash(props.hash);
  const value = getTXValue(pendingTx);
  const action = getTXAction(pendingTx);

  if (pendingTx.method) return <></>;

  switch (action) {
    case "REVEAL":
    case "REDEEM":
    case "REGISTER":
      return (
        <div className="confirm-tx__total-group">
          <div className="confirm-tx__total-group__label">Net Total:</div>
          <div className="confirm-tx__total-group__amount">
            {formatNumber(fromDollaryDoos(Math.abs(value) - pendingTx.fee, 6))}{" "}
            HNS
          </div>
        </div>
      );
    case "BID":
    case "OPEN":
    case "UPDATE":
    case "RENEW":
    case "SEND":
    default:
      return (
        <div className="confirm-tx__total-group">
          <div className="confirm-tx__total-group__label">Net Total:</div>
          <div className="confirm-tx__total-group__amount">
            {formatNumber(fromDollaryDoos(-Math.abs(value) - pendingTx.fee, 6))}{" "}
            HNS
          </div>
        </div>
      );
  }
}

function TxDetail(props: {hash: string}): ReactElement {
  const pendingTx = useQueuedTXByHash(props.hash);
  const action = getTXAction(pendingTx);
  const [isViewingDetail, setViewDetail] = useState(false);
  const explorer = useExplorer();

  if (pendingTx.method) return <></>;

  return !actionToTitle[action] || isViewingDetail
    ? (
      <>
        <div className="confirm-tx__detail-group">
          <div className="confirm-tx__inputs-group">
            <div className="confirm-tx__inputs-group__title">Inputs</div>
            {pendingTx.inputs.map(input => {
              if (!input.coin) return null;
              return (
                <>
                <div className="confirm-tx__input-group">
                  <div className="confirm-tx__input-group__top">
                    {
                      input.coin.covenant.action !== "NONE" && (
                        <div className="confirm-tx__input-group__action">
                          {input.coin.covenant.action}
                        </div>
                      )
                    }
                    <a
                      className="confirm-tx__input-group__address"
                      href={getExplorerUrl(explorer, "address", input.coin.address)}
                      target="_blank"
                    >
                      {ellipsify(input.coin.address)}
                    </a>
                  </div>
                  <div className="confirm-tx__input-group__value">
                    {fromDollaryDoos(input.coin.value, 6)} HNS
                  </div>
                </div>
                <div className="confirm-tx__input-group__value">
                  {fromDollaryDoos(input.coin.value, 6)} HNS
                </div>
              </>
            );
          })}
        </div>
        <div className="confirm-tx__outputs-group">
          <div className="confirm-tx__outputs-group__title">Outputs</div>
          {pendingTx.outputs.map((output) => {
            return (
              <div className="confirm-tx__output-group">
                <div className="confirm-tx__output-group__top">
                  {output.covenant.action !== "NONE" && (
                    <div className="confirm-tx__output-group__action">
                      {output.covenant.action}
                    </div>
                  )}
                  <a
                    className="confirm-tx__output-group__address"
                    href={getExplorerUrl(explorer, "address", output.address)}
                    target="_blank"
                  >
                    {ellipsify(output.address)}
                  </a>
                </div>
                <div className="confirm-tx__output-group__value">
                  {fromDollaryDoos(output.value, 6)} HNS
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {actionToTitle[action] && (
        <div
          className="confirm-tx__expand-toggle"
          onClick={() => setViewDetail(false)}
        >
          Collapse Detail
        </div>
      )}
    </>
  ) : (
    <div
      className="confirm-tx__expand-toggle"
      onClick={() => setViewDetail(true)}
    >
      Expand Detail
    </div>
  );
}

function ConfirmContent(props: {hash: string}): ReactElement {
  const pendingTx = useQueuedTXByHash(props.hash);
  const value = getTXValue(pendingTx);
  const action = getTXAction(pendingTx);
  const nameHash = getTXNameHash(pendingTx);
  const recipientAddress = getTXRecipient(pendingTx);
  const raw = getTXRecords(pendingTx);
  const [name, setName] = useState("");

  useEffect(() => {
    (async () => {
      const {result} = await postMessage({
        type: MessageTypes.GET_NAME_BY_HASH,
        payload: nameHash,
      });

      setName(toUnicode(result));
    })();
  }, [nameHash]);

  if (pendingTx.method) return <></>;

  switch (action) {
    case "SEND":
      return (
        <>
          <Input
            label="Recipient Address"
            value={recipientAddress}
            spellCheck={false}
            disabled
          />
          <Input
            label="Net Amount"
            value={fromDollaryDoos(Math.abs(value), 6)}
            disabled
          />
          <Input
            label="Estimated Fee"
            value={fromDollaryDoos(pendingTx.fee, 6)}
            disabled
          />
        </>
      );
    case "BID":
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          <Input
            label="Bid Amount"
            value={pendingTx.bid || fromDollaryDoos(Math.abs(value), 6)}
            disabled
          />
          <Input
            label="Blind Amount"
            value={
              pendingTx.bid
                ? +fromDollaryDoos(Math.abs(value), 6) - pendingTx.bid
                : 0
            }
            disabled
          />
          <Input
            label="Estimated Fee"
            value={fromDollaryDoos(pendingTx.fee, 6)}
            disabled
          />
        </>
      );
    case "REVEAL":
    case "REDEEM":
    case "OPEN":
    case "RENEW":
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          <Input
            label="Estimated Fee"
            value={fromDollaryDoos(pendingTx.fee, 6)}
            disabled
          />
        </>
      );
    case "FINALIZE": {
      // The FINALIZE output carries the new owner's address — surface it so the
      // user can verify the destination before this irreversible step.
      const finalizeOutput = pendingTx.outputs.find(
        (o: any) => o.covenant.action === "FINALIZE"
      );
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          {finalizeOutput && (
            <Input
              label="New Owner Address"
              value={finalizeOutput.address}
              spellCheck={false}
              disabled
            />
          )}
          <Input
            label="Estimated Fee"
            value={fromDollaryDoos(pendingTx.fee, 6)}
            disabled
          />
        </>
      );
    }
    case "TRANSFER": {
      const recipient = getTXTransferRecipient(pendingTx);
      let recipientAddr = "";
      try {
        if (recipient) {
          recipientAddr = Address.fromHash(
            Buffer.from(recipient.hash, "hex"),
            recipient.version
          ).toString(Network.get(networkType));
        }
      } catch (e) {
        recipientAddr = "";
      }
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          <Input
            label="Recipient Address"
            value={recipientAddr}
            spellCheck={false}
            disabled
          />
          <Input
            label="Estimated Fee"
            value={fromDollaryDoos(pendingTx.fee, 6)}
            disabled
          />
        </>
      );
    }
    case "REGISTER":
    case "UPDATE":
      let records: any[] = [];
      let bindFormattedRecords: string[] = [];
      let unreadable = false;
      try {
        // Strict: hsd's own decoder stops quietly at a record type it doesn't
        // know, which would show fewer records than the transaction sets.
        records = decodeRecords(raw);
        bindFormattedRecords = toBIND(records);
      } catch (e) {
        unreadable = true;
        // Custom/raw resource data — not a standard HSD resource
        bindFormattedRecords = [`(raw hex: ${raw.slice(0, 64)}${raw.length > 64 ? '...' : ''})`];
      }
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          <Input
            label="Estimated Fee"
            value={fromDollaryDoos(pendingTx.fee, 6)}
            disabled
          />
          {!!bindFormattedRecords.length && (
            <Textarea
              label="Records"
              value={bindFormattedRecords.join("\n")}
              rows={bindFormattedRecords.length}
              disabled
            />
          )}
          {/* An UPDATE with no data at all (a transfer cancel, for one)
              leaves the records alone; hsd only replaces them when the data
              is non-empty. An empty set ("00") removes them. */}
          {action === "UPDATE" && !unreadable && !records.length && (
            <Input
              label="Records"
              value={
                raw
                  ? "None. This removes all records from the name."
                  : "Unchanged. This transaction doesn't touch the records."
              }
              disabled
            />
          )}
        </>
      );
    default:
      return <></>;
  }
}
