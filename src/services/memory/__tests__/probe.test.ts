import {runInAction} from 'mobx';

import {createModel} from '../../../../jest/fixtures/models';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import {modelStore} from '../../../store';
import {memoryStore, osBuildId} from '../../../store/MemoryStore';
import * as estimator from '../../../utils/memoryEstimator';
import {Model} from '../../../utils/types';
import {TTS_ENGINE_RUNTIME_BYTES} from '../../tts/constants';
import {ttsRuntime} from '../../tts/runtime';
import type {Engine} from '../../tts/types';
import {
  ANDROID_AVAILABLE_FLOOR_SHARE,
  confirm,
  largestFittingContext,
} from '../probe';
import {proposeChat, residentNow, withAdded} from '../residentSet';

const GB = 1e9;
const MiB = 1024 * 1024;
const probeMemory = NativeHardwareInfo.probeMemory as jest.Mock;

const model = createModel({id: 'probe-model', size: 2 * GB}) as Model;
const kokoro: Engine = {
  id: 'kokoro',
  isInstalled: jest.fn().mockResolvedValue(true),
  getVoices: jest.fn().mockResolvedValue([]),
  loadInto: jest.fn().mockResolvedValue(undefined),
  play: jest.fn().mockResolvedValue(undefined),
  playStreaming: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
};

const proposal = () =>
  withAdded(residentNow(), {chat: proposeChat(model, {draft: null})});

describe('confirm', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
    jest.spyOn(estimator, 'getModelMemoryRequirement').mockReturnValue(3 * GB);
    probeMemory.mockClear();
    ttsRuntime._resetForTests();
    runInAction(() => {
      modelStore.loadedModelBytes = undefined;
      memoryStore.probeLog = {buildId: osBuildId(), stops: [4 * GB]};
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    ttsRuntime._resetForTests();
    runInAction(() => {
      modelStore.loadedModelBytes = undefined;
    });
  });

  it('probes only the bytes the set adds to what is resident', async () => {
    runInAction(() => {
      modelStore.loadedModelBytes = GB;
    });

    await confirm(proposal(), {afterRelease: false});

    expect(probeMemory).toHaveBeenCalledWith(
      3 * GB - GB,
      ANDROID_AVAILABLE_FLOOR_SHARE,
    );
  });

  it('probes a whole number of bytes, at least the need', async () => {
    jest
      .spyOn(estimator, 'getModelMemoryRequirement')
      .mockReturnValue(3675452793.6);

    await confirm(proposal(), {afterRelease: false});

    expect(probeMemory.mock.calls[0][0]).toBe(3675452794);
  });

  it('stops Android probes at 0.12 of total RAM available', async () => {
    await confirm(proposal(), {afterRelease: false});

    expect(probeMemory.mock.calls[0][1]).toBe(0.12);
  });

  it('fits without probing when the set adds nothing', async () => {
    runInAction(() => {
      modelStore.loadedModelBytes = 3 * GB;
    });

    await expect(confirm(proposal(), {afterRelease: false})).resolves.toEqual({
      status: 'fits',
    });
    expect(probeMemory).not.toHaveBeenCalled();
  });

  it.each([
    ['target', {status: 'fits'}],
    ['cancelled', {status: 'cancelled'}],
    ['pressure', {status: 'tight', reachedBytes: 2 * GB, neededBytes: 3 * GB}],
    [
      'map_failed',
      {status: 'tight', reachedBytes: 2 * GB, neededBytes: 3 * GB},
    ],
    ['unavailable', {status: 'tight', reachedBytes: null, neededBytes: null}],
  ])('maps a %s stop', async (stop, expected) => {
    probeMemory.mockResolvedValueOnce({reachedBytes: 2 * GB, stop});

    await expect(confirm(proposal(), {afterRelease: false})).resolves.toEqual(
      expected,
    );
  });

  it('reads a native failure as unmeasured', async () => {
    probeMemory.mockRejectedValueOnce(new Error('native'));

    await expect(confirm(proposal(), {afterRelease: false})).resolves.toEqual({
      status: 'tight',
      reachedBytes: null,
      neededBytes: null,
    });
  });

  it('reads an estimator failure as unmeasured without probing', async () => {
    jest
      .spyOn(estimator, 'getModelMemoryRequirement')
      .mockImplementation(() => {
        throw new Error('estimator');
      });

    await expect(confirm(proposal(), {afterRelease: false})).resolves.toEqual({
      status: 'tight',
      reachedBytes: null,
      neededBytes: null,
    });
    expect(probeMemory).not.toHaveBeenCalled();
  });

  it('records a pressure stop from an empty baseline', async () => {
    probeMemory.mockResolvedValueOnce({reachedBytes: 2 * GB, stop: 'pressure'});

    await confirm(proposal(), {afterRelease: false});

    expect(memoryStore.probeLog?.stops).toEqual([4 * GB, 2 * GB]);
  });

  it('starts a fresh log after an OS update', async () => {
    runInAction(() => {
      memoryStore.probeLog = {buildId: 'older-os', stops: [4 * GB]};
    });
    probeMemory.mockResolvedValueOnce({reachedBytes: 2 * GB, stop: 'pressure'});

    await confirm(proposal(), {afterRelease: false});

    expect(memoryStore.probeLog).toEqual({
      buildId: osBuildId(),
      stops: [2 * GB],
    });
  });

  it('keeps the last five stops', async () => {
    runInAction(() => {
      memoryStore.probeLog = {buildId: osBuildId(), stops: [5, 4, 3, 2, 1]};
    });
    probeMemory.mockResolvedValueOnce({reachedBytes: 2 * GB, stop: 'pressure'});

    await confirm(proposal(), {afterRelease: false});

    expect(memoryStore.probeLog?.stops).toEqual([4, 3, 2, 1, 2 * GB]);
  });

  it.each([
    ['right after a release', {afterRelease: true}, () => undefined],
    [
      'beside a resident model',
      {afterRelease: false},
      () =>
        runInAction(() => {
          modelStore.loadedModelBytes = GB / 2;
        }),
    ],
    [
      'beside a TTS engine',
      {afterRelease: false},
      () => ttsRuntime.acquire(kokoro, async () => undefined),
    ],
    [
      'beside a system voice',
      {afterRelease: false},
      () =>
        ttsRuntime.acquire({...kokoro, id: 'system'}, async () => undefined),
    ],
  ])(
    'keeps a pressure stop %s out of the log',
    async (_case, options, arrange) => {
      await arrange();
      probeMemory.mockResolvedValueOnce({
        reachedBytes: 2 * GB,
        stop: 'pressure',
      });

      await confirm(proposal(), options);

      expect(memoryStore.probeLog?.stops).toEqual([4 * GB]);
    },
  );

  it('keeps a stop before one whole chunk out of the log', async () => {
    probeMemory.mockResolvedValueOnce({
      reachedBytes: 64 * MiB - 1,
      stop: 'pressure',
    });
    await confirm(proposal(), {afterRelease: false});
    expect(memoryStore.probeLog?.stops).toEqual([4 * GB]);

    probeMemory.mockResolvedValueOnce({
      reachedBytes: 64 * MiB,
      stop: 'pressure',
    });
    await confirm(proposal(), {afterRelease: false});
    expect(memoryStore.probeLog?.stops).toEqual([4 * GB, 64 * MiB]);
  });

  it('keeps a map failure out of the log', async () => {
    probeMemory.mockResolvedValueOnce({
      reachedBytes: 2 * GB,
      stop: 'map_failed',
    });

    await confirm(proposal(), {afterRelease: false});

    expect(memoryStore.probeLog?.stops).toEqual([4 * GB]);
  });

  it('leaves a resident TTS engine out of the bytes probed', async () => {
    await ttsRuntime.acquire(kokoro, async () => undefined);

    await confirm(proposal(), {afterRelease: false});

    expect(probeMemory).toHaveBeenCalledWith(
      3 * GB,
      ANDROID_AVAILABLE_FLOOR_SHARE,
    );
    expect(TTS_ENGINE_RUNTIME_BYTES.kokoro).toBeGreaterThan(0);
  });
});

describe('largestFittingContext', () => {
  const at = (nCtx: number) =>
    withAdded(residentNow(), {chat: proposeChat(model, {nCtx, draft: null})});

  beforeEach(() => {
    jest
      .spyOn(estimator, 'getModelMemoryRequirement')
      .mockImplementation(
        (_model, _projector, settings) => (settings?.n_ctx ?? 0) * 100_000,
      );
    ttsRuntime._resetForTests();
    runInAction(() => {
      modelStore.loadedModelBytes = undefined;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    ttsRuntime._resetForTests();
  });

  it('offers the largest shorter ladder stop within what the phone gave', () => {
    expect(largestFittingContext(at(16384), 8192 * 100_000)).toBe(8192);
    expect(largestFittingContext(at(16384), 8191 * 100_000)).toBe(6144);
  });

  it('offers nothing when no shorter stop fits or none is shorter', () => {
    expect(largestFittingContext(at(16384), 2047 * 100_000)).toBeNull();
    expect(largestFittingContext(at(2048), Infinity)).toBeNull();
  });

  it('counts only the bytes the stop adds to what is resident', async () => {
    await ttsRuntime.acquire(kokoro, async () => undefined);

    expect(largestFittingContext(at(16384), 4096 * 100_000)).toBe(4096);
  });

  it('offers nothing when the estimator throws', () => {
    jest
      .spyOn(estimator, 'getModelMemoryRequirement')
      .mockImplementation(() => {
        throw new Error('estimator');
      });

    expect(largestFittingContext(at(16384), Infinity)).toBeNull();
  });
});
