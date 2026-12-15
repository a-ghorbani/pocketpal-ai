import DeviceInfo from 'react-native-device-info';
import {renderHook} from '@testing-library/react-hooks';
import {runInAction} from 'mobx';

import {
  basicModel,
  createModel,
  largeMemoryModel,
  localModel,
  modelsList,
} from '../../../jest/fixtures/models';
import {Platform} from 'react-native';

import {modelStore} from '../../store';
import {memoryStore, osBuildId} from '../../store/MemoryStore';
import {
  getModelMemoryRequirement,
  parseGGUFMetadata,
} from '../../utils/memoryEstimator';
import {CacheType, Model} from '../../utils/types';
import {
  GGUFMemoryFixture,
  ggufFileSize,
  ggufMetadata,
} from '../../../jest/fixtures/ggufMemory';

// Unmock the hook for actual testing
jest.unmock('../useMemoryCheck');

import {useMemoryCheck} from '../useMemoryCheck';
import {checkNow} from '../../services/memory';
import * as memoryBudget from '../../services/memory/budget';
import {ttsRuntime} from '../../services/tts/runtime';
import type {Engine, EngineId} from '../../services/tts/types';

const memory = jest.requireActual('../../services/memory');

const engine = (id: EngineId): Engine => ({
  id,
  isInstalled: jest.fn().mockResolvedValue(true),
  getVoices: jest.fn().mockResolvedValue([]),
  loadInto: jest.fn().mockResolvedValue(undefined),
  play: jest.fn().mockResolvedValue(undefined),
  playStreaming: jest.fn(),
  stop: jest.fn().mockResolvedValue(undefined),
});
const probed = (...stops: number[]) =>
  runInAction(() => {
    memoryStore.probeLog = {buildId: osBuildId(), stops};
  });

const loadFits = async (model: Model) =>
  (await memory.checkNow({chat: memory.proposeChat(model)}, 'load')).status ===
  'fits';

import {l10n, t} from '../../locales';

describe('useMemoryCheck', () => {
  const originalParams = modelStore.contextInitParams;

  beforeEach(() => {
    jest.clearAllMocks();
    (checkNow as jest.Mock).mockImplementation(memory.checkNow);
    ttsRuntime._resetForTests();
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9);
    probed(5 * 1e9);
  });

  afterEach(() => {
    jest.clearAllMocks();
    runInAction(() => {
      modelStore.models = modelsList;
      modelStore.contextInitParams = originalParams;
    });
  });

  it('returns no warning when the need is within the probed capacity', async () => {
    // localModel.size is 2GB, requirement = 2GB × 1.2 = 2.4GB (fallback estimation)
    // 2.4GB <= 5GB → passes
    const {result, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(localModel),
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    expect(result.current).toEqual({
      memoryWarning: '',
      shortMemoryWarning: '',
      multimodalWarning: '',
      fitStatus: 'fits',
    });
  });

  it('returns memory warning when the need exceeds the probed capacity', async () => {
    probed(2 * 1e9);

    // largeMemoryModel.size = totalMemory × 1.1 (from fixture)
    // requirement = size × 1.2 (fallback estimation)
    // This will exceed the 2GB ceiling
    const {result, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(largeMemoryModel),
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    // Should have tight or wont_fit status with appropriate warnings
    expect(result.current.fitStatus).not.toBe('fits');
    expect(result.current.shortMemoryWarning).toBeTruthy();
    expect(result.current.memoryWarning).toContain('needs');
    expect(result.current.multimodalWarning).toBe('');
  });

  it('uses the lowest probe stop on record', async () => {
    probed(5 * 1e9, 2 * 1e9);

    // localModel.size = 2GB, requirement = 2.4GB > 2GB
    const {result, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(localModel),
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    expect(result.current.fitStatus).toBe('check');
  });

  it('uses single estimation function for memory requirement', async () => {
    // The memory requirement is calculated using getModelMemoryRequirement()
    // which applies 1.2× safety margin for fallback (no GGUF metadata)
    // localModel.size = 2GB, requirement = 2GB × 1.2 = 2.4GB
    // capacity = 3GB → 2.4GB <= 3GB → passes
    probed(3 * 1e9);

    const {result, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(localModel),
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    expect(result.current.memoryWarning).toBe('');
    expect(result.current.fitStatus).toBe('fits');

    // Now test that a lower ceiling would fail
    // localModel.size = 2GB, requirement = 2.4GB
    // capacity = 2GB → 2.4GB > 2GB → fails (tight or wont_fit)
    probed(2 * 1e9);

    const {result: result2, waitForNextUpdate: wait2} = renderHook(() =>
      useMemoryCheck(localModel),
    );

    try {
      await wait2();
    } catch {
      // Ignoring timeout
    }

    // Should show memory tight or low memory warning with detailed message
    expect(result2.current.fitStatus).not.toBe('fits');
    expect(result2.current.shortMemoryWarning).toBeTruthy();
    expect(result2.current.memoryWarning).toContain('needs');
  });

  it('returns "May not fit" with the capacity as usable for the check band', async () => {
    probed(2 * 1e9);

    // Mock total memory to be higher than requirement
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9); // 8GB total

    const {result, waitForNextUpdate} = renderHook(
      () => useMemoryCheck(localModel), // 2GB model → 2.4GB requirement
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    // 2.4GB > 2GB capacity, not above 1.10 × 8GB → check
    expect(result.current.fitStatus).toBe('check');
    expect(result.current.shortMemoryWarning).toBe(l10n.en.memory.mayNotFit);
    expect(result.current.memoryWarning).toBe(
      t(l10n.en.memory.memoryUsableMessage, {
        needed: '2.4 GB',
        available: '2 GB',
      }),
    );
  });

  it('shows no usable figure when no capacity is known', async () => {
    runInAction(() => {
      memoryStore.probeLog = undefined;
    });
    const unread = jest
      .spyOn(memoryBudget, 'readTotalMemory')
      .mockResolvedValue({state: 'failed', error: new Error('unreadable')});

    const {result, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(localModel),
    );
    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    } finally {
      unread.mockRestore();
    }

    expect(result.current.fitStatus).toBe('check');
    expect(result.current.shortMemoryWarning).toBe(l10n.en.memory.mayNotFit);
    expect(result.current.memoryWarning).toBe('');
  });

  it('counts the paired draft', async () => {
    // localModel alone: 2GB × 1.2 = 2.4GB fits the 3GB line; with its paired
    // 1GB draft, (2GB + 1GB) × 1.2 = 3.6GB does not.
    probed(3 * 1e9);
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9);
    const target = {
      ...localModel,
      defaultDraftModel: 'draft',
      ggufMetadata: {n_embd: 1024},
    } as Model;
    const draft = createModel({
      id: 'draft',
      size: 1 * 1e9,
      isDownloaded: true,
      ggufMetadata: {n_embd: 1024, nextn_predict_layers: 1},
    });

    const {result: fitsAlone, waitForNextUpdate: waitAlone} = renderHook(() =>
      useMemoryCheck(target),
    );
    try {
      await waitAlone();
    } catch {
      // Ignoring timeout
    }
    expect(fitsAlone.current.fitStatus).toBe('fits');

    runInAction(() => {
      modelStore.models = [target, draft];
      modelStore.contextInitParams = {
        ...modelStore.contextInitParams,
        speculativeEnabled: true,
      };
    });
    const {result: withDraft, waitForNextUpdate: waitDraft} = renderHook(() =>
      useMemoryCheck(target),
    );
    try {
      await waitDraft();
    } catch {
      // Ignoring timeout
    }

    expect(withDraft.current.fitStatus).toBe('check');
    expect(withDraft.current.memoryWarning).toContain('3.6');
  });

  it('re-checks when the paired draft finishes downloading', async () => {
    probed(3 * 1e9);
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9);
    const target = {
      ...localModel,
      defaultDraftModel: 'draft',
      ggufMetadata: {n_embd: 1024},
    } as Model;
    const draft = createModel({
      id: 'draft',
      size: 1 * 1e9,
      isDownloaded: false,
      ggufMetadata: {n_embd: 1024, nextn_predict_layers: 1},
    });
    runInAction(() => {
      modelStore.models = [target, draft];
      modelStore.contextInitParams = {
        ...modelStore.contextInitParams,
        speculativeEnabled: true,
      };
    });

    const {result, rerender, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(target),
    );
    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }
    expect(result.current.fitStatus).toBe('fits');

    runInAction(() => {
      modelStore.models = [target, {...draft, isDownloaded: true}];
    });
    rerender();
    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    expect(result.current.fitStatus).toBe('check');
  });

  it('counts the loaded TTS engine and re-checks when it is released', async () => {
    // 2.4GB need; 2.4GB + the engine is above the 2.5GB line.
    probed(2.5 * 1e9);
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9);
    await ttsRuntime.acquire(engine('kokoro'), async () => undefined);

    const {result, rerender, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(localModel),
    );
    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }
    expect(result.current.fitStatus).toBe('check');

    await ttsRuntime.release();
    rerender();
    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }
    expect(result.current.fitStatus).toBe('fits');
  });

  it('shows no badge and no multimodal warning when the check is unavailable', async () => {
    (checkNow as jest.Mock).mockResolvedValueOnce({
      kind: 'unavailable',
      error: new Error('estimator'),
    });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    const {result, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck({...largeMemoryModel, supportsMultimodal: true}),
    );
    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    expect(result.current).toEqual({
      memoryWarning: '',
      shortMemoryWarning: '',
      multimodalWarning: '',
      fitStatus: 'fits',
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Memory check failed:',
      expect.any(Error),
    );
    consoleErrorSpy.mockRestore();
  });

  it('returns lowMemory for wont_fit status', async () => {
    probed(2 * 1e9);
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(2 * 1e9);
    const os = Platform.OS;
    Platform.OS = 'android';

    const {result, waitForNextUpdate} = renderHook(
      () => useMemoryCheck(localModel), // 2GB model → 2.4GB requirement
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    } finally {
      Platform.OS = os;
    }

    // 2.4GB > 1.10 × 2GB total → wont_fit
    expect(result.current.fitStatus).toBe('wont_fit');
    expect(result.current.shortMemoryWarning).toBe(l10n.en.memory.lowMemory);
  });
  describe('state checkpoint budget', () => {
    const MiB = 1024 * 1024;
    const swaModel: Model = {
      ...basicModel,
      size: 806 * 1e6,
      ggufMetadata: {
        architecture: 'gemma3',
        n_layers: 26,
        n_embd: 1152,
        n_head: 4,
        n_head_kv: 1,
        n_vocab: 262144,
        n_embd_head_k: 256,
        n_embd_head_v: 256,
        sliding_window: 512,
      },
    };
    const baseBytes = () =>
      getModelMemoryRequirement(swaModel, undefined, {
        ...modelStore.contextInitParams,
        state_cache_budget_mb: 0,
      });

    afterEach(() => {
      runInAction(() => {
        modelStore.deviceTier = null;
      });
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9);
    });

    it('re-checks the fit when the device tier changes the budget', async () => {
      // Ceiling sits between base + 64 MiB (low) and base + 160 MiB (mid).
      const ceiling = baseBytes() + 100 * MiB;
      runInAction(() => {
        modelStore.deviceTier = 'low';
      });
      probed(ceiling);

      const {result, rerender, waitForNextUpdate} = renderHook(() =>
        useMemoryCheck(swaModel),
      );
      try {
        await waitForNextUpdate();
      } catch {
        // Ignoring timeout
      }
      expect(result.current.fitStatus).toBe('fits');

      runInAction(() => {
        modelStore.deviceTier = 'mid';
      });
      rerender();
      try {
        await waitForNextUpdate();
      } catch {
        // Ignoring timeout
      }
      expect(result.current.fitStatus).toBe('check');
    });

    it('counts the budget in the load check', async () => {
      const ceiling = baseBytes() + 100 * MiB;
      runInAction(() => {
        modelStore.deviceTier = 'low';
      });
      probed(ceiling);
      expect(await loadFits(swaModel)).toBe(true);

      runInAction(() => {
        modelStore.deviceTier = 'flagship';
      });
      expect(await loadFits(swaModel)).toBe(false);
    });
  });

  describe('models that fit at 2k', () => {
    // Each ceiling is the previous estimate for the model at 2k on Android:
    // (weights + whole-model KV + (vocab + embd) x 512 x 4) x 1.1.
    it.each<[GGUFMemoryFixture, number]>([
      ['LFM2.5-1.2B-Instruct-Q4_K_M', 1251516921.6],
    ])('%s still fits under its previous estimate', async (name, ceiling) => {
      const model: Model = {
        ...basicModel,
        size: ggufFileSize(name),
        ggufMetadata: parseGGUFMetadata(ggufMetadata(name)),
      };
      runInAction(() => {
        modelStore.contextInitParams = {
          ...originalParams,
          n_ctx: 2048,
          n_batch: 512,
          n_ubatch: 512,
          cache_type_k: CacheType.F16,
          cache_type_v: CacheType.F16,
          flash_attn_type: 'off',
        };
      });
      probed(ceiling);

      const {result, waitForNextUpdate} = renderHook(() =>
        useMemoryCheck(model),
      );
      try {
        await waitForNextUpdate();
      } catch {
        // Ignoring timeout
      }

      expect(result.current.fitStatus).toBe('fits');
      expect(await loadFits(model)).toBe(true);
    });
  });
});
