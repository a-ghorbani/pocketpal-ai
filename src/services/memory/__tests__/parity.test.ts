import {runInAction} from 'mobx';
import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {modelStore} from '../../../store';
import {ASRStore} from '../../../store/ASRStore';
import * as estimator from '../../../utils/memoryEstimator';
import type {Model} from '../../../utils/types';
import {ASR_TIERS} from '../../asr/constants';
import type {AsrTier} from '../../asr/types';
import {TTS_ENGINE_RUNTIME_BYTES} from '../../tts/constants';
import type {EngineId} from '../../tts/types';
import {toVoiceMemoryFit} from '../../voice/memoryFit';
import type {VoiceMemoryFit} from '../../voice/memoryFit';
import {checkNow} from '..';
import {check} from '../check';
import {residentNow, withAdded, withTtsSwap} from '../residentSet';
import type {MemoryFitStatus, MemoryOperation, TotalRead} from '../types';

jest.mock('mobx-persist-store', () => ({
  makePersistable: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../store/ModelStore', () => ({
  modelStore: require('../../../../__mocks__/stores/modelStore').mockModelStore,
}));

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

// Oracles: dictation's and voice entry's rules as written before they moved
// into this module (the device memory read, the speech budget and status,
// dictation's accepted need, and the voice sheet's rows and figures).

type DeviceMemory =
  | {os: 'ios'; ceilingBytes: number; totalBytes: number}
  | {os: 'android'; totalBytes: number};

const readDeviceMemoryOracle = async (chat: {
  availableMemoryCeiling?: number;
}): Promise<DeviceMemory | null> => {
  if (Platform.OS === 'ios') {
    let totalBytes = Infinity;
    try {
      totalBytes = await DeviceInfo.getTotalMemory();
    } catch {}
    return {
      os: 'ios',
      ceilingBytes: chat.availableMemoryCeiling ?? 0,
      totalBytes,
    };
  }
  try {
    return {os: 'android', totalBytes: await DeviceInfo.getTotalMemory()};
  } catch {
    return null;
  }
};

const memoryBudgetOracle = (memory: DeviceMemory): number =>
  memory.os === 'ios' ? memory.ceilingBytes * 0.8 : memory.totalBytes * 0.45;

const asrMemoryStatusOracle = (
  memory: DeviceMemory,
  neededBytes: number,
): MemoryFitStatus => {
  if (memory.os === 'ios' && memory.ceilingBytes === 0) {
    return 'fits';
  }
  if (neededBytes <= memoryBudgetOracle(memory)) {
    return 'fits';
  }
  return neededBytes <= memory.totalBytes ? 'tight' : 'wont_fit';
};

const dictationOracle = async (
  tier: AsrTier,
  acceptedCaptureBytes: number | null,
) => {
  const memory = await readDeviceMemoryOracle(modelStore);
  const neededBytes =
    (modelStore.loadedModelBytes ?? 0) + ASR_TIERS[tier].runtimeBytes;
  const status = memory ? asrMemoryStatusOracle(memory, neededBytes) : 'fits';
  const accepted =
    acceptedCaptureBytes !== null && neededBytes <= acceptedCaptureBytes;
  return {
    status: status === 'tight' && accepted ? 'fits' : status,
    neededBytes,
  };
};

const voiceOracle = async (
  sttTier: AsrTier,
  engine: EngineId,
): Promise<VoiceMemoryFit> => {
  const memory = await readDeviceMemoryOracle(modelStore);
  const chatBytes = modelStore.loadedModelBytes ?? 0;
  const ttsBytes = TTS_ENGINE_RUNTIME_BYTES[engine];
  if (!memory || (memory.os === 'ios' && memory.ceilingBytes === 0)) {
    return {
      status: 'fits',
      sttTier,
      breakdown: {rows: [], neededBytes: 0, totalBytes: 0},
    };
  }
  const rows: VoiceMemoryFit['breakdown']['rows'] = [
    {kind: 'chat', bytes: chatBytes},
    {kind: 'stt', bytes: ASR_TIERS[sttTier].runtimeBytes},
    ...(ttsBytes === null ? [] : [{kind: 'tts' as const, bytes: ttsBytes}]),
  ];
  const neededBytes = rows.reduce((sum, row) => sum + row.bytes, 0);
  return {
    status: asrMemoryStatusOracle(memory, neededBytes),
    sttTier,
    breakdown: {rows, neededBytes, totalBytes: memory.totalBytes},
  };
};

// The voice entry call as `useVoiceMode.checkMemoryAndEnter` makes it.
const voiceEntry = async (
  tier: AsrTier,
  engine: EngineId,
): Promise<VoiceMemoryFit | 'enter'> => {
  const memory = await checkNow(
    withTtsSwap(withAdded(residentNow(), {stt: tier}), engine),
    'speech',
  );
  return memory.kind === 'unavailable'
    ? 'enter'
    : toVoiceMemoryFit(memory, tier);
};

// Every speech fit line and total in this cell, and one byte above each.
const speechNeedsFor = (os: string, cal: Calibration, total: TotalRead) => {
  const bounds: number[] = [];
  if (os === 'ios') {
    bounds.push((cal.availableMemoryCeiling ?? 0) * 0.8);
  }
  if (total.state === 'read') {
    bounds.push(total.bytes, total.bytes * 0.45);
  }
  return [...FIXED_NEEDS, ...bounds.flatMap(bound => [bound, bound + 1])];
};

const sameFit = (a: unknown, b: unknown) =>
  JSON.stringify(a, (_k, v) => (Number.isNaN(v) ? 'NaN' : v)) ===
  JSON.stringify(b, (_k, v) => (Number.isNaN(v) ? 'NaN' : v));

describe('speech surfaces keep their rules', () => {
  const originalOS = Platform.OS;
  const original = {
    largestSuccessfulLoad: modelStore.largestSuccessfulLoad,
    availableMemoryCeiling: modelStore.availableMemoryCeiling,
    loadedModelBytes: modelStore.loadedModelBytes,
  };
  const tier: AsrTier = 'base';
  const sttBytes = ASR_TIERS[tier].runtimeBytes;

  beforeAll(() => {
    (checkNow as jest.Mock).mockImplementation(
      jest.requireActual('..').checkNow,
    );
  });

  afterAll(() => {
    Object.defineProperty(Platform, 'OS', {
      get: () => originalOS,
      configurable: true,
    });
    runInAction(() => Object.assign(modelStore, original));
  });

  it('matches every oracle on the whole grid, total reads included', async () => {
    const store = new ASRStore();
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
          (DeviceInfo.getTotalMemory as jest.Mock).mockImplementation(
            readerFor(total),
          );
          for (const need of speechNeedsFor(os, cal, total)) {
            cells++;
            const cell = {os, ...cal, total: total.state, need};
            if (total.state === 'read') {
              Object.assign(cell, {total: total.bytes});
            }

            runInAction(() => {
              modelStore.loadedModelBytes = need - sttBytes;
            });
            for (const accepted of [null, need - 1, need, need + 1, 3e9]) {
              runInAction(() => {
                store.acceptedCaptureBytes = accepted;
              });
              const dictation = await dictationOracle(tier, accepted);
              const mine = await store.captureMemoryFit();
              if (!sameFit(dictation, mine)) {
                miss('dictation', {...cell, accepted, dictation, mine});
              }
            }

            for (const engine of ['supertonic', 'system'] as const) {
              const ttsBytes = TTS_ENGINE_RUNTIME_BYTES[engine] ?? 0;
              runInAction(() => {
                modelStore.loadedModelBytes = need - sttBytes - ttsBytes;
              });
              const voice = await voiceOracle(tier, engine);
              const mine = await voiceEntry(tier, engine);
              if (!sameFit(voice, mine)) {
                miss('voice entry', {...cell, engine, voice, mine});
              }
            }
          }
        }
      }
    }

    expect(cells).toBeGreaterThan(5000);
    expect(mismatches).toEqual({});
  });
});
