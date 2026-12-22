import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';

import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {memoryStore, osBuildId} from '../../../store/MemoryStore';
import * as estimator from '../../../utils/memoryEstimator';
import {Model} from '../../../utils/types';
import {ASR_TIERS} from '../../asr/constants';
import {TTS_ENGINE_RUNTIME_BYTES} from '../../tts/constants';
import {ttsRuntime} from '../../tts/runtime';
import type {Engine, EngineId} from '../../tts/types';
import {
  CAPACITY_PRIOR_SHARE,
  readTotalMemory,
  readTotalMemorySync,
} from '../budget';
import {check, checkNow} from '../check';
import {need} from '../need';
import {proposeChat, residentNow, withAdded, withTtsSwap} from '../residentSet';
import type {MemoryCheck, TotalRead} from '../types';

const GB = 1e9;
const KOKORO = TTS_ENGINE_RUNTIME_BYTES.kokoro;
const read = (bytes: number): TotalRead => ({state: 'read', bytes});

const model = (overrides: Partial<Model> = {}): Model =>
  createModel({
    id: 'target',
    size: 2 * GB,
    isDownloaded: true,
    ggufMetadata: undefined,
    ...overrides,
  }) as Model;

const engine = (id: EngineId): Engine => ({
  id,
  isInstalled: jest.fn().mockResolvedValue(true),
  getVoices: jest.fn().mockResolvedValue([]),
  loadInto: jest.fn().mockResolvedValue(undefined),
  play: jest.fn().mockResolvedValue(undefined),
  playStreaming: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
});

const loadEngine = (id: EngineId) =>
  ttsRuntime.acquire(engine(id), async () => undefined);

const pairedTarget = model({
  id: 'target',
  defaultDraftModel: 'draft',
  ggufMetadata: {n_embd: 1024} as Model['ggufMetadata'],
});
const draft = model({
  id: 'draft',
  size: 0.5 * GB,
  ggufMetadata: {
    n_embd: 1024,
    nextn_predict_layers: 1,
  } as Model['ggufMetadata'],
});

const calibrate = (availableMemoryCeiling: number | undefined) =>
  runInAction(() => {
    modelStore.availableMemoryCeiling = availableMemoryCeiling;
  });

const probed = (stops: number[] | undefined, buildId = osBuildId()) =>
  runInAction(() => {
    memoryStore.probeLog = stops && {buildId, stops};
  });

describe('memory module', () => {
  const original = {
    models: modelStore.models,
    contextInitParams: modelStore.contextInitParams,
    availableMemoryCeiling: modelStore.availableMemoryCeiling,
  };

  beforeEach(() => {
    ttsRuntime._resetForTests();
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * GB);
    calibrate(2 * GB);
    probed([3 * GB]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    runInAction(() => {
      Object.assign(modelStore, original);
      modelStore.loadedModelBytes = undefined;
    });
  });

  describe('residentNow', () => {
    it('always holds a chat slot, 0 when nothing is loaded', () => {
      expect(residentNow()).toEqual({chat: {kind: 'chat', residentBytes: 0}});
    });

    it('holds the loaded context bytes and the loaded TTS engine', async () => {
      runInAction(() => {
        modelStore.loadedModelBytes = 3 * GB;
      });
      await loadEngine('kokoro');

      expect(residentNow()).toEqual({
        chat: {kind: 'chat', residentBytes: 3 * GB},
        tts: 'kokoro',
      });
    });
  });

  describe('withAdded', () => {
    it('replaces a slot without mutating the set', () => {
      const resident = {
        chat: {kind: 'chat' as const, residentBytes: 1},
        tts: 'kokoro' as const,
      };
      const proposal = proposeChat(model());

      const added = withAdded(resident, {chat: proposal});

      expect(added).toEqual({chat: proposal, tts: 'kokoro'});
      expect(resident.chat.residentBytes).toBe(1);
    });
  });

  describe('withTtsSwap', () => {
    const chat = {kind: 'chat' as const, residentBytes: 1};

    it.each([
      [undefined, 'kitten', 'kitten'],
      [undefined, 'system', 'system'],
      ['kitten', 'kitten', 'kitten'],
      ['kokoro', 'system', 'kokoro'],
      ['kokoro', 'kitten', 'kokoro'],
      ['kitten', 'kokoro', 'kokoro'],
      ['system', 'kitten', 'kitten'],
      ['kokoro', 'supertonic', 'supertonic'],
    ] as const)(
      'with %s loaded and %s chosen, the tts slot is %s',
      (loaded, chosen, slot) => {
        expect(withTtsSwap({chat, tts: loaded}, chosen)).toEqual({
          chat,
          tts: slot,
        });
      },
    );
  });

  describe('proposeChat', () => {
    it('passes the estimate settings object through, n_ctx alone overridden', () => {
      expect(proposeChat(model()).settings).toEqual(
        modelStore.memoryEstimateSettings,
      );
      expect(proposeChat(model(), {nCtx: 8192}).settings).toEqual({
        ...modelStore.memoryEstimateSettings,
        n_ctx: 8192,
      });
    });

    it('resolves the paired draft the load would use', () => {
      runInAction(() => {
        modelStore.models = [pairedTarget, draft];
        modelStore.contextInitParams = {
          ...modelStore.contextInitParams,
          speculativeEnabled: true,
        };
      });

      expect(proposeChat(pairedTarget).draft?.id).toBe(draft.id);
      expect(proposeChat(pairedTarget, {draft: null}).draft).toBeUndefined();
    });

    it('counts no draft when speculative decoding is off', () => {
      runInAction(() => {
        modelStore.models = [pairedTarget, draft];
        modelStore.contextInitParams = {
          ...modelStore.contextInitParams,
          speculativeEnabled: false,
        };
      });

      expect(proposeChat(pairedTarget).draft).toBeUndefined();
    });
  });

  describe('need', () => {
    it('lists chat then tts rows and sums them', () => {
      const proposal = {kind: 'chat' as const, model: model()};

      expect(need({chat: proposal, tts: 'kokoro'})).toEqual({
        rows: [
          {kind: 'chat', bytes: 2 * GB * 1.2},
          {kind: 'tts', bytes: KOKORO},
        ],
        needBytes: 2 * GB * 1.2 + KOKORO,
      });
    });

    it('lists chat, stt and tts rows in that order', () => {
      expect(
        need({
          tts: 'kokoro',
          stt: 'small',
          chat: {kind: 'chat', residentBytes: 5},
        }).rows.map(row => row.kind),
      ).toEqual(['chat', 'stt', 'tts']);
      expect(need({stt: 'small'})).toEqual({
        rows: [{kind: 'stt', bytes: ASR_TIERS.small.runtimeBytes}],
        needBytes: ASR_TIERS.small.runtimeBytes,
      });
    });

    it('adds no row for the system voice', () => {
      expect(
        need({chat: {kind: 'chat', residentBytes: 5}, tts: 'system'}),
      ).toEqual({rows: [{kind: 'chat', bytes: 5}], needBytes: 5});
    });

    it('estimates the whole chat bundle in one call', () => {
      const spy = jest.spyOn(estimator, 'getModelMemoryRequirement');
      const projector = model({id: 'mmproj', size: GB});
      const proposal = proposeChat(model(), {projector, draft});

      need({chat: proposal});

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(
        proposal.model,
        projector,
        proposal.settings,
        draft,
      );
    });
  });

  describe('check', () => {
    const fits = (bytes: number) =>
      jest.spyOn(estimator, 'getModelMemoryRequirement').mockReturnValue(bytes);
    const set = () => ({chat: proposeChat(model())});
    const statusOf = (result: MemoryCheck) =>
      result.kind === 'checked' ? result.status : result.kind;
    const originalOS = Platform.OS;
    const setOS = (os: 'ios' | 'android') =>
      Object.defineProperty(Platform, 'OS', {
        get: () => os,
        configurable: true,
      });
    afterEach(() => setOS(originalOS as 'ios' | 'android'));

    it.each([
      [3 * GB, 'fits'],
      [3 * GB + 1, 'check'],
      [8.8 * GB, 'check'],
      [8.8 * GB + 1, 'wont_fit'],
    ])('need %d against a 3 GB capacity on 8 GB → %s', (bytes, status) => {
      setOS('android');
      fits(bytes);
      expect(check(set(), 'load', read(8 * GB))).toEqual({
        kind: 'checked',
        status,
        needBytes: bytes,
        capacityBytes: 3 * GB,
        totalBytes: 8 * GB,
        rows: [{kind: 'chat', bytes}],
      });
    });

    it('every model surface follows the same line', () => {
      fits(4 * GB);
      const results = (['load', 'badge', 'context'] as const).map(op =>
        check(set(), op, read(8 * GB)),
      );
      expect(results[1]).toEqual(results[0]);
      expect(results[2]).toEqual(results[0]);
    });

    it('capacity is the lowest of the stops logged on this OS build', () => {
      probed([4 * GB, 3.5 * GB, 5 * GB]);
      fits(3.5 * GB);
      expect(check(set(), 'load', read(8 * GB))).toMatchObject({
        status: 'fits',
        capacityBytes: 3.5 * GB,
      });
    });

    it('without stops for this OS build, capacity is the prior share of RAM', () => {
      const prior = Math.floor(CAPACITY_PRIOR_SHARE * 8 * GB);
      fits(prior);
      for (const log of [undefined, [], [GB]]) {
        probed(log, log?.length ? 'previous-build' : osBuildId());
        expect(check(set(), 'load', read(8 * GB))).toMatchObject({
          status: 'fits',
          capacityBytes: prior,
        });
      }
      fits(prior + 1);
      expect(statusOf(check(set(), 'load', read(8 * GB)))).toBe('check');
    });

    it('ignores stored stops outside [0, total RAM]', () => {
      probed([-1, NaN, 9 * GB, '1' as unknown as number, 2 * GB]);
      fits(GB);
      expect(check(set(), 'load', read(8 * GB))).toMatchObject({
        capacityBytes: 2 * GB,
      });
      probed([-1, 9 * GB]);
      expect(check(set(), 'load', read(8 * GB))).toMatchObject({
        capacityBytes: Math.floor(CAPACITY_PRIOR_SHARE * 8 * GB),
      });
    });

    it('an unread total never refuses; with no stops nothing is known to fit', () => {
      fits(100 * GB);
      expect(check(set(), 'load', {state: 'pending'})).toMatchObject({
        status: 'check',
        capacityBytes: 3 * GB,
      });
      probed(undefined);
      fits(GB);
      expect(check(set(), 'load', {state: 'failed', error: 'x'})).toMatchObject(
        {status: 'check', capacityBytes: null},
      );
    });

    it('refuses only above 1.10 × total RAM; equality never refuses', () => {
      setOS('android');
      fits(8.8 * GB);
      expect(statusOf(check(set(), 'load', read(8 * GB)))).toBe('check');
      fits(8.8 * GB + 1);
      expect(statusOf(check(set(), 'load', read(8 * GB)))).toBe('wont_fit');
    });

    it('iOS leaves the mapped weights out of the refusal test only', () => {
      const big = proposeChat(model({size: 6 * GB}));
      fits(12 * GB);
      setOS('ios');
      expect(check({chat: big}, 'load', read(8 * GB))).toMatchObject({
        status: 'check',
        needBytes: 12 * GB,
      });
      for (const use_mmap of ['true', 'smart', undefined]) {
        const chat = {...big, settings: {...big.settings!, use_mmap}};
        expect(statusOf(check({chat} as never, 'load', read(8 * GB)))).toBe(
          'check',
        );
      }
      const unmapped = {
        ...big,
        settings: {...big.settings!, use_mmap: 'false'},
      };
      expect(
        statusOf(check({chat: unmapped} as never, 'load', read(8 * GB))),
      ).toBe('wont_fit');
      setOS('android');
      expect(statusOf(check({chat: big}, 'load', read(8 * GB)))).toBe(
        'wont_fit',
      );
    });

    it('iOS removes the weights row less its lazy tensor, not the file size', () => {
      setOS('ios');
      const lazy = model({
        size: 6 * GB,
        ggufMetadata: {
          architecture: 'gemma4',
          lazy_bytes: 2 * GB,
        } as Model['ggufMetadata'],
      });
      jest.spyOn(estimator, 'resolvedWeightBytes').mockReturnValue(4 * GB);
      fits(8.8 * GB + 4 * GB * 1.05 + 1);
      expect(
        statusOf(check({chat: proposeChat(lazy)}, 'load', read(8 * GB))),
      ).toBe('wont_fit');
      expect(estimator.resolvedWeightBytes).toHaveBeenCalledWith(lazy);
    });

    it('an accepted need fits in the check band, never above RAM', () => {
      setOS('android');
      fits(5 * GB);
      expect(
        check(set(), 'load', read(8 * GB), {acceptedNeedBytes: 5 * GB}),
      ).toMatchObject({status: 'fits'});
      fits(9 * GB);
      expect(
        statusOf(
          check(set(), 'load', read(8 * GB), {acceptedNeedBytes: 20 * GB}),
        ),
      ).toBe('wont_fit');
    });

    it('counts the loaded TTS engine on top of the proposal', async () => {
      fits(3 * GB);
      await loadEngine('kokoro');
      expect(
        check(withAdded(residentNow(), set()), 'badge', read(8 * GB)),
      ).toMatchObject({status: 'check', needBytes: 3 * GB + KOKORO});
    });

    it('returns unavailable when the estimator throws', () => {
      const error = new Error('estimator');
      jest
        .spyOn(estimator, 'getModelMemoryRequirement')
        .mockImplementation(() => {
          throw error;
        });
      expect(check(set(), 'load', read(8 * GB))).toEqual({
        kind: 'unavailable',
        error,
      });
    });
  });

  describe('speech', () => {
    const originalOS = Platform.OS;
    const setOS = (os: 'ios' | 'android') =>
      Object.defineProperty(Platform, 'OS', {
        get: () => os,
        configurable: true,
      });
    const resident = (bytes: number) => ({
      chat: {kind: 'chat' as const, residentBytes: bytes},
    });

    const statusOf = (result: MemoryCheck) =>
      result.kind === 'checked' ? result.status : result.kind;

    afterEach(() => setOS(originalOS as 'ios' | 'android'));

    it('Android: 0.45 of total RAM, tight up to total RAM', () => {
      setOS('android');
      const line = 8 * GB * 0.45;
      expect(check(resident(line), 'speech', read(8 * GB))).toMatchObject({
        status: 'fits',
        capacityBytes: line,
        totalBytes: 8 * GB,
      });
      expect(statusOf(check(resident(line + 1), 'speech', read(8 * GB)))).toBe(
        'check',
      );
      expect(
        statusOf(check(resident(8 * GB + 1), 'speech', read(8 * GB))),
      ).toBe('wont_fit');
    });

    it('Android: an unread total has no fit line and fits', () => {
      setOS('android');
      expect(
        check(resident(20 * GB), 'speech', {state: 'failed', error: 'x'}),
      ).toMatchObject({status: 'fits', capacityBytes: null, totalBytes: null});
    });

    it('iOS: 0.8 of the free memory before any load; total unread is unbounded', () => {
      setOS('ios');
      calibrate(4 * GB);
      const line = 4 * GB * 0.8;
      expect(check(resident(line), 'speech', read(6 * GB))).toMatchObject({
        status: 'fits',
        capacityBytes: line,
      });
      expect(statusOf(check(resident(line + 1), 'speech', read(6 * GB)))).toBe(
        'check',
      );
      expect(
        check(resident(1e15), 'speech', {state: 'failed', error: 'x'}),
      ).toMatchObject({status: 'check', totalBytes: null});
    });

    it.each([undefined, 0])(
      'iOS: a free-memory reading of %s has no fit line and fits',
      ceiling => {
        setOS('ios');
        calibrate(ceiling);
        expect(check(resident(20 * GB), 'speech', read(6 * GB))).toMatchObject({
          status: 'fits',
          capacityBytes: null,
        });
      },
    );

    it('a tight need no larger than the accepted one fits; wont_fit never does', () => {
      setOS('android');
      const total = read(8 * GB);
      const tight = 5 * GB;
      expect(
        check(resident(tight), 'speech', total, {acceptedNeedBytes: tight}),
      ).toMatchObject({status: 'fits', needBytes: tight});
      expect(
        statusOf(
          check(resident(tight + 1), 'speech', total, {
            acceptedNeedBytes: tight,
          }),
        ),
      ).toBe('check');
      expect(
        statusOf(
          check(resident(9 * GB), 'speech', total, {
            acceptedNeedBytes: 20 * GB,
          }),
        ),
      ).toBe('wont_fit');
      expect(
        statusOf(
          check(resident(tight), 'speech', total, {acceptedNeedBytes: null}),
        ),
      ).toBe('check');
    });
  });

  describe('checkNow', () => {
    it('reads the total memory afresh', async () => {
      jest
        .spyOn(estimator, 'getModelMemoryRequirement')
        .mockReturnValue(4 * GB);
      const result = await checkNow({chat: proposeChat(model())}, 'badge');
      expect(result).toMatchObject({status: 'check', totalBytes: 8 * GB});
      expect(DeviceInfo.getTotalMemory).toHaveBeenCalled();
    });

    it('decides on the stored probe log once it has hydrated', async () => {
      jest
        .spyOn(estimator, 'getModelMemoryRequirement')
        .mockReturnValue(4 * GB);
      probed(undefined);
      const hydrated = memoryStore.hydrated;
      let hydrate = () => {};
      memoryStore.hydrated = new Promise(resolve => {
        hydrate = resolve;
      });
      try {
        const result = checkNow({chat: proposeChat(model())}, 'load');
        probed([4 * GB]);
        hydrate();
        expect(await result).toMatchObject({
          status: 'fits',
          capacityBytes: 4 * GB,
        });
      } finally {
        memoryStore.hydrated = hydrated;
      }
    });

    it('uses the last total RAM read when a read fails', async () => {
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValueOnce(6 * GB);
      await readTotalMemory();
      (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(
        new Error('read'),
      );
      expect(await readTotalMemory()).toEqual({state: 'read', bytes: 6 * GB});
    });

    it('reads total RAM without waiting, falling back to the last read', () => {
      (DeviceInfo.getTotalMemorySync as jest.Mock).mockReturnValueOnce(7 * GB);
      expect(readTotalMemorySync()).toEqual({state: 'read', bytes: 7 * GB});
      (DeviceInfo.getTotalMemorySync as jest.Mock).mockImplementationOnce(
        () => {
          throw new Error('read');
        },
      );
      expect(readTotalMemorySync()).toEqual({state: 'read', bytes: 7 * GB});
    });

    it('never rejects: a first total read that fails is reported', async () => {
      const error = new Error('read failed');
      await jest.isolateModulesAsync(async () => {
        const freshDeviceInfo = require('react-native-device-info').default;
        freshDeviceInfo.getTotalMemory.mockRejectedValue(error);
        const fresh = require('../budget');
        expect(await fresh.readTotalMemory()).toEqual({state: 'failed', error});
      });
    });
  });

  describe('on any input', () => {
    const originalOS = Platform.OS;
    const setOS = (os: 'ios' | 'android') =>
      Object.defineProperty(Platform, 'OS', {
        get: () => os,
        configurable: true,
      });
    afterAll(() => setOS(originalOS as 'ios' | 'android'));
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
    const bytes = [0, -1, GB, 3 * GB, 8 * GB, NaN, Infinity, -Infinity];
    const maybe = [undefined, ...bytes];
    const ops = ['load', 'badge', 'context', 'speech'] as const;
    const tiers = [undefined, 'base', 'small', 'large-turbo'] as const;
    const engines = [
      undefined,
      'system',
      'kitten',
      'kokoro',
      'supertonic',
      'phonon',
    ] as const;
    const totals = (): TotalRead =>
      pick<TotalRead>([
        {state: 'pending'},
        {state: 'failed', error: new Error('read')},
        read(pick(bytes)),
      ]);
    const estimate = () => {
      const spy = jest.spyOn(estimator, 'getModelMemoryRequirement');
      if (rand() < 0.3) {
        spy.mockImplementation(() => {
          throw new Error('estimator');
        });
      } else {
        spy.mockReturnValue(pick(bytes));
      }
    };
    const randomSet = () => ({
      chat: pick([
        undefined,
        {kind: 'chat' as const, residentBytes: pick(bytes)},
        proposeChat(rand() < 0.5 ? model() : pairedTarget, {
          projector: rand() < 0.5 ? draft : undefined,
          nCtx: pick([undefined, 0, 512, 131072, NaN]),
        }),
      ]),
      stt: pick(tiers),
      tts: pick(engines),
    });
    const options = () =>
      pick([undefined, {}, {acceptedNeedBytes: pick([null, ...maybe])}]);

    it('check never throws', () => {
      for (let i = 0; i < 500; i++) {
        calibrate(pick(maybe));
        probed(
          pick([undefined, [], [pick(bytes)], [pick(bytes), pick(bytes)]]),
        );
        runInAction(() => {
          modelStore.models = [pairedTarget, draft];
        });
        estimate();
        const set = randomSet();
        const op = pick(ops);
        const total = totals();
        const opts = options();
        setOS(pick(['ios', 'android'] as const));
        expect(() => check(set, op, total, opts)).not.toThrow();
        jest.restoreAllMocks();
      }
    });

    it('checkNow never rejects', async () => {
      for (let i = 0; i < 200; i++) {
        calibrate(pick(maybe));
        probed(pick([undefined, [], [pick(bytes)]]));
        estimate();
        const total = DeviceInfo.getTotalMemory as jest.Mock;
        if (rand() < 0.3) {
          total.mockRejectedValueOnce(new Error('read'));
        } else {
          total.mockResolvedValueOnce(pick(bytes));
        }
        setOS(pick(['ios', 'android'] as const));
        await expect(
          checkNow(randomSet(), pick(ops), options()),
        ).resolves.toHaveProperty('kind');
        jest.restoreAllMocks();
      }
    });
  });
});
