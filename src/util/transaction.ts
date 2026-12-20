import {SignMessageRequest, Transaction} from "@src/ui/ducks/transactions";
import {resourceFromHex} from "@src/util/records";

const ANYONE_CAN_SPEND_ADDRESS = 'hs1qpqlajp07qr5e0qk83hesw5d9vyxe0768c8uejqhlvyecsyyfyw4s4knvan';

export function getTXValue(tx: Transaction|SignMessageRequest): number {
  if (tx.method) return -1;
  // Look for covenants. A TX with multiple covenant types is not supported
  let covAction = null;
  let covValue = 0;
  let totalValue = 0;

  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Track normal receive amounts for later
    if (covenant.action === 'NONE') {
      if (output.path) {
        totalValue += output.value;
      }
      continue;
    }
    // Stay focused on the first non-NONE covenant type, ignore other types
    if (covAction && covenant.action !== covAction)
      continue;

    covAction = covenant.action;

    // Special case for reveals and registers, indicate how much
    // spendable balance is returning to the wallet
    // as change from the mask on the bid, or the difference
    // between the highest and second-highest bid.
    if (covenant.action === 'REVEAL'
      || covenant.action === 'REGISTER') {
      covValue += !output.path
        ? output.value
        : tx.inputs[i].value - output.value;
    } else {
      covValue += output.value;
    }

    // Renewals and Updates have a value, but it doesn't
    // affect the spendable balance of the wallet.
    if (covenant.action === 'RENEW' ||
      covenant.action === 'UPDATE' ||
      covenant.action === 'TRANSFER' ||
      covenant.action === 'FINALIZE') {
      covValue = 0;
    }
  }

  if (covAction === 'BID') {
    return -covValue;
  }

  // This TX was a covenant, return.
  if (covAction) {
    return covValue;
  }

  // This TX must have been a plain send from the wallet.
  const inputValue = tx.inputs.reduce((sum, input) => {
    if (input.coin) {
      return sum + input.coin.value;
    }
    return sum + input.value;
  }, 0);

  const outputValue = tx.outputs.reduce((sum, output) => {
    if (output.path || output.owned) {
      return sum + output.value;
    } else {
      return sum;
    }
  }, 0);

  return outputValue - inputValue + tx.fee;
}

export function getTXAction(tx: Transaction|SignMessageRequest): string {
  if (tx.method) {
    return tx.method;
  }

  // Look for covenants. A TX with multiple covenant types is not supported
  let covAction = null;
  let covValue = 0;
  let totalValue = 0;
  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Track normal receive amounts for later
    if (covenant.action === 'NONE') {
      if (output.path) {
        totalValue += output.value;
      }
      continue;
    }
    // Stay focused on the first non-NONE covenant type, ignore other types
    if (covAction && covenant.action !== covAction)
      continue;

    covAction = covenant.action;

    // Special case for reveals and registers, indicate how much
    // spendable balance is returning to the wallet
    // as change from the mask on the bid, or the difference
    // between the highest and second-highest bid.
    if (covenant.action === 'REVEAL'
      || covenant.action === 'REGISTER') {
      covValue += !output.path
        ? output.value
        : tx.inputs[i].value - output.value;
    } else {
      covValue += output.value;
    }

    // Renewals and Updates have a value, but it doesn't
    // affect the spendable balance of the wallet.
    if (covenant.action === 'RENEW' ||
      covenant.action === 'UPDATE' ||
      covenant.action === 'TRANSFER' ||
      covenant.action === 'FINALIZE') {
      covValue = 0;
    }
  }

  // This TX was a covenant, return.
  if (covAction) {
    return covAction;
  }

  // If there were outputs to the wallet's receive branch
  // but no covenants, this was just a plain receive.
  // Note: assuming input[0] is the "from" is not really helpful data.
  if (totalValue > 0) {
    return 'RECEIVE';
  }

  // This TX must have been a plain send from the wallet.
  // Assume that the first non-wallet output of the TX is the "to".
  const output = tx.outputs.filter(({path}) => !path)[0];

  if (!output) {
    return 'SEND';
  }

  return 'SEND';
}


export function getBidBlind(tx: Transaction|SignMessageRequest): string | undefined {
  if (tx.method) return;

  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Track normal receive amounts for later
    if (covenant.action === 'BID') {
      return covenant.items[3];
    }
  }
}

export function getBidValue(tx: Transaction|SignMessageRequest): number | undefined {
  if (tx.method) return;

  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Track normal receive amounts for later
    if (covenant.action === 'BID') {
      return output.value;
    }
  }
}

export function getBidAddress(tx: Transaction|SignMessageRequest): string | undefined {
  if (tx.method) return;

  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Track normal receive amounts for later
    if (covenant.action === 'BID') {
      return output.address;
    }
  }
}

export function getTXRecipient(tx: Transaction|SignMessageRequest): string {
  if (tx.method) return '';

  // Look for covenants. A TX with multiple covenant types is not supported
  let covAction = null;
  let covValue = 0;
  let totalValue = 0;
  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Track normal receive amounts for later
    if (covenant.action === 'NONE') {
      if (output.path) {
        totalValue += output.value;
      }
      continue;
    }
    // Stay focused on the first non-NONE covenant type, ignore other types
    if (covAction && covenant.action !== covAction)
      continue;

    covAction = covenant.action;

    // Special case for reveals and registers, indicate how much
    // spendable balance is returning to the wallet
    // as change from the mask on the bid, or the difference
    // between the highest and second-highest bid.
    if (covenant.action === 'REVEAL'
      || covenant.action === 'REGISTER') {
      covValue += !output.path
        ? output.value
        : tx.inputs[i].value - output.value;
    } else {
      covValue += output.value;
    }

    // Renewals and Updates have a value, but it doesn't
    // affect the spendable balance of the wallet.
    if (covenant.action === 'RENEW' ||
      covenant.action === 'UPDATE' ||
      covenant.action === 'TRANSFER' ||
      covenant.action === 'FINALIZE') {
      covValue = 0;
    }
  }

  // This TX was a covenant, return.
  if (covAction) {
    return '';
  }

  // If there were outputs to the wallet's receive branch
  // but no covenants, this was just a plain receive.
  // Note: assuming input[0] is the "from" is not really helpful data.
  if (totalValue > 0) {
    return '';
  }

  // A plain send has exactly one recipient only when exactly one output
  // leaves the wallet. Anything else (a Rosen bridge lock with its data
  // outputs, a batch payment) has no single "recipient" and callers should
  // list getTXRecipients instead.
  const recipients = getTXRecipients(tx);

  if (recipients.length !== 1) {
    return '';
  }

  return recipients[0].address;
}

// Whether an output pays this wallet. History txs (wallet Details JSON) mark
// wallet outputs with `path`; queued txs (MTX JSON) never carry `path`, the
// queue loader sets `owned` instead. Check both.
export function isOwnedOutput(output: {owned?: boolean; path?: any}): boolean {
  return !!(output.owned || output.path);
}

export type TXRecipient = {
  index: number;
  address: string;
  value: number;
  action: string;
};

// Every output that does not pay this wallet, largest first, so the main
// payment of a Rosen bridge lock is listed before its small data outputs.
export function getTXRecipients(tx: Transaction|SignMessageRequest): TXRecipient[] {
  if (tx.method) return [];

  return tx.outputs
    .map((output, index) => ({
      index,
      address: output.address,
      value: output.value,
      action: output.covenant.action,
      owned: isOwnedOutput(output),
    }))
    .filter(o => !o.owned)
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .map(({owned, ...rest}) => rest);
}

// hsd lets the coin selector spend coins under these covenants
// (Covenant#isNonspendable is false for them); everything else is locked.
const SPENDABLE_ACTIONS: {[action: string]: true} = {
  NONE: true,
  OPEN: true,
  REDEEM: true,
};

// Change in this wallet's spendable balance if a queued tx confirms:
// spendable coins the wallet gets back minus spendable coins it spends. It
// includes the fee and anything paid to someone else, and moves into or out
// of locked name coins (a bid's lockup, a reveal's returned blind). Only
// meaningful for queued txs, whose inputs are all wallet coins carrying
// `coin`. Returns null when an input's value is unknown.
export function getTXSpendableDelta(tx: Transaction|SignMessageRequest): number | null {
  if (tx.method) return null;

  let delta = 0;

  for (const input of tx.inputs) {
    if (!input.coin) return null;
    if (SPENDABLE_ACTIONS[input.coin.covenant.action]) {
      delta -= input.coin.value;
    }
  }

  for (const output of tx.outputs) {
    if (isOwnedOutput(output) && SPENDABLE_ACTIONS[output.covenant.action]) {
      delta += output.value;
    }
  }

  return delta;
}

// For a TRANSFER covenant the destination is encoded in the covenant items
// ([2] = address version as u8, [3] = address hash) rather than the output
// address (which stays with the current owner until FINALIZE). Returns the
// raw version/hash so the caller can build a network-scoped Address.
export function getTXTransferRecipient(
  tx: Transaction | SignMessageRequest
): {version: number; hash: string} | null {
  if (tx.method) return null;

  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    if (covenant.action === 'TRANSFER') {
      return {
        version: parseInt(covenant.items[2], 16) || 0,
        hash: covenant.items[3],
      };
    }
  }

  return null;
}

// Every name a TX touches, not just the first. A batch covenant — three
// names finalized in one transaction, say — otherwise shows in Activity as a
// single row named after whichever output happened to come first, and the
// rest look like they never happened. Same output filtering as
// getTXNameHash, which stays as-is for the callers that genuinely want one
// name (the bid repair modal, the confirm and update screens).
export function getTXNameHashes(tx: Transaction|SignMessageRequest): string[] {
  if (tx.method) return [];

  const hashes: string[] = [];
  const seen: {[hash: string]: true} = {};
  let covAction = null;

  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    if (covenant.action === 'NONE') {
      continue;
    }

    if (covAction && covenant.action !== covAction)
      continue;

    covAction = covenant.action;

    const nameHash = covenant.items[0];

    if (!nameHash || seen[nameHash])
      continue;

    seen[nameHash] = true;
    hashes.push(nameHash);
  }

  return hashes;
}

export type TXCovenant = {
  action: string;
  nameHash: string;
};

// Every (covenant action, name) pair a TX carries, in output order, without
// duplicates. Unlike getTXNameHashes this does not stop at the first covenant
// type, so a batch that reveals one name and redeems another lists both. The
// confirm screen uses it so no name a TX touches goes unshown.
export function getTXCovenants(tx: Transaction|SignMessageRequest): TXCovenant[] {
  if (tx.method) return [];

  const out: TXCovenant[] = [];
  const seen: {[key: string]: true} = {};

  for (const output of tx.outputs) {
    const {action, items} = output.covenant;

    if (action === 'NONE') continue;

    const nameHash = items[0] || '';
    const key = `${action}:${nameHash}`;

    if (seen[key]) continue;

    seen[key] = true;
    out.push({action, nameHash});
  }

  return out;
}

// All TRANSFER destinations in a TX, one per TRANSFER output, in order.
export function getTXTransferRecipients(
  tx: Transaction | SignMessageRequest
): {nameHash: string; version: number; hash: string}[] {
  if (tx.method) return [];

  return tx.outputs
    .filter(output => output.covenant.action === 'TRANSFER')
    .map(output => ({
      nameHash: output.covenant.items[0] || '',
      version: parseInt(output.covenant.items[2] || '', 16) || 0,
      hash: output.covenant.items[3] || '',
    }));
}

const REBUILDABLE_ACTIONS: {[action: string]: true} = {
  OPEN: true,
  BID: true,
  REVEAL: true,
  REDEEM: true,
  REGISTER: true,
  UPDATE: true,
  RENEW: true,
  TRANSFER: true,
  FINALIZE: true,
};

// Whether the Edit screen can rebuild this queued TX without changing what it
// does. The edit screens recreate a TX from a few fields (one recipient and
// amount, or one name), so anything with more moving parts would be silently
// reduced to its first part: a Rosen bridge lock losing its data outputs, a
// batch reveal keeping one name, an extra payment being dropped.
export function canRebuildTx(tx: Transaction|SignMessageRequest): boolean {
  if (tx.method) return false;

  const covenants = getTXCovenants(tx);
  const recipients = getTXRecipients(tx);
  const ownedPlain = tx.outputs.filter(
    o => isOwnedOutput(o) && o.covenant.action === 'NONE'
  );

  // At most one change output; more means outputs back to the wallet that
  // the rebuild would not recreate.
  if (ownedPlain.length > 1) return false;

  if (!covenants.length) {
    // Older versions did not record which account a queued send spends from,
    // and the rebuilt one could take the coins of another.
    return recipients.length === 1 && tx.account !== undefined;
  }

  if (covenants.length !== 1) return false;

  const {action} = covenants[0];

  if (!REBUILDABLE_ACTIONS[action]) return false;

  // The only output allowed to leave the wallet is a finalize to the name's
  // new owner.
  if (recipients.some(r => !(action === 'FINALIZE' && r.action === 'FINALIZE'))) {
    return false;
  }

  const covenantOutputs = tx.outputs.filter(o => o.covenant.action === action);

  switch (action) {
    case 'BID':
      // The bid amount is only known when the queue entry recorded it;
      // without it the edit screen would turn the whole lockup into the bid.
      return covenantOutputs.length === 1 && Number(tx.bid) > 0;
    case 'OPEN':
    case 'RENEW':
    case 'TRANSFER':
    case 'FINALIZE':
    case 'REGISTER':
    case 'UPDATE':
      if (covenantOutputs.length !== 1) return false;
      break;
  }

  if (action === 'REGISTER' || action === 'UPDATE') {
    // The edit screen resends the queued resource bytes unchanged, so they
    // only need to pass the same check createUpdate applies to them. An
    // UPDATE with no data at all is a transfer cancel, which createUpdate
    // can't rebuild (the name's coin is a TRANSFER, not a registered name).
    const raw = getTXRecords(tx);
    if (action === 'UPDATE' && !raw) return false;
    try {
      resourceFromHex(raw);
    } catch (e) {
      return false;
    }
  }

  return true;
}

export function getTXNameHash(tx: Transaction|SignMessageRequest): string {
  if (tx.method) return '';

  // Look for covenants. A TX with multiple covenant types is not supported
  let covAction = null;
  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Track normal receive amounts for later
    if (covenant.action === 'NONE') {
      continue;
    }

    // Stay focused on the first non-NONE covenant type, ignore other types
    if (covAction && covenant.action !== covAction)
      continue;

    return covenant.items[0]
  }

  return '';
}

export function getTXRecords(tx: Transaction|SignMessageRequest): string {
  if (tx.method) return '';

  // Look for covenants. A TX with multiple covenant types is not supported
  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i];

    // Find outputs to the wallet's receive branch
    if (output.path && output.path.change)
      continue;

    const covenant = output.covenant;

    // Renewals and Updates have a value, but it doesn't
    // affect the spendable balance of the wallet.
    if (covenant.action === 'REGISTER' ||
      covenant.action === 'UPDATE') {
      return covenant.items[2];
    }
  }

  return '';
}
