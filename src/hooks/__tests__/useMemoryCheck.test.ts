import DeviceInfo from 'react-native-device-info';
import {renderHook} from '@testing-library/react-hooks';
import {runInAction} from 'mobx';

import {
  basicModel,
  largeMemoryModel,
  localModel,
} from '../../../jest/fixtures/models';
import {modelStore} from '../../store';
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

import {hasEnoughMemory, useMemoryCheck} from '../useMemoryCheck';

import {l10n} from '../../locales';

describe('useMemoryCheck', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Reset calibration data to known state
    runInAction(() => {
      modelStore.availableMemoryCeiling = 5 * 1e9; // 5GB
      modelStore.largestSuccessfulLoad = 4 * 1e9; // 4GB
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('returns no warning when model size is within calibrated ceiling', async () => {
    // localModel.size is 2GB, requirement = 2GB × 1.2 = 2.4GB (fallback estimation)
    // ceiling = max(4GB, 5GB) = 5GB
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

  it('returns memory warning when model size exceeds calibrated ceiling', async () => {
    // Set a low ceiling to trigger warning
    runInAction(() => {
      modelStore.availableMemoryCeiling = 2 * 1e9; // 2GB
      modelStore.largestSuccessfulLoad = 2 * 1e9; // 2GB
    });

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

  it('relies on ModelStore calibration data (no local fallback)', async () => {
    runInAction(() => {
      modelStore.availableMemoryCeiling = 5 * 1e9; // 5GB from store
      modelStore.largestSuccessfulLoad = undefined;
    });

    // localModel.size = 2GB, requirement = 2.4GB
    // availableBytes = max(0, 5GB) = 5GB
    // 2.4GB <= 5GB → fits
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

  it('uses maximum of largestSuccessfulLoad and availableMemoryCeiling', async () => {
    // Set largestSuccessfulLoad higher than availableMemoryCeiling
    runInAction(() => {
      modelStore.availableMemoryCeiling = 2 * 1e9; // 2GB
      modelStore.largestSuccessfulLoad = 5 * 1e9; // 5GB (larger)
    });

    // localModel.size = 2GB, requirement = 2.4GB
    // ceiling = max(2GB, 5GB) = 5GB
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

  it('uses single estimation function for memory requirement', async () => {
    // The memory requirement is calculated using getModelMemoryRequirement()
    // which applies 1.2× safety margin for fallback (no GGUF metadata)
    // localModel.size = 2GB, requirement = 2GB × 1.2 = 2.4GB
    // ceiling = 3GB → 2.4GB <= 3GB → passes
    runInAction(() => {
      modelStore.availableMemoryCeiling = 3 * 1e9;
      modelStore.largestSuccessfulLoad = 3 * 1e9;
    });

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
    // ceiling = 2GB → 2.4GB > 2GB → fails (tight or wont_fit)
    runInAction(() => {
      modelStore.availableMemoryCeiling = 2 * 1e9;
      modelStore.largestSuccessfulLoad = 2 * 1e9;
    });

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

  it('handles errors gracefully when DeviceInfo.getTotalMemory fails on cold start', async () => {
    // Clear calibration data to force cold start path
    runInAction(() => {
      modelStore.availableMemoryCeiling = undefined;
      modelStore.largestSuccessfulLoad = undefined;
    });

    // Make getTotalMemory fail
    (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(
      new Error('Memory error'),
    );

    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    const {result, waitForNextUpdate} = renderHook(() =>
      useMemoryCheck(largeMemoryModel),
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    // Ensure no warnings are shown when there's an error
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

    // Restore mock
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(4 * 1e9);
  });

  it('returns memoryTight for tight status', async () => {
    // Set ceiling so requirement is between available and total
    // This creates a "tight" situation
    runInAction(() => {
      modelStore.availableMemoryCeiling = 2 * 1e9; // 2GB available
      modelStore.largestSuccessfulLoad = 2 * 1e9;
    });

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

    // 2.4GB > 2GB available but < 8GB total → tight
    expect(result.current.fitStatus).toBe('tight');
    expect(result.current.shortMemoryWarning).toBe(l10n.en.memory.memoryTight);
  });

  it('sums a paired draft size into the memory-fit chain', async () => {
    // ceiling/total = 3GB; localModel.size = 2GB → 2.4GB requirement fits alone.
    // A 1GB draft pushes the requirement to (2GB + 1GB) × 1.2 = 3.6GB, which no
    // longer fits — proving the draft size flows through useMemoryCheck →
    // getMemoryFitDetails → getModelMemoryRequirement (the badge/fitStatus chain),
    // not just the hasEnoughMemory chain.
    runInAction(() => {
      modelStore.availableMemoryCeiling = 3 * 1e9;
      modelStore.largestSuccessfulLoad = 3 * 1e9;
    });
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(3 * 1e9);

    const draftModel = {size: 1 * 1e9} as any; // 1GB draft

    const {result: fitsAlone, waitForNextUpdate: waitAlone} = renderHook(() =>
      useMemoryCheck(localModel),
    );
    try {
      await waitAlone();
    } catch {
      // Ignoring timeout
    }
    expect(fitsAlone.current.fitStatus).toBe('fits');

    const {result: withDraft, waitForNextUpdate: waitDraft} = renderHook(() =>
      useMemoryCheck(localModel, undefined, draftModel),
    );
    try {
      await waitDraft();
    } catch {
      // Ignoring timeout
    }

    // Adding the draft alone tips the same target over the ceiling.
    expect(withDraft.current.fitStatus).not.toBe('fits');
    expect(withDraft.current.shortMemoryWarning).toBeTruthy();
  });

  it('returns lowMemory for wont_fit status', async () => {
    // Set ceiling and total memory so requirement exceeds both
    runInAction(() => {
      modelStore.availableMemoryCeiling = 2 * 1e9;
      modelStore.largestSuccessfulLoad = 2 * 1e9;
    });

    // Mock total memory to be less than requirement
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(2 * 1e9); // 2GB total

    const {result, waitForNextUpdate} = renderHook(
      () => useMemoryCheck(localModel), // 2GB model → 2.4GB requirement
    );

    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }

    // 2.4GB > 2GB total → wont_fit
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
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(4 * 1e9);
    });

    it('re-checks the fit when the device tier changes the budget', async () => {
      // Ceiling sits between base + 64 MiB (low) and base + 160 MiB (mid).
      const ceiling = baseBytes() + 100 * MiB;
      runInAction(() => {
        modelStore.deviceTier = 'low';
        modelStore.availableMemoryCeiling = ceiling;
        modelStore.largestSuccessfulLoad = ceiling;
      });
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9);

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
      expect(result.current.fitStatus).toBe('tight');
    });

    it('counts the budget in hasEnoughMemory', async () => {
      const ceiling = baseBytes() + 100 * MiB;
      runInAction(() => {
        modelStore.availableMemoryCeiling = ceiling;
        modelStore.largestSuccessfulLoad = ceiling;
        modelStore.deviceTier = 'low';
      });
      expect(await hasEnoughMemory(swaModel)).toBe(true);

      runInAction(() => {
        modelStore.deviceTier = 'flagship';
      });
      expect(await hasEnoughMemory(swaModel)).toBe(false);
    });
  });

  describe('stored metadata refresh', () => {
    const v1Metadata = {
      architecture: 'lfm2',
      n_layers: 16,
      n_embd: 2048,
      n_head: 32,
      n_head_kv: 32,
      n_vocab: 65536,
      n_embd_head_k: 64,
      n_embd_head_v: 64,
    };
    const downloaded = (metadata?: Model['ggufMetadata']): Model => ({
      ...basicModel,
      isDownloaded: true,
      ggufMetadata: metadata,
    });

    it.each([
      ['missing', undefined],
      ['from an earlier version', v1Metadata],
      [
        'from before lazy tensors were read',
        {...v1Metadata, metadataVersion: 2},
      ],
    ])(
      'reads the header before checking when metadata is %s',
      async (_case, metadata) => {
        const model = downloaded(metadata);

        await hasEnoughMemory(model);

        expect(modelStore.fetchAndPersistGGUFMetadata).toHaveBeenCalledWith(
          model,
        );
      },
    );

    it('does not read the header again when metadata is current', async () => {
      await hasEnoughMemory(downloaded({...v1Metadata, metadataVersion: 3}));

      expect(modelStore.fetchAndPersistGGUFMetadata).not.toHaveBeenCalled();
    });

    it('does not read the header of a model that is not downloaded', async () => {
      await hasEnoughMemory({...downloaded(v1Metadata), isDownloaded: false});

      expect(modelStore.fetchAndPersistGGUFMetadata).not.toHaveBeenCalled();
    });
  });

  describe('models that fit at 2k', () => {
    const originalParams = modelStore.contextInitParams;

    afterEach(() => {
      runInAction(() => {
        modelStore.contextInitParams = originalParams;
      });
    });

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
        modelStore.availableMemoryCeiling = ceiling;
        modelStore.largestSuccessfulLoad = undefined;
      });
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * 1e9);

      const {result, waitForNextUpdate} = renderHook(() =>
        useMemoryCheck(model),
      );
      try {
        await waitForNextUpdate();
      } catch {
        // Ignoring timeout
      }

      expect(result.current.fitStatus).toBe('fits');
      expect(await hasEnoughMemory(model)).toBe(true);
    });
  });
});
