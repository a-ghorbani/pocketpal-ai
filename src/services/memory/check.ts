import {memoryStore} from '../../store/MemoryStore';

import {budgetFor, capacity, readTotalMemory, refuseNeed} from './budget';
import {need} from './need';
import {classify, zone} from './policy';
import type {MemoryCheck, MemoryOperation, MemorySet, TotalRead} from './types';

/** `acceptedNeedBytes`: a `check` need the user already accepted fits. */
export interface CheckOptions {
  acceptedNeedBytes?: number | null;
}

export const check = (
  set: MemorySet,
  op: MemoryOperation,
  total: TotalRead,
  {acceptedNeedBytes}: CheckOptions = {},
): MemoryCheck => {
  try {
    const {rows, needBytes} = need(set);
    if (op === 'speech') {
      const budget = budgetFor('speech', total);
      if (budget.kind === 'unavailable') {
        return {kind: 'unavailable', error: budget.error};
      }
      return {
        kind: 'checked',
        status: classify(needBytes, budget, acceptedNeedBytes),
        needBytes,
        capacityBytes: budget.fitBytes,
        totalBytes: total.state === 'read' ? total.bytes : null,
        rows,
      };
    }
    const totalBytes = total.state === 'read' ? total.bytes : undefined;
    const capacityBytes = capacity(totalBytes);
    return {
      kind: 'checked',
      status: zone(
        needBytes,
        refuseNeed(set, needBytes),
        {capacityBytes, totalBytes},
        acceptedNeedBytes,
      ),
      needBytes,
      capacityBytes,
      totalBytes: totalBytes ?? null,
      rows,
    };
  } catch (error) {
    return {kind: 'unavailable', error};
  }
};

/** Waits for the stored probe log, so a cold-launch load decides on it. */
export const checkNow = async (
  set: MemorySet,
  op: MemoryOperation,
  options?: CheckOptions,
): Promise<MemoryCheck> => {
  await memoryStore.hydrated;
  return check(set, op, await readTotalMemory(), options);
};
