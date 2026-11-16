import React, {ReactElement, useCallback, useEffect, useState} from "react";
import moment from "moment";
import {
  fetchPendingTransactions,
  useTXByHash,
  useTXFetching,
  useTXOffset,
  useTXOrder,
} from "@src/ui/ducks/transactions";
import Icon from "@src/ui/components/Icon";
import "./transactions.scss";
import {formatNumber, fromDollaryDoos} from "@src/util/number";
import classNames from "classnames";
import Name from "@src/ui/components/Name";
import {
  getTXAction,
  getTXNameHashes,
  getTXValue,
} from "@src/util/transaction";
import {useDispatch} from "react-redux";
import {fetchTXQueue} from "@src/ui/ducks/queue";
import postMessage from "@src/util/postMessage";
import MessageTypes from "@src/util/messageTypes";
import {Loader} from "@src/ui/components/Loader";
import Button, {ButtonType} from "@src/ui/components/Button";
import RepairBidModal from "@src/ui/components/RepairBidModal";
import {getExplorerUrl} from "@src/util/explorer";
import {useExplorer} from "@src/ui/ducks/app";

export default function Transactions(): ReactElement {
  const order = useTXOrder();
  const fetching = useTXFetching();
  const offset = useTXOffset();
  const dispatch = useDispatch();

  useEffect(() => {
    (async () => {
      dispatch(fetchTXQueue());
      dispatch(fetchPendingTransactions());
    })();
  }, []);

  return (
    <div className="transactions">
      {/*{pending.map(txHash => <TransactionRow key={txHash} hash={txHash} />)}*/}
      {order.slice(0, offset).map((txHash) => (
        <TransactionRow key={txHash} hash={txHash} />
      ))}
      {!order.length && !fetching && (
        <div className="transactions__empty">No transactions</div>
      )}
      {fetching && <Loader size={3} />}
    </div>
  );
}

const ActionToText: {[actionType: string]: string} = {
  RENEW: "Renewed Domain",
  TRANSFER: "Transferred Domain",
  FINALIZE: "Finalized Domain",
  OPEN: "Opened Auction",
  BID: "Placed Bid",
  REVEAL: "Revealed Bid",
  REGISTER: "Registered Domain",
  REDEEM: "Redeemed Bid",
  SEND: "Sent HNS",
  RECEIVE: "Received HNS",
  UPDATE: "Updated Record"
};

// Used when one transaction carries several name covenants — a batch
// finalize of three names reads "Finalized Domains pulse, erg, mew".
const ActionToTextPlural: {[actionType: string]: string} = {
  RENEW: "Renewed Domains",
  TRANSFER: "Transferred Domains",
  FINALIZE: "Finalized Domains",
  OPEN: "Opened Auctions",
  BID: "Placed Bids",
  REVEAL: "Revealed Bids",
  REGISTER: "Registered Domains",
  REDEEM: "Redeemed Bids",
  UPDATE: "Updated Records",
};

const ActionToFA: {[actionType: string]: string} = {
  RENEW: "fa-undo",
  TRANSFER: "fa-exchange-alt",
  FINALIZE: "fa-receipt",
  OPEN: "fa-door-open",
  BID: "fa-gavel",
  REVEAL: "fa-eye",
  REGISTER: "fa-cash-register",
  REDEEM: "fa-coins",
  SEND: "fa-arrow-right",
  RECEIVE: "fa-arrow-left",
  UPDATE: "fa-feather-alt"
};

const MAX_NAMES_PER_ROW = 3;

// Roughly how many characters of name fit beside the label on one row at the
// 357px popup width. Measured against a render of the real styles, not
// guessed: the names get ~108px, lowercase averages ~7.5px per character at
// .875rem, and each ", " separator costs ~6px. Three short names
// ("pulse, erg, mew", 11 chars) land with room to spare, while 14 characters
// over two names already overflows once the separator is paid for. Anything
// past the budget goes into the +N instead of being truncated into
// uselessness: one name in full beats "a…, a…, t…", which says nothing.
const NAME_CHAR_BUDGET = 12;

// Pick as many names as will read, always at least one. The first is shown
// whatever its length — ellipsised if it has to be, since a long prefix is
// still informative — and each further name has to fit what is left.
function pickNames(names: string[]): {shown: string[]; hidden: number} {
  const shown: string[] = [];
  let budget = NAME_CHAR_BUDGET;

  for (const name of names) {
    if (shown.length >= MAX_NAMES_PER_ROW) break;
    if (shown.length && name.length > budget) break;

    shown.push(name);
    budget -= name.length;
  }

  return {shown, hidden: names.length - shown.length};
}

export const TransactionRow = (props: {hash: string}): ReactElement => {
  const {hash} = props;
  const [showRepairModal, setRepairModal] = useState(false);
  const explorer = useExplorer();
  const tx = useTXByHash(hash);
  const value = getTXValue(tx!);
  const action = getTXAction(tx!);
  const nameHashes = getTXNameHashes(tx!);
  const pending = !tx!.height || tx!.height < 0;

  // Resolved here rather than inside each <Name> so the row can decide how
  // many will actually fit before rendering any of them. <Name> takes the
  // resolved string and skips its own lookup, so this is the same number of
  // GET_NAME_BY_HASH calls as before, and they are cached either way.
  const [names, setNames] = useState<string[]>([]);
  const nameHashKey = nameHashes.join(",");

  useEffect(() => {
    let cancelled = false;

    (async function resolveNames() {
      if (!nameHashes.length) {
        setNames([]);
        return;
      }

      try {
        const resolved = await Promise.all(
          nameHashes.map(async (nameHash) => {
            const {result} = await postMessage({
              type: MessageTypes.GET_NAME_BY_HASH,
              payload: nameHash,
            });
            return result as string;
          })
        );

        if (!cancelled) setNames(resolved.filter(Boolean));
      } catch (e) {
        console.error("Failed to resolve names for TX:", e);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [nameHashKey]);

  const {shown: shownNames, hidden: hiddenNameCount} = pickNames(names);

  const openExplorer = useCallback(() => {
    window.open(getExplorerUrl(explorer, "tx", tx!.hash), "_blank");
  }, [tx!.hash, explorer]);

  const openExplorerName = useCallback(
    (e, name: string) => {
      e.stopPropagation();
      window.open(getExplorerUrl(explorer, "name", name), "_blank");
    },
    [explorer]
  );

  const displayValue = formatNumber(fromDollaryDoos(value));

  const openRepairModal = useCallback(
    (e) => {
      e.stopPropagation();
      setRepairModal(true);
    },
    [tx!.hash]
  );

  if (tx?.method) return <></>;

  return (
    <div
      className={classNames("transaction", {
        "transaction--pending": pending,
      })}
      onClick={openExplorer}
    >
      {showRepairModal && (
        <RepairBidModal
          txHash={tx!.hash}
          onClose={() => setRepairModal(false)}
        />
      )}
      <div className="transaction__icon">
        <Icon fontAwesome={ActionToFA[action] || "fa-handshake"} size={1} />
      </div>
      <div className="transaction__body">
        <div className="transaction__body__action">
          <div className="transaction__body__action__label">
            {(nameHashes.length > 1 && ActionToTextPlural[action]) ||
              ActionToText[action] ||
              action}
          </div>
          {!!shownNames.length && (
            <div className="transaction__body__action__name">
              {shownNames.map((name, idx) => (
                <React.Fragment key={name}>
                  {idx > 0 && (
                    <span className="transaction__body__action__separator">
                      ,
                    </span>
                  )}
                  <Name
                    name={name}
                    onClick={(e) => openExplorerName(e, name)}
                  />
                </React.Fragment>
              ))}
              {hiddenNameCount > 0 && (
                <span
                  className="transaction__body__action__more"
                  title={`${hiddenNameCount} more name${
                    hiddenNameCount > 1 ? "s" : ""
                  } in this transaction`}
                >
                  {`+${hiddenNameCount}`}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="transaction__body__date">
          {pending
            ? moment((tx as any).mdate).format("YYYY-MM-DD HH:mm:ss")
            : moment(tx!.date).format("YYYY-MM-DD HH:mm:ss")}
        </div>
      </div>
      <div className="transaction__value">
        <div
          className={classNames("transaction__value__amount", {
            "transaction__value__amount--positive": value > 0,
            "transaction__value__amount--negative": value < 0,
          })}
        >
          {displayValue}
        </div>
        <div className="transaction__value__action">
          {action === "BID" && !tx?.blind && (
            <Button
              btnType={ButtonType.secondary}
              onClick={openRepairModal}
              tiny
            >
              Repair Bid
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
