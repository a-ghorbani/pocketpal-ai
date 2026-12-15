jest.unmock('../../store');
import {initLlama, loadLlamaModelInfo} from 'llama.rn';
import {runInAction} from 'mobx';
import {Alert} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {createModel} from '../../../jest/fixtures/models';
import {checkNow} from '../../services/memory';
import {capacity} from '../../services/memory/budget';
import {zone} from '../../services/memory/policy';
import {ttsRuntime} from '../../services/tts/runtime';
import type {Engine} from '../../services/tts/types';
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
    runInAction(() => {
      memoryStore.probeLog = {buildId: osBuildId(), stops: [3 * GB]};
    });
  });

  afterEach(async () => {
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

    expect(probeMemory).toHaveBeenCalledWith(3 * GB + 1);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('warns when the probe stops on pressure, and Cancel cancels the load', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    stopOnPressure(2 * GB);
    answerAlert(0);

    await expect(load(local())).rejects.toThrow(
      'Model loading cancelled by user',
    );

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().memoryWarningMessage,
      expect.any(Array),
    );
    expect(initLlama).not.toHaveBeenCalled();
    expect(memoryStore.probeLog?.stops).toEqual([3 * GB, 2 * GB]);
  });

  it('loads after Continue on a pressure stop', async () => {
    requirement.mockReturnValue(3 * GB + 1);
    stopOnPressure(2 * GB);
    answerAlert(1);

    await load(local());

    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('releases the loaded model before probing and keeps a stop after release out of the log', async () => {
    const release = jest.fn().mockResolvedValue(undefined);
    (initLlama as jest.Mock).mockResolvedValueOnce({
      release,
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    requirement.mockReturnValue(GB);
    await load(local());
    requirement.mockReturnValue(3 * GB + 1);
    let atProbe: {released: boolean; activeModelId?: string} | undefined;
    probeMemory.mockImplementationOnce(async () => {
      atProbe = {
        released: release.mock.calls.length > 0,
        activeModelId: modelStore.activeModelId,
      };
      return {reachedBytes: 2 * GB, stop: 'pressure'};
    });
    answerAlert(0);

    await expect(
      load(local({id: 'author/repo/next.gguf', name: 'next'})),
    ).rejects.toThrow('Model loading cancelled by user');

    expect(probeMemory).toHaveBeenCalledWith(3 * GB + 1);
    expect(atProbe).toEqual({released: true, activeModelId: undefined});
    expect(memoryStore.probeLog?.stops).toEqual([3 * GB]);
  });

  it('releases a model loaded while the user decided before loading the asked one', async () => {
    const asked = local();
    const other = local({id: 'author/repo/other.gguf', name: 'other'});
    requirement.mockImplementation(model =>
      model.id === asked.id ? 3 * GB + 1 : GB,
    );
    runInAction(() => {
      modelStore.models = [asked, other];
    });
    let answerContinue: (() => void) | undefined;
    alertSpy.mockImplementation((_title, _message, buttons) => {
      answerContinue = () => buttons[1].onPress();
    });
    stopOnPressure(2 * GB);

    const loadingAsked = modelStore.initContext(asked);
    while (!answerContinue) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const releaseOther = jest.fn().mockResolvedValue(undefined);
    (initLlama as jest.Mock).mockResolvedValueOnce({
      release: releaseOther,
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    await modelStore.initContext(other);
    expect(modelStore.activeModelId).toBe(other.id);
    (modelStore as any).pendingModelId = asked.id;
    answerContinue();
    await loadingAsked;

    expect(releaseOther).toHaveBeenCalled();
    expect(modelStore.activeModelId).toBe(asked.id);
    expect(initLlama).toHaveBeenCalledTimes(2);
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
    answerAlert(1);

    await load(local());

    expect(probeMemory).toHaveBeenCalledWith(3 * GB - 100_000_000);
    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().memoryWarningMessage,
      expect.any(Array),
    );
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
    (zone as jest.Mock).mockReturnValue('tight');
    stopOnPressure(GB / 2);
    answerAlert(1);

    await load(local());

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().memoryWarningMessage,
      expect.any(Array),
    );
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
