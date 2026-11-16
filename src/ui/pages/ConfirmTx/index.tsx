import React, {ReactElement, useCallback, useEffect, useState} from "react";
import {useDispatch} from "react-redux";
import {useQueuedTXByHash, useTXQueue} from "@src/ui/ducks/queue";
import Button, {ButtonType} from "@src/ui/components/Button";
import {
  canRebuildTx,
  getTXAction,
  getTXCovenants,
  getTXRecipients,
  getTXRecords,
  getTXSpendableDelta,
  getTXTransferRecipients,
  getTXValue,
  isOwnedOutput,
  TXRecipient,
} from "@src/util/transaction";
import {fetchPendingTransactions, SignMessageRequest, Transaction, TxOutput} from "@src/ui/ducks/transactions";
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
  const canEdit = !!pendingTx && canRebuildTx(pendingTx);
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
        payload: {hash: txJSON.hash},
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
      payload: {hash: txJSON.hash},
    });
  }, []);

  if (isUpdating && canEdit) {
    return (
      <UpdateTx hash={pendingTx.hash} onCancel={() => setUpdating(false)} />
    );
  }

  if (pendingTx.method) {
    return (
      <RegularView className="confirm-tx">
        <RegularViewHeader>Signature Request</RegularViewHeader>
        <RegularViewContent>
          {pendingTx.origin && <RequestOrigin origin={pendingTx.origin} />}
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
      <RegularViewHeader
        onClose={canEdit ? () => setUpdating(true) : undefined}
        actionText={canEdit ? "Edit" : undefined}
      >
        {actionToTitle[action] || "Send Raw Transaction"}
      </RegularViewHeader>
      <RegularViewContent>
        {pendingTx.origin && <RequestOrigin origin={pendingTx.origin} />}
        <ConfirmContent hash={pendingTXHashes[currentIndex]} />
        <TxExtras hash={pendingTXHashes[currentIndex]} />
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

function RequestOrigin(props: {origin: string}): ReactElement {
  return (
    <div className="confirm-tx__origin">
      Requested by <b>{props.origin}</b>
    </div>
  );
}

// Net change to the wallet's spendable balance: what it spends minus what
// comes back to it as spendable coins. Payments to other wallets, extra
// outputs and the fee all reduce it, whatever the TX's action is, so nothing
// leaving the wallet can hide behind a covenant that "has no value".
function NetTotal(props: {hash: string}): ReactElement {
  const pendingTx = useQueuedTXByHash(props.hash);

  if (pendingTx.method) return <></>;

  const delta = getTXSpendableDelta(pendingTx);

  return (
    <div className="confirm-tx__total-group">
      <div className="confirm-tx__total-group__label">Net Total:</div>
      <div className="confirm-tx__total-group__amount">
        {delta === null
          ? "Unknown"
          : `${formatNumber(fromDollaryDoos(delta, 6))} HNS`}
      </div>
    </div>
  );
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
  const covenants = getTXCovenants(pendingTx);
  const recipients = getTXRecipients(pendingTx);
  const raw = getTXRecords(pendingTx);
  const names = useNames(covenants.map(c => c.nameHash));
  // Every name the TX touches, not just the first: a batch reveal or redeem
  // otherwise looks like it only acts on one name.
  const name = uniq(covenants.map(c => nameLabel(names, c.nameHash))).join(", ");

  if (pendingTx.method) return <></>;

  switch (action) {
    case "SEND":
      return (
        <>
          {recipients.length === 1 && (
            <>
              <Input
                label="Recipient Address"
                value={recipients[0].address}
                spellCheck={false}
                disabled
              />
              <Input
                label="Amount"
                value={fromDollaryDoos(recipients[0].value, 6)}
                disabled
              />
            </>
          )}
          {recipients.length > 1 && (
            <>
              <RecipientList
                label={`Recipients (${recipients.length})`}
                recipients={recipients}
              />
              <Input
                label="Total Sent"
                value={fromDollaryDoos(sumValues(recipients), 6)}
                disabled
              />
            </>
          )}
          {recipients.length === 0 && (
            <Input
              label="Recipient Address"
              value="This wallet (every output comes back to you)"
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
    case "BID":
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          <Input
            label="Bid Amount"
            value={
              bidKnown(pendingTx.bid)
                ? Number(pendingTx.bid)
                : fromDollaryDoos(Math.abs(value), 6)
            }
            disabled
          />
          <Input
            label="Blind Amount"
            value={
              bidKnown(pendingTx.bid)
                ? +fromDollaryDoos(Math.abs(value), 6) - Number(pendingTx.bid)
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
      // The FINALIZE outputs carry the new owners' addresses. Surface every
      // one so the user can verify the destination before this irreversible
      // step.
      const finalizeOutputs = pendingTx.outputs.filter(
        (o: any) => o.covenant.action === "FINALIZE"
      );
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          {finalizeOutputs.length === 1 && (
            <Input
              label="New Owner Address"
              value={finalizeOutputs[0].address}
              spellCheck={false}
              disabled
            />
          )}
          {finalizeOutputs.length > 1 && (
            <Textarea
              label="New Owner Addresses"
              value={finalizeOutputs
                .map((o: any) => `${nameLabel(names, o.covenant.items[0])}: ${o.address}`)
                .join("\n")}
              rows={Math.min(finalizeOutputs.length * 2, 8)}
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
      const transfers = getTXTransferRecipients(pendingTx).map(t => {
        let address = "";
        try {
          address = Address.fromHash(
            Buffer.from(t.hash, "hex"),
            t.version
          ).toString(Network.get(networkType));
        } catch (e) {
          address = `(unreadable address, version ${t.version}, hash ${t.hash})`;
        }
        return {nameHash: t.nameHash, address};
      });
      return (
        <>
          <Input label="TLD" value={name} spellCheck={false} disabled />
          {transfers.length === 1 ? (
            <Input
              label="Recipient Address"
              value={transfers[0].address}
              spellCheck={false}
              disabled
            />
          ) : (
            <Textarea
              label="Recipient Addresses"
              value={transfers
                .map(t => `${nameLabel(names, t.nameHash)}: ${t.address}`)
                .join("\n")}
              rows={Math.min(transfers.length * 2, 8)}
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

// The queue entry records the bid (in HNS) next to the tx. A bid of 0 is a
// real bid, so test for presence rather than truthiness.
function bidKnown(bid: any): boolean {
  return bid !== undefined && bid !== null && bid !== "" && !isNaN(Number(bid));
}

function uniq(list: string[]): string[] {
  return list.filter((item, i) => list.indexOf(item) === i);
}

function sumValues(list: {value: number}[]): number {
  return list.reduce((sum, item) => sum + item.value, 0);
}

// Looks up the names for a set of name hashes. The background only returns
// a name that hashes back to the requested hash, so a missing entry means
// the name could not be verified.
function useNames(hashes: string[]): {[hash: string]: string | null} {
  const [names, setNames] = useState<{[hash: string]: string | null}>({});
  const key = uniq(hashes.filter(Boolean)).join(",");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const out: {[hash: string]: string | null} = {};
      for (const hash of key ? key.split(",") : []) {
        try {
          const {result} = await postMessage({
            type: MessageTypes.GET_NAME_BY_HASH,
            payload: hash,
          });
          out[hash] = typeof result === "string" ? toUnicode(result) : null;
        } catch (e) {
          out[hash] = null;
        }
      }
      if (!cancelled) setNames(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [key]);

  return names;
}

function nameLabel(names: {[hash: string]: string | null}, hash: string): string {
  if (!(hash in names)) return "";
  return names[hash] || `unverified name (hash ${hash.slice(0, 16)}...)`;
}

function RecipientList(props: {
  label: string;
  recipients: TXRecipient[];
}): ReactElement {
  const lines = props.recipients.map(r => {
    const prefix = r.action !== "NONE" ? `${r.action} ` : "";
    return `${prefix}${fromDollaryDoos(r.value, 6)} HNS to ${r.address}`;
  });

  return (
    <Textarea
      label={props.label}
      value={lines.join("\n")}
      rows={Math.min(lines.length * 2, 10)}
      spellCheck={false}
      disabled
    />
  );
}

// What the per-action fields above do not cover: every output paying
// another wallet that is not the action's expected destination, and, when a
// TX mixes covenant types or has one this screen has no fields for, each
// covenant output with its name and what it does (transfer destination,
// records), since the fields above only describe the first covenant type.
function TxExtras(props: {hash: string}): ReactElement {
  const pendingTx = useQueuedTXByHash(props.hash);
  const action = pendingTx && getTXAction(pendingTx);
  const covenants = pendingTx ? getTXCovenants(pendingTx) : [];
  const names = useNames(covenants.map(c => c.nameHash));

  if (!pendingTx || pendingTx.method) return <></>;

  const showActions = covenants.length > 0 && (
    uniq(covenants.map(c => c.action)).length > 1 || !actionToTitle[action]
  );

  // A SEND lists all its recipients itself. A finalize to a new owner is
  // already shown with its address (New Owner Address, or its Name Actions
  // line). Every other output leaving the wallet stays in this list even if
  // Name Actions mentions it, since that box can be long and scroll.
  const others = action === "SEND"
    ? []
    : getTXRecipients(pendingTx).filter(r =>
      !(r.action === "FINALIZE" && (action === "FINALIZE" || showActions))
    );

  // One line per covenant output, not deduplicated: two bids on the same
  // name are two lockups.
  const actionLines = showActions
    ? pendingTx.outputs
      .filter(o => o.covenant.action !== "NONE")
      .map(o => describeCovenantOutput(o, names))
    : [];

  return (
    <>
      {!!actionLines.length && (
        <Textarea
          label="Name Actions"
          value={actionLines.join("\n")}
          rows={Math.min(actionLines.join("\n").split("\n").length + actionLines.length, 12)}
          spellCheck={false}
          disabled
        />
      )}
      {!!others.length && (
        <RecipientList
          label={`Also Pays Other Addresses (${others.length})`}
          recipients={others}
        />
      )}
    </>
  );
}

function describeCovenantOutput(
  output: TxOutput,
  names: {[hash: string]: string | null},
): string {
  const {action, items} = output.covenant;
  const amount = output.value ? ` ${fromDollaryDoos(output.value, 6)} HNS` : "";
  const away = isOwnedOutput(output) ? "" : ` (pays ${output.address})`;
  const label = `${action} ${nameLabel(names, items[0] || "")}${amount}${action === "FINALIZE" ? "" : away}`;

  switch (action) {
    case "TRANSFER": {
      let address = "";
      try {
        address = Address.fromHash(
          Buffer.from(items[3] || "", "hex"),
          parseInt(items[2] || "", 16) || 0
        ).toString(Network.get(networkType));
      } catch (e) {
        address = `(unreadable address, hash ${items[3]})`;
      }
      return `${label} to ${address}`;
    }
    case "FINALIZE":
      return `${label} to ${output.address}`;
    case "REGISTER":
    case "UPDATE": {
      const raw = items[2] || "";
      if (!raw) return `${label}: no record data, records unchanged`;
      try {
        const records = decodeRecords(raw);
        const bind = toBIND(records);
        return bind.length
          ? `${label} records:\n${bind.map(r => `  ${r}`).join("\n")}`
          : `${label}: removes all records`;
      } catch (e) {
        return `${label} raw data: ${raw.slice(0, 64)}${raw.length > 64 ? "..." : ""}`;
      }
    }
    default:
      return label;
  }
}
