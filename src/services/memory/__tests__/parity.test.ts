import {runInAction} from 'mobx';
import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {modelStore} from '../../../store';
import {ASRStore} from '../../../store/ASRStore';
import {ASR_TIERS} from '../../asr/constants';
import type {AsrTier} from '../../asr/types';
import {TTS_ENGINE_RUNTIME_BYTES} from '../../tts/constants';
import type {EngineId} from '../../tts/types';
import {toVoiceMemoryFit} from '../../voice/memoryFit';
import type {VoiceMemoryFit} from '../../voice/memoryFit';
import {checkNow} from '..';
import {residentNow, withAdded, withTtsSwap} from '../residentSet';
import type {MemoryFitStatus, TotalRead} from '../types';

jest.mock('mobx-persist-store', () => ({
  makePersistable: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../store/ModelStore', () => ({
  modelStore: require('../../../../__mocks__/stores/modelStore').mockModelStore,
}));

interface Calibration {
  availableMemoryCeiling?: number;
}

const OPTIONAL = [undefined, 0];
const calibrations: Calibration[] = [...OPTIONAL, 2.5e9, 4e9].map(
  availableMemoryCeiling => ({availableMemoryCeiling}),
);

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

const readerFor = (total: TotalRead) => () =>
  total.state === 'read'
    ? Promise.resolve(total.bytes)
    : Promise.reject(new Error('read failed'));

// Oracles: dictation's and voice entry's rules as written before they moved
// into this module (the device memory read, the speech budget and status,
// dictation's accepted need, and the voice sheet's rows and figures).

type DeviceMemory =
  | {os: 'ios'; ceilingBytes: number; totalBytes: number}
  | {os: 'android'; totalBytes: number};

// A failed total read falls back to the last one that succeeded.
let lastTotalBytes: number | undefined;
const readTotalOracle = async (): Promise<number | undefined> => {
  try {
    lastTotalBytes = await DeviceInfo.getTotalMemory();
  } catch {}
  return lastTotalBytes;
};

const readDeviceMemoryOracle = async (chat: {
  availableMemoryCeiling?: number;
}): Promise<DeviceMemory | null> => {
  const totalBytes = await readTotalOracle();
  if (Platform.OS === 'ios') {
    return {
      os: 'ios',
      ceilingBytes: chat.availableMemoryCeiling ?? 0,
      totalBytes: totalBytes ?? Infinity,
    };
  }
  return totalBytes === undefined ? null : {os: 'android', totalBytes};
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
  return neededBytes <= memory.totalBytes ? 'check' : 'wont_fit';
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
    status: status === 'check' && accepted ? 'fits' : status,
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

    expect(cells).toBeGreaterThan(1500);
    expect(mismatches).toEqual({});
  });
});
