import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';

import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import * as estimator from '../../../utils/memoryEstimator';
import {Model} from '../../../utils/types';
import {ASR_TIERS} from '../../asr/constants';
import {TTS_ENGINE_RUNTIME_BYTES} from '../../tts/constants';
import {ttsRuntime} from '../../tts/runtime';
import type {Engine, EngineId} from '../../tts/types';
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
    has_nextn: true,
  } as Model['ggufMetadata'],
});

const calibrate = (
  largestSuccessfulLoad: number | undefined,
  availableMemoryCeiling: number | undefined,
) =>
  runInAction(() => {
    modelStore.largestSuccessfulLoad = largestSuccessfulLoad;
    modelStore.availableMemoryCeiling = availableMemoryCeiling;
  });

describe('memory module', () => {
  const original = {
    models: modelStore.models,
    contextInitParams: modelStore.contextInitParams,
    largestSuccessfulLoad: modelStore.largestSuccessfulLoad,
    availableMemoryCeiling: modelStore.availableMemoryCeiling,
  };

  beforeEach(() => {
    ttsRuntime._resetForTests();
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * GB);
    calibrate(3 * GB, 2 * GB);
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

    it.each([
      [3 * GB, 'fits'],
      [3 * GB + 1, 'tight'],
      [8 * GB, 'tight'],
      [8 * GB + 1, 'wont_fit'],
    ])('load: need %d against the calibrated line → %s', (bytes, status) => {
      fits(bytes);
      expect(check(set(), 'load', read(8 * GB))).toEqual({
        kind: 'checked',
        status,
        needBytes: bytes,
        fitBytes: 3 * GB,
        totalBytes: 8 * GB,
        rows: [{kind: 'chat', bytes}],
      });
    });

    it('load: cold start falls back to min(60% of RAM, RAM - 1.2 GB)', () => {
      calibrate(undefined, undefined);
      fits(4.8 * GB);
      expect(check(set(), 'load', read(8 * GB))).toMatchObject({
        status: 'fits',
        fitBytes: 4.8 * GB,
      });
      expect(check(set(), 'load', read(2.5 * GB))).toMatchObject({
        status: 'wont_fit',
        fitBytes: 1.3 * GB,
      });
    });

    it('load: an unread total is unavailable only when cold', () => {
      fits(4 * GB);
      expect(check(set(), 'load', {state: 'pending'})).toMatchObject({
        status: 'tight',
        totalBytes: Infinity,
      });
      calibrate(undefined, undefined);
      expect(check(set(), 'load', {state: 'pending'}).kind).toBe('unavailable');
    });

    it('badge: unavailable until the total is read; 0 line when cold', () => {
      fits(GB);
      expect(check(set(), 'badge', {state: 'failed', error: 'x'})).toEqual({
        kind: 'unavailable',
        error: 'x',
      });
      calibrate(undefined, undefined);
      expect(check(set(), 'badge', read(8 * GB))).toMatchObject({
        status: 'tight',
        fitBytes: 0,
      });
    });

    it('context: an unread or failed total leaves no tight zone', () => {
      fits(4 * GB);
      expect(check(set(), 'context', {state: 'pending'}).kind).toBe('checked');
      expect(check(set(), 'context', {state: 'pending'})).toMatchObject({
        status: 'wont_fit',
        totalBytes: 0,
      });
      expect(
        check(set(), 'context', {state: 'failed', error: 'x'}),
      ).toMatchObject({status: 'wont_fit'});
      expect(check(set(), 'context', read(8 * GB))).toMatchObject({
        status: 'tight',
      });
    });

    it('counts the loaded TTS engine on top of the proposal', async () => {
      fits(3 * GB);
      await loadEngine('kokoro');
      expect(
        check(withAdded(residentNow(), set()), 'badge', read(8 * GB)),
      ).toMatchObject({status: 'tight', needBytes: 3 * GB + KOKORO});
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
        fitBytes: line,
        totalBytes: 8 * GB,
      });
      expect(statusOf(check(resident(line + 1), 'speech', read(8 * GB)))).toBe(
        'tight',
      );
      expect(
        statusOf(check(resident(8 * GB + 1), 'speech', read(8 * GB))),
      ).toBe('wont_fit');
    });

    it('Android: an unread total has no fit line and fits', () => {
      setOS('android');
      expect(
        check(resident(20 * GB), 'speech', {state: 'failed', error: 'x'}),
      ).toMatchObject({status: 'fits', fitBytes: null, totalBytes: 0});
    });

    it('iOS: 0.8 of the free memory before any load; total unread is unbounded', () => {
      setOS('ios');
      calibrate(9 * GB, 4 * GB);
      const line = 4 * GB * 0.8;
      expect(check(resident(line), 'speech', read(6 * GB))).toMatchObject({
        status: 'fits',
        fitBytes: line,
      });
      expect(statusOf(check(resident(line + 1), 'speech', read(6 * GB)))).toBe(
        'tight',
      );
      expect(
        check(resident(1e15), 'speech', {state: 'failed', error: 'x'}),
      ).toMatchObject({status: 'tight', totalBytes: Infinity});
    });

    it.each([undefined, 0])(
      'iOS: a free-memory reading of %s has no fit line and fits',
      ceiling => {
        setOS('ios');
        calibrate(5 * GB, ceiling);
        expect(check(resident(20 * GB), 'speech', read(6 * GB))).toMatchObject({
          status: 'fits',
          fitBytes: null,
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
      ).toBe('tight');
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
      ).toBe('tight');
    });
  });

  describe('checkNow', () => {
    it('reads the total memory afresh', async () => {
      jest
        .spyOn(estimator, 'getModelMemoryRequirement')
        .mockReturnValue(4 * GB);
      const result = await checkNow({chat: proposeChat(model())}, 'badge');
      expect(result).toMatchObject({status: 'tight', totalBytes: 8 * GB});
      expect(DeviceInfo.getTotalMemory).toHaveBeenCalled();
    });

    it('never rejects: a cold load with a failed total read is unavailable', async () => {
      calibrate(undefined, undefined);
      const error = new Error('read failed');
      (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValue(error);
      const result: MemoryCheck = await checkNow(
        {chat: proposeChat(model())},
        'load',
      );
      expect(result).toEqual({kind: 'unavailable', error});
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
        calibrate(pick(maybe), pick(maybe));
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
        calibrate(pick(maybe), pick(maybe));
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
