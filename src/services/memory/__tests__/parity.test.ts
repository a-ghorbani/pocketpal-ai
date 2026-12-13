import {runInAction} from 'mobx';
import {Platform} from 'react-native';

import {modelStore} from '../../../store';
import * as estimator from '../../../utils/memoryEstimator';
import type {Model} from '../../../utils/types';
import {check} from '../check';
import type {MemoryFitStatus, MemoryOperation, TotalRead} from '../types';

// Oracles: each model surface's fit rule as written in its caller before it
// moved into this module (load check and Pal offer, model badge, the
// increase-context sheet before and after its total read, the chat button).
// `readTotal` stands in for DeviceInfo.getTotalMemory().

interface Calibration {
  largestSuccessfulLoad?: number;
  availableMemoryCeiling?: number;
}

const loadOracle = async (
  need: number,
  cal: Calibration,
  readTotal: () => Promise<number>,
): Promise<boolean> => {
  let ceiling: number;
  if (
    cal.largestSuccessfulLoad !== undefined ||
    cal.availableMemoryCeiling !== undefined
  ) {
    ceiling = Math.max(
      cal.largestSuccessfulLoad ?? 0,
      cal.availableMemoryCeiling ?? 0,
    );
  } else {
    const totalMemory = await readTotal();
    ceiling = Math.max(Math.min(totalMemory * 0.6, totalMemory - 1.2 * 1e9), 0);
  }
  return need <= ceiling;
};

const badgeOracle = async (
  need: number,
  cal: Calibration,
  readTotal: () => Promise<number>,
) => {
  const totalMemory = await readTotal();
  const availableBytes = Math.max(
    cal.largestSuccessfulLoad ?? 0,
    cal.availableMemoryCeiling ?? 0,
  );
  let status: MemoryFitStatus;
  if (need <= availableBytes) {
    status = 'fits';
  } else if (need <= totalMemory) {
    status = 'tight';
  } else {
    status = 'wont_fit';
  }
  return {status, requiredBytes: need, availableBytes};
};

const zonesOracle = (
  need: number,
  ceiling: number,
  totalMemory: number,
): MemoryFitStatus => {
  if (need <= ceiling) {
    return 'fits';
  }
  if (totalMemory > 0 && need <= totalMemory) {
    return 'tight';
  }
  return 'wont_fit';
};

const sheetTotalOracle = async (
  pending: boolean,
  readTotal: () => Promise<number>,
) => {
  if (pending) {
    return 0;
  }
  try {
    return await readTotal();
  } catch {
    return 0;
  }
};

const OPTIONAL = [undefined, 0];
const calibrations: Calibration[] = [];
for (const largestSuccessfulLoad of [...OPTIONAL, 3e9, 5e9]) {
  for (const availableMemoryCeiling of [...OPTIONAL, 2.5e9, 4e9]) {
    calibrations.push({largestSuccessfulLoad, availableMemoryCeiling});
  }
}

const totals: TotalRead[] = [
  ...[-1, 0, 2e9, 2.9e9, 4e9, 8e9, 12e9].map(
    bytes => ({state: 'read', bytes}) as const,
  ),
  {state: 'failed', error: new Error('read failed')},
];

const FIXED_NEEDS = [
  0,
  0.7e9,
  0.8e9,
  0.9e9,
  1e9,
  1.1e9,
  1.2e9,
  1.6e9,
  1.7e9,
  2e9,
  2.5e9,
  3e9,
  3.2e9,
  3.6e9,
  4e9,
  4.5e9,
  6e9,
  8e9,
  8e9 + 1,
  13e9,
  NaN,
  Infinity,
];

// Every fit line and total the oracles compare against in this cell, and one
// byte above each, so every coefficient and inclusive bound is pinned.
const needsFor = (cal: Calibration, total: TotalRead): number[] => {
  const bounds = [
    Math.max(cal.largestSuccessfulLoad ?? 0, cal.availableMemoryCeiling ?? 0),
  ];
  if (total.state === 'read') {
    const t = total.bytes;
    bounds.push(t, Math.max(Math.min(t * 0.6, t - 1.2 * 1e9), 0));
  }
  return [...FIXED_NEEDS, ...bounds.flatMap(bound => [bound, bound + 1])];
};

const readerFor = (total: TotalRead) => () =>
  total.state === 'read'
    ? Promise.resolve(total.bytes)
    : Promise.reject(new Error('read failed'));

const settle = async <T>(run: () => Promise<T>): Promise<T | 'throw'> => {
  try {
    return await run();
  } catch {
    return 'throw';
  }
};

const same = (a: number, b: number) =>
  a === b || (Number.isNaN(a) && Number.isNaN(b));

describe('model surfaces keep their rules', () => {
  const model = {id: 'm', size: 1} as Model;
  const originalOS = Platform.OS;
  const original = {
    largestSuccessfulLoad: modelStore.largestSuccessfulLoad,
    availableMemoryCeiling: modelStore.availableMemoryCeiling,
  };
  const requirement = jest.spyOn(estimator, 'getModelMemoryRequirement');

  const run = (op: MemoryOperation, total: TotalRead) =>
    check({chat: {kind: 'chat', model}}, op, total);

  afterAll(() => {
    requirement.mockRestore();
    Object.defineProperty(Platform, 'OS', {
      get: () => originalOS,
      configurable: true,
    });
    runInAction(() => Object.assign(modelStore, original));
  });

  it('matches every oracle on the whole grid', async () => {
    const mismatches: Record<string, unknown[]> = {};
    const miss = (surface: string, cell: unknown) => {
      (mismatches[surface] ??= []).push(cell);
    };
    let cells = 0;

    for (const os of ['ios', 'android']) {
      Object.defineProperty(Platform, 'OS', {
        get: () => os,
        configurable: true,
      });
      for (const cal of calibrations) {
        runInAction(() => Object.assign(modelStore, cal));
        for (const total of totals) {
          const readTotal = readerFor(total);
          for (const need of needsFor(cal, total)) {
            cells++;
            const cell = {os, ...cal, total: total.state, need};
            if (total.state === 'read') {
              Object.assign(cell, {total: total.bytes});
            }
            requirement.mockReturnValue(need);

            const load = await settle(() => loadOracle(need, cal, readTotal));
            const mineLoad = run('load', total);
            const loadOutcome =
              mineLoad.kind === 'unavailable'
                ? 'throw'
                : mineLoad.status === 'fits';
            if (loadOutcome !== load) {
              miss('load', {...cell, load, mineLoad});
            }

            const badge = await settle(() => badgeOracle(need, cal, readTotal));
            const mineBadge = run('badge', total);
            if (badge === 'throw' || mineBadge.kind === 'unavailable') {
              if (badge !== 'throw' || mineBadge.kind !== 'unavailable') {
                miss('badge', {...cell, badge, mineBadge});
              }
            } else if (
              badge.status !== mineBadge.status ||
              !same(badge.requiredBytes, mineBadge.needBytes) ||
              badge.availableBytes !== mineBadge.fitBytes
            ) {
              miss('badge', {...cell, badge, mineBadge});
            }

            const ceiling = Math.max(
              cal.largestSuccessfulLoad ?? 0,
              cal.availableMemoryCeiling ?? 0,
            );
            for (const pending of [true, false]) {
              const sheet = zonesOracle(
                need,
                ceiling,
                await sheetTotalOracle(pending, readTotal),
              );
              const mineSheet = run(
                'context',
                pending ? {state: 'pending'} : total,
              );
              if (
                mineSheet.kind !== 'checked' ||
                mineSheet.status !== sheet ||
                !same(mineSheet.needBytes, need)
              ) {
                miss(pending ? 'sheet pending' : 'sheet read', {
                  ...cell,
                  sheet,
                  mineSheet,
                });
              }
            }

            const cta = zonesOracle(need, ceiling, 0) === 'fits';
            const mineCta = run('context', {state: 'pending'});
            if (
              (mineCta.kind === 'checked' && mineCta.status === 'fits') !== cta
            ) {
              miss('chat button', {...cell, cta, mineCta});
            }
          }
        }
      }
    }

    expect(cells).toBeGreaterThan(5000);
    expect(mismatches).toEqual({});
  });
});
