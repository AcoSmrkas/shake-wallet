import {SignMessageRequest, Transaction} from "@src/ui/ducks/transactions";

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

  // This TX must have been a plain send from the wallet.
  // Assume that the first non-wallet output of the TX is the "to".
  const output = tx.outputs.filter(({path}) => !path)[0];

  if (!output) {
    return '';
  }

  return output.address;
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
