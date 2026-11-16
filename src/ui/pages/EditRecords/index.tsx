import React, {
  ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {useHistory, useParams} from "react-router";
import {
  RegularView,
  RegularViewContent,
  RegularViewFooter,
  RegularViewHeader,
} from "@src/ui/components/RegularView";
import Button, {ButtonType} from "@src/ui/components/Button";
import Input from "@src/ui/components/Input";
import Textarea from "@src/ui/components/Textarea";
import Select from "@src/ui/components/Select";
import Icon from "@src/ui/components/Icon";
import Name from "@src/ui/components/Name";
import postMessage from "@src/util/postMessage";
import MessageTypes from "@src/util/messageTypes";
import {isNameExpired} from "@src/util/name";
import {
  decodeResource,
  draftToRecord,
  emptyDraft,
  encodeRecordSet,
  encodeWire,
  LoadedRecord,
  MAX_RESOURCE_SIZE,
  RECORD_TYPES,
  RecordDraft,
  RecordTypeName,
  recordToDraft,
  WireRecord,
} from "@src/util/records";
import "./edit-records.scss";

const TYPE_HINTS: {[k in RecordTypeName]: string} = {
  NS: "Nameserver for this name",
  GLUE4: "Nameserver with its IPv4 address",
  GLUE6: "Nameserver with its IPv6 address",
  DS: "DNSSEC delegation signer",
  TXT: "Text strings",
  SYNTH4: "Nameserver at an IPv4 address",
  SYNTH6: "Nameserver at an IPv6 address",
};

type LoadState = "loading" | "loaded" | "error";

// Same set the domain page shows the Edit link for, and createUpdate accepts.
const UPDATABLE_COVENANTS = ["REGISTER", "UPDATE", "RENEW", "FINALIZE"];

export default function EditRecords(): ReactElement {
  const {name} = useParams<{name: string}>();
  const history = useHistory();
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  // The resource exactly as the node returned it, sent with the update so the
  // background can refuse it if the records changed in the meantime.
  const [loadedHex, setLoadedHex] = useState("");
  // The loaded set as this page encodes it, to tell whether anything changed.
  const [originalHex, setOriginalHex] = useState<string | null>(null);
  const [originalCount, setOriginalCount] = useState(0);
  const [drafts, setDrafts] = useState<RecordDraft[]>([]);
  // Rows whose errors are shown: set when focus leaves the row, and for every
  // row on a save attempt.
  const [touched, setTouched] = useState<{[id: number]: boolean}>({});
  const [newType, setNewType] = useState<RecordTypeName>("NS");
  const [focusId, setFocusId] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const goBack = useCallback(
    () => history.push(`/domains/${name}`),
    [history, name]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // The node's live name state, including the raw resource bytes. The
        // editor decodes those itself rather than using getnameresource, which
        // hides unreadable data (see decodeRecords). A name the node has no
        // state for throws in getDomainName, so it never reads as "no records".
        const domain: any = await postMessage({
          type: MessageTypes.GET_DOMAIN_NAME,
          payload: name,
        });
        if (cancelled) return;
        if (!domain || typeof domain.data !== "string") {
          throw new Error("No response from the node.");
        }
        if (isNameExpired(domain)) {
          throw new Error("This name has expired.");
        }
        if (domain.pendingCovenant) {
          throw new Error(
            "A transaction for this name is waiting for confirmation. Try again once it confirms."
          );
        }
        if (!UPDATABLE_COVENANTS.includes(domain.ownerCovenantType || "")) {
          throw new Error("Records can only be edited on a registered name this wallet owns.");
        }
        let loaded: LoadedRecord[];
        try {
          loaded = decodeResource(domain.data);
        } catch (e: any) {
          throw new Error(
            `This wallet can't read all of the current records (${e.message}) and saving would drop them.`
          );
        }
        setDrafts(loaded.map(recordToDraft));
        setLoadedHex(domain.data);
        setOriginalHex(encodeWire(loaded.map((l) => l.wire)).toString("hex"));
        setOriginalCount(loaded.length);
        setLoadState("loaded");
      } catch (e: any) {
        if (cancelled) return;
        setLoadError(e.message || "Unknown error.");
        setLoadState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [name]);

  const results = useMemo(() => drafts.map(draftToRecord), [drafts]);
  const wires = useMemo(
    () =>
      results.every((r) => "wire" in r)
        ? results.map((r) => (r as {wire: WireRecord}).wire)
        : null,
    [results]
  );
  const encoded = useMemo(() => (wires ? encodeWire(wires) : null), [wires]);
  const size = encoded ? encoded.length : null;
  const tooLarge = size !== null && size > MAX_RESOURCE_SIZE;
  const unchanged = !!encoded && encoded.toString("hex") === originalHex;

  const updateDraft = useCallback(
    (id: number, changes: Partial<RecordDraft>) => {
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === id ? {...d, ...changes, original: undefined} : d
        )
      );
    },
    []
  );

  const markTouched = useCallback((ids: number[]) => {
    setTouched((prev) => {
      if (ids.every((id) => prev[id])) return prev;
      const next = {...prev};
      ids.forEach((id) => (next[id] = true));
      return next;
    });
  }, []);

  // A row loses focus on mousedown, and showing its error then shifts
  // everything below it, so the mouseup lands somewhere else and the click
  // (Add record, a remove icon) never fires. While a mouse button is down,
  // rows are queued and marked once the click has been dispatched.
  const pointerDown = useRef(false);
  const pendingTouches = useRef<number[]>([]);

  useEffect(() => {
    const flush = () => {
      const ids = pendingTouches.current;
      pendingTouches.current = [];
      if (ids.length) markTouched(ids);
    };
    const onDown = (e: MouseEvent) => {
      // Only the primary button produces a click. A right-click can open a
      // context menu that swallows the mouseup.
      if (e.button === 0) pointerDown.current = true;
    };
    const onUp = () => {
      pointerDown.current = false;
      // click is dispatched right after mouseup in the same task.
      setTimeout(flush, 0);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("dragend", onUp, true);
    window.addEventListener("blur", onUp);
    return () => {
      // A flush still queued after unmount (Cancel) then has nothing to set.
      pendingTouches.current = [];
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("mouseup", onUp, true);
      document.removeEventListener("dragend", onUp, true);
      window.removeEventListener("blur", onUp);
    };
  }, [markTouched]);

  const touch = useCallback(
    (id: number) => {
      if (pointerDown.current) {
        pendingTouches.current.push(id);
      } else {
        markTouched([id]);
      }
    },
    [markTouched]
  );

  const removeDraft = useCallback((id: number) => {
    setDrafts((prev) => prev.filter((d) => d.id !== id));
  }, []);

  const addDraft = useCallback(() => {
    const draft = emptyDraft(newType);
    setDrafts((prev) => [...prev, draft]);
    setFocusId(draft.id);
  }, [newType]);

  const hasShownError = drafts.some(
    (d, i) => "error" in results[i] && touched[d.id]
  );

  const save = useCallback(async () => {
    markTouched(drafts.map((d) => d.id));
    if (sending || !wires || tooLarge || unchanged) return;

    setSending(true);
    setError("");

    try {
      // Sent as bytes, so rows nobody edited go back exactly as they were
      // read. encodeRecordSet reads the result back and throws if any record
      // would come out different.
      const raw = encodeRecordSet(wires).toString("hex");
      const tx = await postMessage({
        type: MessageTypes.CREATE_UPDATE,
        payload: {name, raw, originalHex: loadedHex},
      });

      if (!tx) {
        setError("Could not build the transaction.");
        setSending(false);
        return;
      }

      await postMessage({
        type: MessageTypes.ADD_TX_QUEUE,
        payload: tx,
      });

      // The queue is now non-empty, so the popup shows the confirm view. Land
      // on the domain page once that is done or cancelled.
      history.push(`/domains/${name}`);
    } catch (e: any) {
      setError(e.message);
      setSending(false);
    }
  }, [sending, wires, tooLarge, unchanged, name, loadedHex, history, drafts, markTouched]);

  const renderFields = (draft: RecordDraft) => {
    const autoFocus = draft.id === focusId;
    const common = {spellCheck: false, disabled: sending};

    switch (draft.type) {
      case "NS":
        return (
          <Input
            label="Nameserver"
            value={draft.ns}
            onChange={(e) => updateDraft(draft.id, {ns: e.target.value})}
            autoFocus={autoFocus}
            {...common}
          />
        );
      case "GLUE4":
      case "GLUE6":
        return (
          <>
            <Input
              label="Nameserver"
              value={draft.ns}
              onChange={(e) => updateDraft(draft.id, {ns: e.target.value})}
              autoFocus={autoFocus}
              {...common}
            />
            <Input
              label={draft.type === "GLUE4" ? "IPv4 address" : "IPv6 address"}
              value={draft.address}
              onChange={(e) =>
                updateDraft(draft.id, {address: e.target.value})
              }
              {...common}
            />
          </>
        );
      case "SYNTH4":
      case "SYNTH6":
        return (
          <Input
            label={draft.type === "SYNTH4" ? "IPv4 address" : "IPv6 address"}
            value={draft.address}
            onChange={(e) => updateDraft(draft.id, {address: e.target.value})}
            autoFocus={autoFocus}
            {...common}
          />
        );
      case "DS":
        return (
          <>
            <div className="edit-records__row">
              <Input
                label="Key tag"
                value={draft.keyTag}
                inputMode="numeric"
                onChange={(e) =>
                  updateDraft(draft.id, {keyTag: e.target.value})
                }
                autoFocus={autoFocus}
                {...common}
              />
              <Input
                label="Algorithm"
                value={draft.algorithm}
                inputMode="numeric"
                onChange={(e) =>
                  updateDraft(draft.id, {algorithm: e.target.value})
                }
                {...common}
              />
              <Input
                label="Digest type"
                value={draft.digestType}
                inputMode="numeric"
                onChange={(e) =>
                  updateDraft(draft.id, {digestType: e.target.value})
                }
                {...common}
              />
            </div>
            <Input
              label="Digest (hex)"
              value={draft.digest}
              onChange={(e) => updateDraft(draft.id, {digest: e.target.value})}
              {...common}
            />
          </>
        );
      case "TXT":
        return (
          <Textarea
            label="Text, one string per line"
            value={draft.txt.join("\n")}
            rows={Math.min(Math.max(draft.txt.length, 2), 6)}
            onChange={(e) =>
              updateDraft(draft.id, {txt: e.target.value.split("\n")})
            }
            autoFocus={autoFocus}
            {...common}
          />
        );
      default:
        return null;
    }
  };

  let status = "";
  let statusIsError = false;
  if (loadState === "loaded" && drafts.length) {
    if (tooLarge) {
      status = `Records use ${size} of ${MAX_RESOURCE_SIZE} bytes. Remove some to save.`;
      statusIsError = true;
    } else if (size !== null) {
      status = `${size} of ${MAX_RESOURCE_SIZE} bytes used.`;
    }
  }

  return (
    <RegularView className="edit-records">
      <RegularViewHeader onClose={sending ? () => {} : goBack}>
        Edit Records
      </RegularViewHeader>
      <RegularViewContent>
        <div className="edit-records__name">
          <Name name={name} slash />
        </div>
        {loadState === "loading" && (
          <div className="edit-records__note">Loading records…</div>
        )}
        {loadState === "error" && (
          <div className="edit-records__error">
            Records can't be edited right now. {loadError}
          </div>
        )}
        {loadState === "loaded" && (
          <>
            <div className="edit-records__note">
              Saving replaces every record on this name with the list below.
            </div>
            {!drafts.length && (
              <div className="edit-records__empty">
                {originalCount
                  ? "No records. Saving will remove all records from this name."
                  : "No records yet."}
              </div>
            )}
            {drafts.map((draft, i) => {
              const result = results[i];
              const showError = "error" in result && touched[draft.id];
              const warning =
                "warning" in result && touched[draft.id] ? result.warning : "";
              return (
                <div
                  className="edit-records__record"
                  key={draft.id}
                  onBlur={(e) => {
                    // Only once focus leaves the whole row, so tabbing from
                    // one field to the next doesn't flag the field not yet
                    // filled in.
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      touch(draft.id);
                    }
                  }}
                >
                  <div className="edit-records__record__header">
                    <div className="edit-records__record__type">
                      {draft.type}
                      <span className="edit-records__record__hint">
                        {TYPE_HINTS[draft.type]}
                      </span>
                    </div>
                    <Icon
                      className="edit-records__record__remove"
                      fontAwesome="fa-times"
                      size={1}
                      onClick={() => !sending && removeDraft(draft.id)}
                    />
                  </div>
                  <div className="edit-records__record__fields">
                    {renderFields(draft)}
                  </div>
                  {showError && (
                    <div className="edit-records__record__error">
                      {(result as {error: string}).error}
                    </div>
                  )}
                  {warning && (
                    <div className="edit-records__record__warning">
                      {warning}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="edit-records__add">
              <Select
                options={RECORD_TYPES.map((t) => ({value: t, children: t}))}
                value={newType}
                onChange={(e) => setNewType(e.target.value as RecordTypeName)}
                disabled={sending}
              />
              <Button
                btnType={ButtonType.secondary}
                small
                onClick={addDraft}
                disabled={sending}
              >
                Add record
              </Button>
            </div>
            {status && (
              <div
                className={
                  statusIsError ? "edit-records__error" : "edit-records__note"
                }
              >
                {status}
              </div>
            )}
            {error && <div className="edit-records__error">{error}</div>}
          </>
        )}
      </RegularViewContent>
      <RegularViewFooter>
        <Button
          btnType={ButtonType.secondary}
          onClick={goBack}
          disabled={sending}
        >
          Cancel
        </Button>
        <Button
          disabled={
            loadState !== "loaded" ||
            sending ||
            tooLarge ||
            unchanged ||
            hasShownError
          }
          loading={sending}
          onClick={save}
        >
          Next
        </Button>
      </RegularViewFooter>
    </RegularView>
  );
}
