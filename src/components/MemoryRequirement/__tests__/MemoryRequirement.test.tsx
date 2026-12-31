import React from 'react';
import {runInAction} from 'mobx';

import {render} from '../../../../jest/test-utils';
import {
  basicModel,
  createModel,
  modelsList,
} from '../../../../jest/fixtures/models';

import {modelStore} from '../../../store';
import {ttsRuntime} from '../../../services/tts/runtime';
import {formatBytes} from '../../../utils';
import {getModelMemoryRequirement} from '../../../utils/memoryEstimator';
import {Model} from '../../../utils/types';

import {MemoryRequirement} from '../MemoryRequirement';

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

describe('MemoryRequirement', () => {
  const originalParams = modelStore.contextInitParams;

  afterEach(async () => {
    await ttsRuntime.release();
    runInAction(() => {
      modelStore.deviceTier = null;
      modelStore.models = modelsList;
      modelStore.contextInitParams = originalParams;
    });
  });

  it('shows the estimate including the tier checkpoint budget for an SWA model', () => {
    runInAction(() => {
      modelStore.deviceTier = 'high';
    });
    const withBudget = formatBytes(
      getModelMemoryRequirement(
        swaModel,
        undefined,
        modelStore.memoryEstimateSettings,
      ),
      1,
    );
    const withoutBudget = formatBytes(
      getModelMemoryRequirement(swaModel, undefined, {
        ...modelStore.contextInitParams,
        state_cache_budget_mb: 0,
      }),
      1,
    );

    const {getByTestId} = render(<MemoryRequirement model={swaModel} />);

    expect(withBudget).not.toBe(withoutBudget);
    expect(getByTestId('memory-requirement')).toHaveTextContent(withBudget, {
      exact: false,
    });
  });

  it('counts the paired draft and not a loaded TTS engine', async () => {
    const target = createModel({
      id: 'target',
      size: 2 * 1e9,
      defaultDraftModel: 'draft',
      ggufMetadata: {n_embd: 1024},
    }) as Model;
    const draft = createModel({
      id: 'draft',
      size: 1 * 1e9,
      isDownloaded: true,
      ggufMetadata: {n_embd: 1024, nextn_predict_layers: 1, has_nextn: true},
    });
    runInAction(() => {
      modelStore.models = [target, draft];
      modelStore.contextInitParams = {
        ...originalParams,
        speculativeEnabled: true,
      };
    });
    await ttsRuntime.acquire(
      {
        id: 'kokoro',
        isInstalled: jest.fn(),
        getVoices: jest.fn(),
        loadInto: jest.fn().mockResolvedValue(undefined),
        play: jest.fn(),
        playStreaming: jest.fn(),
        stop: jest.fn(),
      },
      async () => undefined,
    );

    const {getByTestId} = render(<MemoryRequirement model={target} />);

    expect(getByTestId('memory-requirement')).toHaveTextContent(
      formatBytes(3 * 1e9 * 1.2, 1),
      {exact: false},
    );
  });
});
