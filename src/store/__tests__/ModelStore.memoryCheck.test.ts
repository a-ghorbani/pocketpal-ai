jest.unmock('../../store');
import {initLlama, loadLlamaModelInfo} from 'llama.rn';
import {runInAction} from 'mobx';
import {Alert} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {createModel} from '../../../jest/fixtures/models';
import {checkNow} from '../../services/memory';
import {budgetFor} from '../../services/memory/budget';
import {classify} from '../../services/memory/policy';
import {ttsRuntime} from '../../services/tts/runtime';
import type {Engine} from '../../services/tts/types';
import {isHighEndDevice} from '../../utils/deviceCapabilities';
import * as estimator from '../../utils/memoryEstimator';
import {Model, ModelOrigin} from '../../utils/types';
import {modelStore, uiStore} from '..';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../services/memory/budget', () => {
  const actual = jest.requireActual('../../services/memory/budget');
  return {...actual, budgetFor: jest.fn(actual.budgetFor)};
});
jest.mock('../../services/memory/policy', () => {
  const actual = jest.requireActual('../../services/memory/policy');
  return {...actual, classify: jest.fn(actual.classify)};
});
jest.mock('../../utils/deviceCapabilities', () => ({
  ...jest.requireActual('../../utils/deviceCapabilities'),
  isHighEndDevice: jest.fn().mockResolvedValue(true),
}));

const GB = 1e9;
const actualCheckNow = jest.requireActual('../../services/memory').checkNow;
const checkNowMock = checkNow as jest.Mock;
const alerts = () => uiStore.l10n.memory.alerts;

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
      buttons?.[button]?.onPress?.(),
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
    runInAction(() => {
      modelStore.largestSuccessfulLoad = 3 * GB;
      modelStore.availableMemoryCeiling = 3 * GB;
    });
  });

  afterEach(async () => {
    await modelStore.releaseContext().catch(() => undefined);
    jest.restoreAllMocks();
    (budgetFor as jest.Mock).mockImplementation(
      jest.requireActual('../../services/memory/budget').budgetFor,
    );
    (classify as jest.Mock).mockImplementation(
      jest.requireActual('../../services/memory/policy').classify,
    );
    (isHighEndDevice as jest.Mock).mockResolvedValue(true);
    runInAction(() => {
      modelStore.models = [];
      modelStore.activeModelId = undefined;
    });
  });

  it('loads without an alert when the set fits', async () => {
    requirement.mockReturnValue(3 * GB);

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('warns when the set is tight, and Cancel cancels the load', async () => {
    requirement.mockReturnValue(3 * GB + 1);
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
  });

  it('counts a loaded TTS engine beside the model', async () => {
    requirement.mockReturnValue(3 * GB - 100_000_000);
    await ttsRuntime.acquire(kokoro, async () => undefined);
    answerAlert(1);

    await load(local());

    expect(alertSpy).toHaveBeenCalledWith(
      alerts().memoryWarningTitle,
      alerts().memoryWarningMessage,
      expect.any(Array),
    );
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
    [
      'total memory is unreadable on a cold start',
      () => {
        requirement.mockReturnValue(GB);
        runInAction(() => {
          modelStore.largestSuccessfulLoad = undefined;
          modelStore.availableMemoryCeiling = undefined;
        });
        (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValue(
          new Error('read'),
        );
      },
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
      await modelStore.initContext(modelStore.models[0]);

      expect(requirement.mock.calls[0]).toEqual([
        modelStore.models[0],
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

  it('follows the budget alone', async () => {
    requirement.mockReturnValue(100 * GB);
    (budgetFor as jest.Mock).mockReturnValue({
      kind: 'line',
      fitBytes: Infinity,
      totalBytes: 0,
    });

    await load(local());

    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('follows the policy alone', async () => {
    requirement.mockReturnValue(GB);
    (classify as jest.Mock).mockReturnValue('tight');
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
