import React from 'react';
import {runInAction} from 'mobx';

import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';

import {L10nContext} from '../../../utils';
import {l10n} from '../../../locales';
import {modelStore} from '../../../store';
import {memoryStore, osBuildId} from '../../../store/MemoryStore';
import {Model} from '../../../utils/types';
import * as memoryEstimator from '../../../utils/memoryEstimator';
import {ttsRuntime} from '../../../services/tts/runtime';

import {IncreaseContextSheet} from '../IncreaseContextSheet';

jest.mock('../../../store', () => ({
  modelStore: {
    contextInitParams: {n_ctx: 4096},
    appState: 'active',
    memoryEstimateSettings: {n_ctx: 4096, state_cache_budget_mb: 160},
    setNContext: jest.fn(),
    releaseContext: jest.fn().mockResolvedValue(undefined),
    initContext: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('react-native-device-info', () => ({
  getTotalMemory: jest.fn().mockResolvedValue(12 * 1e9),
  getBuildIdSync: jest.fn(() => 'test-os-build'),
}));

jest.mock('../../Sheet', () => {
  const {View} = require('react-native');
  const Sheet: any = ({children, isVisible}: any) =>
    isVisible ? <View>{children}</View> : null;
  Sheet.ScrollView = ({children}: any) => <View>{children}</View>;
  Sheet.Actions = ({children}: any) => <View>{children}</View>;
  return {Sheet};
});

jest.mock('@react-native-community/slider', () => {
  const {View} = require('react-native');
  return ({
    onValueChange,
    testID,
    accessibilityLabel,
    accessibilityValue,
  }: any) => (
    <View
      testID={testID}
      onValueChange={onValueChange}
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={accessibilityValue}
    />
  );
});

const model = {
  id: 'model-1',
  name: 'Model 1',
  size: 1e8,
  ggufMetadata: {context_length: 32768},
} as unknown as Model;

const probed = (capacityBytes: number) =>
  runInAction(() => {
    memoryStore.probeLog = {buildId: osBuildId(), stops: [capacityBytes]};
  });

const renderSheet = (
  props: Partial<React.ComponentProps<typeof IncreaseContextSheet>> = {},
) =>
  render(
    <L10nContext.Provider value={l10n.en}>
      <IncreaseContextSheet
        isVisible
        model={model}
        currentNCtx={4096}
        onClose={jest.fn()}
        onReloadStart={jest.fn()}
        onReloadResult={jest.fn()}
        onReloadOvertaken={jest.fn()}
        onNewChat={jest.fn()}
        {...props}
      />
    </L10nContext.Provider>,
  );

describe('IncreaseContextSheet', () => {
  let memSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    (modelStore.setNContext as jest.Mock).mockReset();
    (modelStore.releaseContext as jest.Mock).mockResolvedValue(undefined);
    (modelStore.initContext as jest.Mock).mockResolvedValue(undefined);
    probed(8e9);
    // Linear estimate so fit zones are deterministic: 1 GB base + 0.5 GB/4K.
    memSpy = jest
      .spyOn(memoryEstimator, 'getModelMemoryRequirement')
      .mockImplementation(
        (_m, _p, params: any) => 1e9 + (params.n_ctx / 4096) * 0.5e9,
      );
  });

  afterEach(() => {
    memSpy.mockRestore();
  });

  describe('confirm path (restore-on-failure preserved)', () => {
    it('reloads at the chosen n_ctx on confirm', async () => {
      const onReloadResult = jest.fn();
      const {getByTestId} = renderSheet({onReloadResult});
      // Default pick is the smallest fitting stop above current (6144 with the
      // 8 GB ceiling).
      fireEvent.press(getByTestId('increase-context-confirm'));
      await waitFor(() =>
        expect(onReloadResult).toHaveBeenCalledWith(true, 6144, 6144),
      );
      expect(modelStore.setNContext).toHaveBeenCalledWith(6144);
      expect(modelStore.initContext).toHaveBeenCalledTimes(1);
    });

    it('reports the size that loaded when the memory sheet chose a shorter one', async () => {
      (modelStore.initContext as jest.Mock).mockImplementationOnce(async () => {
        runInAction(() => {
          modelStore.activeContextSettings = {
            ...modelStore.contextInitParams,
            n_ctx: 2048,
          };
        });
      });
      const onReloadResult = jest.fn();
      const {getByTestId} = renderSheet({onReloadResult});

      try {
        fireEvent.press(getByTestId('increase-context-confirm'));

        await waitFor(() =>
          expect(onReloadResult).toHaveBeenCalledWith(true, 6144, 2048),
        );
      } finally {
        runInAction(() => {
          modelStore.activeContextSettings = undefined;
        });
      }
    });

    it('re-inits at the prior n_ctx when the reload fails', async () => {
      (modelStore.initContext as jest.Mock)
        .mockRejectedValueOnce(new Error('cancelled'))
        .mockResolvedValueOnce(undefined);
      const onReloadResult = jest.fn();
      const {getByTestId} = renderSheet({onReloadResult});
      fireEvent.press(getByTestId('increase-context-confirm'));

      await waitFor(() =>
        expect(onReloadResult).toHaveBeenCalledWith(false, 6144),
      );
      // Setting restored to the prior n_ctx and the model actually re-loaded.
      expect(modelStore.setNContext).toHaveBeenLastCalledWith(4096);
      expect(modelStore.initContext).toHaveBeenCalledTimes(2);
    });

    it('reloads nothing and reports no result when another load overtook the reload', async () => {
      (modelStore.initContext as jest.Mock).mockResolvedValueOnce(null);
      const onReloadResult = jest.fn();
      const onReloadOvertaken = jest.fn();
      const {getByTestId} = renderSheet({onReloadResult, onReloadOvertaken});

      fireEvent.press(getByTestId('increase-context-confirm'));

      await waitFor(() => expect(onReloadOvertaken).toHaveBeenCalledTimes(1));
      expect(onReloadResult).not.toHaveBeenCalled();
      expect(modelStore.initContext).toHaveBeenCalledTimes(1);
    });

    it('restores the size but loads nothing when the app left during the reload', async () => {
      (modelStore.initContext as jest.Mock).mockImplementationOnce(async () => {
        runInAction(() => {
          modelStore.appState = 'background';
        });
        throw new Error('Model loading cancelled by user');
      });
      const onReloadResult = jest.fn();
      const {getByTestId} = renderSheet({onReloadResult});

      try {
        fireEvent.press(getByTestId('increase-context-confirm'));

        await waitFor(() =>
          expect(onReloadResult).toHaveBeenCalledWith(false, 6144),
        );
        expect(modelStore.setNContext).toHaveBeenLastCalledWith(4096);
        expect(modelStore.initContext).toHaveBeenCalledTimes(1);
      } finally {
        runInAction(() => {
          modelStore.appState = 'active';
        });
      }
    });

    it('reports failure even when the restore re-init also fails', async () => {
      (modelStore.initContext as jest.Mock).mockRejectedValue(
        new Error('still failing'),
      );
      const onReloadResult = jest.fn();
      const {getByTestId} = renderSheet({onReloadResult});
      fireEvent.press(getByTestId('increase-context-confirm'));

      await waitFor(() =>
        expect(onReloadResult).toHaveBeenCalledWith(false, 6144),
      );
      expect(modelStore.setNContext).toHaveBeenLastCalledWith(4096);
    });
  });

  describe('slider and capacity', () => {
    it('updates the chosen size and capacity readout when the slider moves', () => {
      const {getByTestId, getByText} = renderSheet();
      // Move to ladder index 0 (6144, the smallest stop above 4096).
      fireEvent(getByTestId('increase-context-slider'), 'onValueChange', 0);
      expect(getByText('6K  tokens')).toBeTruthy();
      // Confirm label reflects the chosen size.
      expect(getByText('Set to 6K')).toBeTruthy();
    });

    it('caps the ladder at the model max', async () => {
      // Top stop is the model max (32768 → "32K · model max").
      const {findByText} = renderSheet();
      expect(await findByText('32K · model max')).toBeTruthy();
    });

    it('announces the chosen size to screen readers', () => {
      const {getByTestId} = renderSheet();
      const slider = getByTestId('increase-context-slider');
      expect(slider.props.accessibilityLabel).toBe(
        l10n.en.chat.increaseContextSliderA11yLabel,
      );
      // Default pick is 6144 → "6K tokens", not the raw ladder index.
      expect(slider.props.accessibilityValue.text).toBe('6K tokens');
    });
  });

  describe('memory estimate', () => {
    it('sizes each stop with the state checkpoint budget', () => {
      renderSheet();
      expect(memSpy).toHaveBeenCalledWith(
        model,
        undefined,
        expect.objectContaining({n_ctx: 6144, state_cache_budget_mb: 160}),
        undefined,
      );
    });
  });

  describe('three-zone fit', () => {
    it("disables confirm on a won't-fit stop while the sheet stays open", async () => {
      // Ceiling fits the smaller stops (default pick is enabled), total is low
      // so the largest stop is won't-fit.
      probed(2e9);
      const DeviceInfo = require('react-native-device-info');
      DeviceInfo.getTotalMemory.mockResolvedValueOnce(2.2e9);
      const onReloadResult = jest.fn();
      const {getByTestId} = renderSheet({onReloadResult});
      // Default pick (6144) fits → confirm enabled.
      await waitFor(() =>
        expect(
          getByTestId('increase-context-confirm').props.accessibilityState
            .disabled,
        ).toBeFalsy(),
      );
      // Move to the top stop (32768 → 5e9 req) → won't-fit → confirm disabled.
      fireEvent(getByTestId('increase-context-slider'), 'onValueChange', 11);
      await waitFor(() =>
        expect(
          getByTestId('increase-context-confirm').props.accessibilityState
            .disabled,
        ).toBe(true),
      );
      fireEvent.press(getByTestId('increase-context-confirm'));
      expect(onReloadResult).not.toHaveBeenCalled();
    });
  });

  describe('memory module inputs', () => {
    const originalModels = modelStore.models;
    const originalParams = modelStore.contextInitParams;
    const kokoro = {
      id: 'kokoro' as const,
      isInstalled: jest.fn(),
      getVoices: jest.fn(),
      loadInto: jest.fn().mockResolvedValue(undefined),
      play: jest.fn(),
      playStreaming: jest.fn(),
      stop: jest.fn(),
    };

    afterEach(() => {
      ttsRuntime._resetForTests();
      runInAction(() => {
        modelStore.models = originalModels;
        modelStore.contextInitParams = originalParams;
      });
    });

    it('counts a loaded TTS engine and recomputes when it is released', async () => {
      // 8192 needs 2 GB: fits a 2.4 GB line alone, tight with the engine.
      probed(2.4e9);
      const {findByText, getByTestId} = renderSheet();
      fireEvent(getByTestId('increase-context-slider'), 'onValueChange', 1);
      expect(
        await findByText(l10n.en.chat.increaseContextFitsChip),
      ).toBeTruthy();

      await act(() => ttsRuntime.acquire(kokoro, async () => undefined));
      expect(
        await findByText(l10n.en.chat.increaseContextMayNotFitChip),
      ).toBeTruthy();

      await act(() => ttsRuntime.release());
      expect(
        await findByText(l10n.en.chat.increaseContextFitsChip),
      ).toBeTruthy();
    });

    it('counts the paired draft at each stop', async () => {
      // 8192 needs 2 GB alone: fits a 2.8 GB line, tight with a 1 GB draft.
      const draft = {
        id: 'draft',
        isDownloaded: true,
        ggufMetadata: {n_embd: 1024, nextn_predict_layers: 1},
      } as unknown as Model;
      const paired = {
        ...model,
        defaultDraftModel: 'draft',
        ggufMetadata: {context_length: 32768, n_embd: 1024},
      } as unknown as Model;
      runInAction(() => {
        memoryStore.probeLog = {buildId: osBuildId(), stops: [2.8e9]};
        modelStore.models = [paired, draft];
        modelStore.contextInitParams = {
          ...originalParams,
          speculativeEnabled: true,
        };
      });
      memSpy.mockImplementation(
        (_m, _p, params: any, withDraft) =>
          1e9 + (params.n_ctx / 4096) * 0.5e9 + (withDraft ? 1e9 : 0),
      );
      const {findByText, getByTestId, getByText} = renderSheet({
        model: paired,
      });
      fireEvent(getByTestId('increase-context-slider'), 'onValueChange', 1);

      expect(
        await findByText(l10n.en.chat.increaseContextMayNotFitChip),
      ).toBeTruthy();
      expect(getByText(/3 GB RAM/)).toBeTruthy();
    });

    it('offers no stop when every check fails', async () => {
      memSpy.mockImplementation(() => {
        throw new Error('estimator');
      });
      const {findByTestId, queryByTestId} = renderSheet();

      expect(await findByTestId('increase-context-no-fit')).toBeTruthy();
      expect(queryByTestId('increase-context-confirm')).toBeNull();
    });

    it('refuses no stop until total memory is read', async () => {
      // The top stop (5 GB) is above a 1.8 GB line, and above 1.10 × 2 GB.
      probed(1.8e9);
      const DeviceInfo = require('react-native-device-info');
      let resolveTotal: (bytes: number) => void = () => {};
      DeviceInfo.getTotalMemory.mockReturnValueOnce(
        new Promise(resolve => {
          resolveTotal = resolve;
        }),
      );
      const {getByText, findByText, getByTestId} = renderSheet();
      fireEvent(getByTestId('increase-context-slider'), 'onValueChange', 11);
      expect(getByText(l10n.en.chat.increaseContextMayNotFitChip)).toBeTruthy();

      await act(async () => resolveTotal(2e9));
      expect(
        await findByText(l10n.en.chat.increaseContextWontFitChip),
      ).toBeTruthy();
    });

    it("shows a stop whose check fails as won't fit, with no figure", async () => {
      memSpy.mockImplementation((_m, _p, params: any) => {
        if (params.n_ctx > 6144) {
          throw new Error('estimator');
        }
        return 1e9;
      });
      const {getByTestId, findByText, queryByText} = renderSheet();
      fireEvent(getByTestId('increase-context-slider'), 'onValueChange', 1);

      expect(
        await findByText(l10n.en.chat.increaseContextWontFitChip),
      ).toBeTruthy();
      expect(queryByText(/RAM/)).toBeNull();
      expect(
        getByTestId('increase-context-confirm').props.accessibilityState
          .disabled,
      ).toBe(true);
    });
  });

  describe('no-fit state (OOM-safety relocated)', () => {
    it('hides confirm and offers New chat when nothing fits', async () => {
      probed(1);
      const DeviceInfo = require('react-native-device-info');
      DeviceInfo.getTotalMemory.mockResolvedValueOnce(1);
      const onNewChat = jest.fn();
      const {getByTestId, queryByTestId} = renderSheet({onNewChat});
      await waitFor(() =>
        expect(getByTestId('increase-context-no-fit')).toBeTruthy(),
      );
      // Confirm is HIDDEN (not merely disabled); New chat is reachable.
      expect(queryByTestId('increase-context-confirm')).toBeNull();
      fireEvent.press(getByTestId('increase-context-new-chat'));
      expect(onNewChat).toHaveBeenCalledTimes(1);
    });
  });

  describe('arbitrary current n_ctx', () => {
    it('filters the ladder relative to a non-ladder current value', () => {
      const {getByText} = renderSheet({currentNCtx: 250});
      // Smallest ladder stop above 250 is 2048; it fits the 8 GB ceiling, so
      // it is the default pick.
      expect(getByText('2K  tokens')).toBeTruthy();
    });
  });
});
