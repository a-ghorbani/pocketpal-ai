import {budgetFor, readTotalMemory} from './budget';
import {need} from './need';
import {classify} from './policy';
import type {MemoryCheck, MemoryOperation, MemorySet, TotalRead} from './types';

/** `acceptedNeedBytes`: a tight need the user already accepted fits. */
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
    const budget = budgetFor(op, total);
    if (budget.kind === 'unavailable') {
      return {kind: 'unavailable', error: budget.error};
    }
    const {rows, needBytes} = need(set);
    return {
      kind: 'checked',
      status: classify(needBytes, budget, acceptedNeedBytes),
      needBytes,
      fitBytes: budget.fitBytes,
      totalBytes: budget.totalBytes,
      rows,
    };
  } catch (error) {
    return {kind: 'unavailable', error};
  }
};

export const checkNow = async (
  set: MemorySet,
  op: MemoryOperation,
  options?: CheckOptions,
): Promise<MemoryCheck> => check(set, op, await readTotalMemory(), options);
