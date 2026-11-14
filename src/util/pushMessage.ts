export type ReduxAction = {
  type: string;
  payload?: any;
  error?: boolean;
  meta?: any;
}

// These are one-way redux pushes to whatever extension page happens to be
// open. Under MV3, sendMessage REJECTS with "Could not establish connection.
// Receiving end does not exist." whenever no popup is listening — which is the
// normal state. Awaited inside background work, that rejection is
// indistinguishable from the work itself failing: it aborted sync steps and,
// once insertTransactions grew a repair path, would have fired that repair on
// every name transaction simply because the popup was closed. A failed push is
// never interesting, so it never propagates.
export default async function pushMessage(message: ReduxAction) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (e: any) {
    // No listener is the ordinary case and not worth a line of log. Anything
    // else — an oversized payload, a serialization failure — is a real bug in
    // the push and should still be visible.
    if (!/Receiving end does not exist/i.test(e?.message || "")) {
      console.error("pushMessage failed:", message?.type, e);
    }

    return undefined;
  }
}
