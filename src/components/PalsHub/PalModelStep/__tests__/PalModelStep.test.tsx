import React from 'react';
import {runInAction} from 'mobx';

import {render, fireEvent, waitFor} from '../../../../../jest/test-utils';
import {createModel, modelsList} from '../../../../../jest/fixtures/models';

import {PalModelStep} from '../PalModelStep';
import {resolveModelOffer} from '../modelOffer';
import {modelStore} from '../../../../store';
import {checkNow} from '../../../../services/memory';
import {ttsRuntime} from '../../../../services/tts/runtime';
import type {ChatProposal, MemorySet} from '../../../../services/memory';
import {downloadModel} from '../../../../utils/downloadModel';
import {activatePalWithModel} from '../../../../utils/activatePal';
import {getModelMemoryRequirement} from '../../../../utils/memoryEstimator';
import type {Pal} from '../../../../types/pal';
import type {Model} from '../../../../utils/types';

jest.mock('../../../../utils/downloadModel', () => ({
  downloadModel: jest.fn(),
}));
jest.mock('../../../../utils/activatePal', () => ({
  activatePalWithModel: jest.fn().mockResolvedValue(undefined),
}));

const GB = 10 ** 9;

const recommended = createModel({
  id: 'recommended',
  name: 'Recommended',
  size: 1.2 * GB,
});
const smallPreset = createModel({
  id: 'small',
  name: 'Small',
  size: 0.5 * GB,
  isRulePreset: true,
});
const largePreset = createModel({
  id: 'large',
  name: 'Large',
  size: 3 * GB,
  isRulePreset: true,
});
const downloadedOther = createModel({
  id: 'other',
  name: 'Other',
  size: 2 * GB,
  isDownloaded: true,
});

const pal = (defaultModel = recommended): Pal =>
  ({
    type: 'local',
    id: 'local-1',
    name: 'Story Pal',
    systemPrompt: 'You tell stories.',
    isSystemPromptChanged: false,
    useAIPrompt: false,
    parameters: {},
    parameterSchema: [],
    source: 'palshub',
    defaultModel,
  }) as Pal;

const checked = (status: 'fits' | 'tight') => ({
  kind: 'checked',
  status,
  needBytes: 0,
  fitBytes: 0,
  totalBytes: 0,
  rows: [],
});

const fits = (ids: string[]) =>
  (checkNow as jest.Mock).mockImplementation(async (set: MemorySet) =>
    checked(
      ids.includes((set.chat as ChatProposal).model.id) ? 'fits' : 'tight',
    ),
  );

describe('PalModelStep', () => {
  beforeEach(() => {
    runInAction(() => {
      modelStore.models = [
        recommended,
        smallPreset,
        largePreset,
        downloadedOther,
      ];
    });
    fits(['recommended', 'small', 'large', 'other']);
  });

  afterAll(() => {
    runInAction(() => {
      modelStore.models = modelsList;
    });
    (checkNow as jest.Mock).mockResolvedValue(checked('fits'));
  });

  describe('resolveModelOffer', () => {
    it('chooses a downloaded recommended model', async () => {
      runInAction(() => {
        modelStore.models = [{...recommended, isDownloaded: true}];
      });
      await expect(resolveModelOffer(pal())).resolves.toMatchObject({
        kind: 'ready',
        model: {id: 'recommended'},
      });
    });

    it('chooses a downloaded recommended model even when it does not fit', async () => {
      runInAction(() => {
        modelStore.models = [{...recommended, isDownloaded: true}];
      });
      fits([]);
      (checkNow as jest.Mock).mockClear();
      await expect(resolveModelOffer(pal())).resolves.toMatchObject({
        kind: 'ready',
        model: {id: 'recommended'},
      });
      expect(checkNow).not.toHaveBeenCalled();
    });

    it('ranks fitting models and names the none figure by size x 1.2, not the settings-path need', async () => {
      const estimator = jest.requireActual('../../../../utils/memoryEstimator');
      const spy = jest
        .spyOn(estimator, 'getModelMemoryRequirement')
        .mockImplementation((...args: unknown[]) => {
          const [model, , settings] = args as [
            {size: number},
            unknown,
            unknown,
          ];
          return settings ? 100 * GB - model.size : model.size * 1.2;
        });
      try {
        fits(['small', 'large']);
        await expect(resolveModelOffer(pal())).resolves.toMatchObject({
          kind: 'download',
          model: {id: 'large'},
        });

        fits([]);
        await expect(resolveModelOffer(pal())).resolves.toEqual({
          kind: 'none',
          neededBytes: smallPreset.size * 1.2,
        });
      } finally {
        spy.mockRestore();
      }
    });

    it('offers the recommended model when it fits', async () => {
      await expect(resolveModelOffer(pal())).resolves.toMatchObject({
        kind: 'download',
        model: {id: 'recommended'},
      });
    });

    it('falls back to the largest fitting preset or downloaded model', async () => {
      fits(['small', 'other']);
      await expect(resolveModelOffer(pal())).resolves.toMatchObject({
        kind: 'ready',
        model: {id: 'other'},
      });
      fits(['small', 'large']);
      await expect(resolveModelOffer(pal())).resolves.toMatchObject({
        kind: 'download',
        model: {id: 'large'},
      });
    });

    it('checks a model with its refreshed metadata', async () => {
      const refreshed = {
        ...downloadedOther,
        ggufMetadata: {n_layers: 2} as Model['ggufMetadata'],
      };
      const prepare = modelStore.prepareMetadataForCheck as jest.Mock;
      prepare.mockImplementation(async (m: Model) =>
        m.id === downloadedOther.id ? refreshed : m,
      );
      fits(['other']);

      try {
        await resolveModelOffer(pal());

        const estimated = (checkNow as jest.Mock).mock.calls.map(
          ([set]: [MemorySet]) => (set.chat as ChatProposal).model,
        );
        expect(estimated).toContain(refreshed);
        expect(estimated).not.toContain(downloadedOther);
      } finally {
        prepare.mockImplementation(async (m: Model) => m);
      }
    });

    it('never offers a draft-only model, recommended or as the largest fitting one', async () => {
      const draftStub = createModel({
        id: 'ggml-org/Qwen3.5-4B-GGUF/mtp-Qwen3.5-4B-Q4_0.gguf',
        name: 'mtp-Qwen3.5-4B-Q4_0',
        filename: 'mtp-Qwen3.5-4B-Q4_0.gguf',
        size: 5 * GB,
        isRulePreset: true,
        isDownloaded: true,
        ggufMetadata: {
          architecture: 'qwen35',
          n_layers: 33,
          nextn_predict_layers: 1,
          has_trunk: false,
        },
      });
      runInAction(() => {
        modelStore.models = [draftStub, smallPreset, downloadedOther];
      });
      fits([draftStub.id, 'small', 'other']);

      await expect(resolveModelOffer(pal(draftStub))).resolves.toMatchObject({
        kind: 'ready',
        model: {id: 'other'},
      });
    });

    it.each([
      ['a deleted store record', true],
      ['only the copy the Pal saved', false],
    ])(
      'offers to download a default with MTP layers and an unread trunk from %s',
      async (_case, inStore) => {
        const unread = createModel({
          id: 'unsloth/Qwen3.5-0.8B-MTP-GGUF/Qwen3.5-0.8B-Q4_0.gguf',
          filename: 'Qwen3.5-0.8B-Q4_0.gguf',
          size: 0.6 * GB,
          isDownloaded: false,
          ggufMetadata: {
            architecture: 'qwen35',
            n_layers: 25,
            nextn_predict_layers: 1,
          },
        });
        runInAction(() => {
          modelStore.models = inStore ? [unread] : [];
        });
        fits([unread.id]);

        await expect(resolveModelOffer(pal(unread))).resolves.toMatchObject({
          kind: 'download',
          model: {id: unread.id},
        });
      },
    );

    describe('with the real memory check (5 GB line)', () => {
      const projector = createModel({id: 'mmproj', size: 1 * GB});
      const draft = createModel({
        id: 'draft',
        size: 1 * GB,
        isDownloaded: true,
        ggufMetadata: {n_embd: 1024, nextn_predict_layers: 1},
      });
      // 3.5 GB × 1.2 = 4.2 GB fits alone; with 1 GB more it needs 5.4 GB.
      const vision = createModel({
        id: 'vision',
        size: 3.5 * GB,
        supportsMultimodal: true,
        defaultProjectionModel: 'mmproj',
        defaultDraftModel: 'draft',
        ggufMetadata: {n_embd: 1024},
      });
      const originalParams = modelStore.contextInitParams;

      beforeEach(() => {
        (checkNow as jest.Mock).mockImplementation(
          jest.requireActual('../../../../services/memory').checkNow,
        );
        runInAction(() => {
          modelStore.models = [vision, projector, draft, largePreset];
        });
      });

      afterEach(() => {
        (modelStore.getModelVisionPreference as jest.Mock).mockReturnValue(
          true,
        );
        runInAction(() => {
          modelStore.contextInitParams = originalParams;
        });
      });

      it('counts the vision projector', async () => {
        await expect(resolveModelOffer(pal(vision))).resolves.toMatchObject({
          kind: 'download',
          model: {id: 'large'},
        });

        (modelStore.getModelVisionPreference as jest.Mock).mockReturnValue(
          false,
        );
        await expect(resolveModelOffer(pal(vision))).resolves.toMatchObject({
          kind: 'download',
          model: {id: 'vision'},
        });
      });

      it('counts the paired draft', async () => {
        (modelStore.getModelVisionPreference as jest.Mock).mockReturnValue(
          false,
        );
        runInAction(() => {
          modelStore.contextInitParams = {
            ...originalParams,
            speculativeEnabled: true,
          };
        });

        await expect(resolveModelOffer(pal(vision))).resolves.toMatchObject({
          kind: 'download',
          model: {id: 'large'},
        });
      });

      it('counts a loaded TTS engine', async () => {
        // 4 GB × 1.2 = 4.8 GB fits alone, not beside the engine.
        const nearLine = createModel({id: 'near-line', size: 4 * GB});
        runInAction(() => {
          modelStore.models = [nearLine, largePreset];
        });
        await expect(resolveModelOffer(pal(nearLine))).resolves.toMatchObject({
          kind: 'download',
          model: {id: 'near-line'},
        });

        try {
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

          await expect(resolveModelOffer(pal(nearLine))).resolves.toMatchObject(
            {kind: 'download', model: {id: 'large'}},
          );
        } finally {
          ttsRuntime._resetForTests();
        }
      });

      it('skips a model whose check is unavailable', async () => {
        (checkNow as jest.Mock).mockImplementation(async (set: MemorySet) =>
          (set.chat as ChatProposal).model.id === 'vision'
            ? {kind: 'unavailable', error: new Error('estimator')}
            : checked('fits'),
        );

        await expect(resolveModelOffer(pal(vision))).resolves.toMatchObject({
          kind: 'download',
          model: {id: 'large'},
        });
      });
    });

    it('names the smallest preset when nothing fits', async () => {
      fits([]);
      await expect(resolveModelOffer(pal())).resolves.toEqual({
        kind: 'none',
        neededBytes: getModelMemoryRequirement(smallPreset),
      });
    });
  });

  it('enables Start chat for a downloaded model and starts with it', async () => {
    runInAction(() => {
      modelStore.models = [{...recommended, isDownloaded: true}];
    });
    const onChatStarted = jest.fn();
    const {findByTestId, queryByTestId} = render(
      <PalModelStep localPal={pal()} onChatStarted={onChatStarted} />,
      {withNavigation: true},
    );

    const start = await findByTestId('model-step-start-chat');
    expect(queryByTestId('model-step-download')).toBeNull();
    fireEvent.press(start);

    await waitFor(() => {
      expect(activatePalWithModel).toHaveBeenCalledWith(
        expect.objectContaining({id: 'local-1'}),
        expect.anything(),
        expect.objectContaining({id: 'recommended'}),
      );
      expect(onChatStarted).toHaveBeenCalled();
    });
  });

  it('offers a one-tap download with size and keeps Start chat disabled', async () => {
    const {findByTestId, getByText} = render(
      <PalModelStep localPal={pal()} />,
      {
        withNavigation: true,
      },
    );

    const download = await findByTestId('model-step-download');
    expect(getByText('Download · 1.2 GB')).toBeTruthy();
    expect(
      (await findByTestId('model-step-start-chat')).props.accessibilityState
        ?.disabled,
    ).toBe(true);

    fireEvent.press(download);
    expect(downloadModel).toHaveBeenCalledWith(
      expect.objectContaining({id: 'recommended'}),
    );
  });

  it('enables Start chat once the download completes', async () => {
    const {findByTestId} = render(<PalModelStep localPal={pal()} />, {
      withNavigation: true,
    });
    await findByTestId('model-step-download');

    runInAction(() => {
      modelStore.models = modelStore.models.map(m =>
        m.id === 'recommended' ? {...m, isDownloaded: true} : m,
      );
    });

    await waitFor(async () => {
      expect(
        (await findByTestId('model-step-start-chat')).props.accessibilityState
          ?.disabled,
      ).toBe(false);
    });
  });

  it('shows the memory need and no chat when nothing fits', async () => {
    fits([]);
    const {findByTestId, queryByTestId} = render(
      <PalModelStep localPal={pal()} />,
      {withNavigation: true},
    );
    const message = await findByTestId('model-step-too-large');
    expect(message.props.children).toContain('needs a device with at least');
    expect(queryByTestId('model-step-start-chat')).toBeNull();
  });
});
