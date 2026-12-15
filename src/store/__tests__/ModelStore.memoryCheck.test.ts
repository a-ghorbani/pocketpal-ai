jest.unmock('../../store');
import {initLlama, loadLlamaModelInfo} from 'llama.rn';
import {IReactionDisposer, reaction, runInAction} from 'mobx';
import {Alert} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {createModel} from '../../../jest/fixtures/models';
import {answer, cancelOpen, checkNow, tightPrompt} from '../../services/memory';
import type {TightAnswer, TightPrompt} from '../../services/memory';
import {capacity} from '../../services/memory/budget';
import {zone} from '../../services/memory/policy';
import {ttsRuntime} from '../../services/tts/runtime';
import type {Engine} from '../../services/tts/types';
import {ANDROID_AVAILABLE_FLOOR_SHARE} from '../../services/memory/probe';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {isHighEndDevice} from '../../utils/deviceCapabilities';
import * as estimator from '../../utils/memoryEstimator';
import {Model, ModelOrigin} from '../../utils/types';
import {modelStore, uiStore} from '..';
import {memoryStore, osBuildId} from '../MemoryStore';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../services/memory/budget', () => {
  const actual = jest.requireActual('../../services/memory/budget');
  return {...actual, capacity: jest.fn(actual.capacity)};
});
jest.mock('../../services/memory/policy', () => {
  const actual = jest.requireActual('../../services/memory/policy');
  return {...actual, zone: jest.fn(actual.zone)};
});
jest.mock('../../utils/deviceCapabilities', () => ({
  ...jest.requireActual('../../utils/deviceCapabilities'),
  isHighEndDevice: jest.fn().mockResolvedValue(true),
}));

const GB = 1e9;
const actualCheckNow = jest.requireActual('../../services/memory').checkNow;
const checkNowMock = checkNow as jest.Mock;
const alerts = () => uiStore.l10n.memory.alerts;
const probeMemory = NativeHardwareInfo.probeMemory as jest.Mock;
const purgeNativeAllocator =
  NativeHardwareInfo.purgeNativeAllocator as jest.Mock;
const stopOnPressure = (reachedBytes: number) =>
  probeMemory.mockResolvedValueOnce({reachedBytes, stop: 'pressure'});

const local = (overrides: Partial<Model> = {}): Model =>
  createModel({
    id: 'author/repo/target.gguf',
    name: 'target',
    isDownloaded: true,
    isLocal: true,
    origin: ModelOrigin.LOCAL,
    fullPath: '/path/to/target.gguf',
    size: 2 * GB,
    ggufMetadata: {
      architecture: 'llama',
      n_layers: 1,
      n_embd: 1024,
      n_head: 1,
      n_head_kv: 1,
      n_vocab: 1,
      n_embd_head_k: 1,
      n_embd_head_v: 1,
      metadataVersion: estimator.GGUF_METADATA_VERSION,
    },
    ...overrides,
  }) as Model;

const kokoro: Engine = {
  id: 'kokoro',
  isInstalled: jest.fn().mockResolvedValue(true),
  getVoices: jest.fn().mockResolvedValue([]),
  loadInto: jest.fn().mockResolvedValue(undefined),
  play: jest.fn().mockResolvedValue(undefined),
  playStreaming: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
};

describe('load memory check', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  let requirement: jest.SpyInstance;

  const answerAlert = (button: 0 | 1) =>
    alertSpy.mockImplementation((_title, _message, buttons) =>
      (buttons?.[button] ?? buttons?.[0])?.onPress?.(),
    );

  let sheetAnswers: IReactionDisposer | undefined;
  let shown: TightPrompt[];
  const answerSheet = (
    choice: TightAnswer,
    beforeAnswer: () => void = () => undefined,
  ) => {
    sheetAnswers = reaction(tightPrompt, prompt => {
      if (prompt) {
        shown.push(prompt);
        beforeAnswer();
        answer(choice);
      }
    });
  };
  const sheetOpens = () =>
    new Promise<TightPrompt>(resolve => {
      const stop = reaction(tightPrompt, prompt => {
        if (prompt) {
          stop();
          resolve(prompt);
        }
      });
    });

  const load = async (model: Model) => {
    runInAction(() => {
      modelStore.models = [model];
    });
    return modelStore.initContext(model);
  };

  beforeEach(() => {
    ttsRuntime._resetForTests();
    checkNowMock.mockImplementation(actualCheckNow);
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation();
    errorSpy = jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
    requirement = jest.spyOn(estimator, 'getModelMemoryRequirement');
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * GB);
    (initLlama as jest.Mock).mockResolvedValue({
      release: jest.fn().mockResolvedValue(undefined),
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    probeMemory.mockClear();
    purgeNativeAllocator.mockClear();
    shown = [];
    runInAction(() => {
      memoryStore.probeLog = {buildId: osBuildId(), stops: [3 * GB]};
    });
  });

  afterEach(async () => {
    sheetAnswers?.();
    sheetAnswers = undefined;
    cancelOpen();
    await modelStore.releaseContext().catch(() => undefined);
    jest.restoreAllMocks();
    (capacity as jest.Mock).mockImplementation(
      jest.requireActual('../../services/memory/budget').capacity,
    );
    (zone as jest.Mock).mockImplementation(
      jest.requireActual('../../services/memory/policy').zone,
    );
    (isHighEndDevice as jest.Mock).mockResolvedValue(true);
    runInAction(() => {
      modelStore.models = [];
      modelStore.activeModelId = undefined;
    });
  });

  it('loads without an alert or a probe when the set fits', async () => {
    requirement.mockReturnValue(3 * GB);

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
    expect(probeMemory).not.toHaveBeenCalled();
    expect(purgeNativeAllocator).not.toHaveBeenCalled();
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('refuses a set above physical RAM before releasing the loaded model', async () => {
    requirement.mockReturnValue(GB);
    await load(local());
    const loaded = modelStore.context;
    requirement.mockReturnValue(100 * GB);
    answerAlert(0);

    await expect(
      load(local({id: 'author/repo/huge.gguf', name: 'huge'})),
    ).rejects.toThrow('Model loading cancelled by user');

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().refusalMessage,
      [expect.objectContaining({text: uiStore.l10n.common.ok})],
      expect.anything(),
    );
    expect(modelStore.context).toBe(loaded);
    expect(probeMemory).not.toHaveBeenCalled();
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('loads with no alert when the probe reaches the bytes the set adds', async () => {
    requirement.mockReturnValue(3 * GB + 1);

    await load(local());

    expect(probeMemory).toHaveBeenCalledWith(
      3 * GB + 1,
      ANDROID_AVAILABLE_FLOOR_SHARE,
    );
    expect(alertSpy).not.toHaveBeenCalled();
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('asks with the figures when the probe stops on pressure, and Cancel cancels the load', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    stopOnPressure(2 * GB);
    answerSheet('cancel');

    await expect(load(local())).rejects.toThrow(
      'Model loading cancelled by user',
    );

    expect(shown).toEqual([
      {reachedBytes: 2 * GB, neededBytes: 3 * GB + 1, fittingContext: null},
    ]);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(initLlama).not.toHaveBeenCalled();
    expect(modelStore.activeModelId).toBeUndefined();
    expect(memoryStore.probeLog?.stops).toEqual([3 * GB, 2 * GB]);
  });

  it('loads at the current context after Continue anyway', async () => {
    const nCtx = modelStore.contextInitParams.n_ctx;
    requirement.mockReturnValue(3 * GB + 1);
    stopOnPressure(2 * GB);
    answerSheet('continue');

    await load(local());

    expect(initLlama).toHaveBeenCalledTimes(1);
    expect(modelStore.contextInitParams.n_ctx).toBe(nCtx);
  });

  it('asks without figures when the probe could not measure', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    probeMemory.mockResolvedValueOnce({reachedBytes: 0, stop: 'unavailable'});
    answerSheet('continue');

    await load(local());

    expect(shown).toEqual([
      {reachedBytes: null, neededBytes: null, fittingContext: null},
    ]);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  describe('a shorter context', () => {
    const originalParams = modelStore.contextInitParams;

    beforeEach(() => {
      modelStore.setNContext(8192);
      requirement.mockImplementation((_model, _projector, settings) =>
        settings.n_ctx > 2048 ? 3 * GB + 1 : 1.5 * GB,
      );
      stopOnPressure(2 * GB);
    });

    afterEach(() => {
      runInAction(() => {
        modelStore.contextInitParams = originalParams;
      });
    });

    it('is offered when it fits what the phone gave, and Use loads it without a second probe', async () => {
      answerSheet('use');

      await load(local());

      expect(shown[0].fittingContext).toBe(2048);
      expect(modelStore.contextInitParams.n_ctx).toBe(2048);
      expect(probeMemory).toHaveBeenCalledTimes(1);
      expect(initLlama).toHaveBeenCalledTimes(1);
    });

    it('is left alone when another model is picked as the user answers', async () => {
      answerSheet('use', () => {
        (modelStore as any).pendingModelId = 'author/repo/other.gguf';
      });

      await expect(load(local())).resolves.toBeNull();

      expect(modelStore.contextInitParams.n_ctx).toBe(8192);
      expect(initLlama).not.toHaveBeenCalled();
    });
  });

  it('opens no sheet for a load superseded while it probed', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    probeMemory.mockImplementationOnce(async () => {
      (modelStore as any).pendingModelId = 'author/repo/other.gguf';
      return {reachedBytes: 2 * GB, stop: 'pressure'};
    });
    answerSheet('continue');

    await expect(load(local())).resolves.toBeNull();

    expect(shown).toEqual([]);
    expect(initLlama).not.toHaveBeenCalled();
  });

  it('closes an open sheet when the model is ejected', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    stopOnPressure(2 * GB);
    const opened = sheetOpens();

    const loading = load(local()).catch(error => error);
    await opened;
    await modelStore.manualReleaseContext();

    expect(await loading).toEqual(new Error('Model loading cancelled by user'));
    expect(tightPrompt()).toBeNull();
    expect(initLlama).not.toHaveBeenCalled();
  });

  it('closes an open sheet when another model is picked, and loads that one', async () => {
    const other = local({id: 'author/repo/other.gguf', name: 'other'});
    requirement.mockImplementation(model =>
      model.id === other.id ? GB : 3 * GB + 1,
    );
    runInAction(() => {
      modelStore.models = [local(), other];
    });
    stopOnPressure(2 * GB);
    const opened = sheetOpens();

    const loading = modelStore.initContext(local()).catch(error => error);
    await opened;
    await modelStore.initContext(other);

    expect(await loading).toEqual(new Error('Model loading cancelled by user'));
    expect(tightPrompt()).toBeNull();
    expect(modelStore.activeModelId).toBe(other.id);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('loads nothing when a benchmark starts while the sheet is open', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    stopOnPressure(2 * GB);
    answerSheet('continue', () => {
      runInAction(() => {
        modelStore.benchmarkActive = true;
      });
    });

    try {
      await expect(load(local())).resolves.toBeNull();
      expect(initLlama).not.toHaveBeenCalled();
    } finally {
      runInAction(() => {
        modelStore.benchmarkActive = false;
      });
    }
  });

  it('releases the loaded model and purges the allocator before probing, and keeps that stop out of the log', async () => {
    const release = jest.fn().mockResolvedValue(undefined);
    (initLlama as jest.Mock).mockResolvedValueOnce({
      release,
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    requirement.mockReturnValue(GB);
    await load(local());
    requirement.mockReturnValue(3 * GB + 1);
    let releasedAtPurge: boolean | undefined;
    purgeNativeAllocator.mockImplementationOnce(async () => {
      releasedAtPurge = release.mock.calls.length > 0;
      return {purged: true, rss_kb_before: 0, rss_kb_after: 0};
    });
    let atProbe:
      | {released: boolean; purged: boolean; activeModelId?: string}
      | undefined;
    probeMemory.mockImplementationOnce(async () => {
      atProbe = {
        released: release.mock.calls.length > 0,
        purged: purgeNativeAllocator.mock.calls.length > 0,
        activeModelId: modelStore.activeModelId,
      };
      return {reachedBytes: 2 * GB, stop: 'pressure'};
    });
    answerSheet('cancel');

    await expect(
      load(local({id: 'author/repo/next.gguf', name: 'next'})),
    ).rejects.toThrow('Model loading cancelled by user');

    expect(probeMemory).toHaveBeenCalledWith(
      3 * GB + 1,
      ANDROID_AVAILABLE_FLOOR_SHARE,
    );
    expect(releasedAtPurge).toBe(true);
    expect(atProbe).toEqual({
      released: true,
      purged: true,
      activeModelId: undefined,
    });
    expect(memoryStore.probeLog?.stops).toEqual([3 * GB]);
  });

  it('releases a model loaded between the answer and the load', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    stopOnPressure(2 * GB);
    const releaseOther = jest.fn().mockResolvedValue(undefined);
    answerSheet('continue', () => {
      (modelStore as any).runInContextMutex(async () =>
        runInAction(() => {
          modelStore.context = {release: releaseOther} as any;
          modelStore.activeModelId = 'author/repo/other.gguf';
        }),
      );
    });

    await load(local());

    expect(releaseOther).toHaveBeenCalled();
    expect(modelStore.activeModelId).toBe(local().id);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('still probes when the allocator purge fails', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    purgeNativeAllocator.mockRejectedValueOnce(new Error('purge'));

    await load(local());

    expect(probeMemory).toHaveBeenCalledTimes(1);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('cancels the load with no alert when the app leaves during the probe', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    probeMemory.mockResolvedValueOnce({reachedBytes: GB, stop: 'cancelled'});

    await expect(load(local())).rejects.toThrow(
      'Model loading cancelled by user',
    );

    expect(alertSpy).not.toHaveBeenCalled();
    expect(initLlama).not.toHaveBeenCalled();
  });

  it('counts a loaded TTS engine beside the model and keeps its stop out of the log', async () => {
    requirement.mockReturnValue(3 * GB - 100_000_000);
    await ttsRuntime.acquire(kokoro, async () => undefined);
    stopOnPressure(2 * GB);
    answerSheet('continue');

    await load(local());

    expect(probeMemory).toHaveBeenCalledWith(
      3 * GB - 100_000_000,
      ANDROID_AVAILABLE_FLOOR_SHARE,
    );
    expect(shown).toHaveLength(1);
    expect(memoryStore.probeLog?.stops).toEqual([3 * GB]);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'the estimator throws',
      () =>
        requirement.mockImplementation(() => {
          throw new Error('estimator');
        }),
    ],
    [
      'the check rejects',
      () => checkNowMock.mockRejectedValue(new Error('check')),
    ],
  ])('loads with no memory alert when %s', async (_case, fail) => {
    fail();

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      'Memory check failed:',
      expect.any(Error),
    );
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('still shows the multimodal warning when the memory check fails', async () => {
    requirement.mockImplementation(() => {
      throw new Error('estimator');
    });
    (isHighEndDevice as jest.Mock).mockResolvedValue(false);
    answerAlert(1);
    const projector = createModel({
      id: 'author/repo/mmproj.gguf',
      isDownloaded: true,
      isLocal: true,
      origin: ModelOrigin.LOCAL,
      fullPath: '/path/to/mmproj.gguf',
    }) as Model;
    const model = local({
      supportsMultimodal: true,
      defaultProjectionModel: projector.id,
    });
    runInAction(() => {
      modelStore.models = [model, projector];
    });

    await modelStore.initContext(model);

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().multimodalWarningTitle,
      alerts().multimodalWarningMessage,
      expect.any(Array),
    );
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('asks about multimodal after a probe that fits', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    (isHighEndDevice as jest.Mock).mockResolvedValue(false);
    answerAlert(1);
    const projector = createModel({
      id: 'author/repo/mmproj.gguf',
      isDownloaded: true,
      isLocal: true,
      origin: ModelOrigin.LOCAL,
      fullPath: '/path/to/mmproj.gguf',
    }) as Model;
    const model = local({
      supportsMultimodal: true,
      defaultProjectionModel: projector.id,
    });
    runInAction(() => {
      modelStore.models = [model, projector];
    });

    await modelStore.initContext(model);

    expect(probeMemory).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith(
      alerts().multimodalWarningTitle,
      alerts().multimodalWarningMessage,
      expect.any(Array),
    );
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('estimates the model with its projector and the estimate settings', async () => {
    requirement.mockReturnValue(GB);
    const projector = createModel({
      id: 'author/repo/mmproj.gguf',
      isDownloaded: true,
      isLocal: true,
      origin: ModelOrigin.LOCAL,
      fullPath: '/path/to/mmproj.gguf',
    }) as Model;
    const model = local({
      supportsMultimodal: true,
      defaultProjectionModel: projector.id,
    });
    (model.ggufMetadata as any).future_bytes = 123;
    const originalParams = modelStore.contextInitParams;
    runInAction(() => {
      modelStore.models = [model, projector];
      modelStore.contextInitParams = {
        ...originalParams,
        future_setting: 'on',
      } as typeof originalParams;
    });

    try {
      await modelStore.initContext(model);

      expect(requirement.mock.calls[0]).toEqual([
        model,
        projector,
        modelStore.memoryEstimateSettings,
        undefined,
      ]);
      expect(requirement.mock.calls[0][2]).toMatchObject({
        future_setting: 'on',
      });
      expect(requirement.mock.calls[0][0].ggufMetadata).toMatchObject({
        future_bytes: 123,
      });
    } finally {
      runInAction(() => {
        modelStore.contextInitParams = originalParams;
      });
    }
  });

  it('estimates the model with its paired draft', async () => {
    requirement.mockReturnValue(GB);
    const draft = local({
      id: 'author/repo/mtp-draft.gguf',
      name: 'mtp-draft',
      fullPath: '/path/to/mtp-draft.gguf',
      size: 0.1 * GB,
      ggufMetadata: {
        ...local().ggufMetadata!,
        nextn_predict_layers: 1,
      },
    });
    const model = local({defaultDraftModel: draft.id});
    const originalParams = modelStore.contextInitParams;
    runInAction(() => {
      modelStore.models = [model, draft];
      modelStore.contextInitParams = {
        ...originalParams,
        speculativeEnabled: true,
      };
    });

    try {
      await modelStore.initContext(model);

      expect(requirement.mock.calls[0][0]).toMatchObject({id: model.id});
      expect(requirement.mock.calls[0][3]).toMatchObject({id: draft.id});
      expect(initLlama).toHaveBeenCalledTimes(1);
    } finally {
      runInAction(() => {
        modelStore.contextInitParams = originalParams;
      });
    }
  });

  it('estimates the model with its refreshed metadata', async () => {
    requirement.mockReturnValue(GB);
    (loadLlamaModelInfo as jest.Mock).mockResolvedValue({
      'general.architecture': 'llama',
      'llama.block_count': '4',
      'llama.embedding_length': '2048',
      'llama.attention.head_count': '8',
    });
    const stale = local({
      ggufMetadata: {...local().ggufMetadata!, metadataVersion: 1},
    });
    runInAction(() => {
      modelStore.models = [stale];
    });

    await modelStore.initContext(modelStore.models[0]);

    expect(requirement.mock.calls[0][0].ggufMetadata).toMatchObject({
      n_layers: 4,
      metadataVersion: estimator.GGUF_METADATA_VERSION,
    });
  });

  it('follows the capacity alone', async () => {
    requirement.mockReturnValue(5 * GB);
    (capacity as jest.Mock).mockReturnValue(Infinity);

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
    expect(probeMemory).not.toHaveBeenCalled();
  });

  it('follows the policy alone', async () => {
    requirement.mockReturnValue(GB);
    (zone as jest.Mock).mockReturnValue('check');
    stopOnPressure(GB / 2);
    answerSheet('continue');

    await load(local());

    expect(shown).toHaveLength(1);
  });

  describe('prepareMetadataForCheck', () => {
    it('reads a missing header and returns the store record', async () => {
      (loadLlamaModelInfo as jest.Mock).mockResolvedValue({});
      const model = local({ggufMetadata: undefined});
      runInAction(() => {
        modelStore.models = [model];
      });

      const prepared = await modelStore.prepareMetadataForCheck({...model});

      expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
      expect(prepared).toBe(modelStore.models[0]);
    });

    it('re-reads a header stored before lazy tensors were read', async () => {
      (loadLlamaModelInfo as jest.Mock).mockResolvedValue({});
      const base = local();
      const model = local({
        ggufMetadata: {...base.ggufMetadata!, metadataVersion: 2},
      });
      runInAction(() => {
        modelStore.models = [model];
      });

      await modelStore.prepareMetadataForCheck({...model});

      expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
    });

    it('leaves a record with current metadata, or not downloaded, alone', async () => {
      const current = local();
      const notDownloaded = local({
        ggufMetadata: undefined,
        isDownloaded: false,
      });

      expect(await modelStore.prepareMetadataForCheck(current)).toBe(current);
      expect(await modelStore.prepareMetadataForCheck(notDownloaded)).toBe(
        notDownloaded,
      );
      expect(loadLlamaModelInfo).not.toHaveBeenCalled();
    });
  });
});
