import {modelStore} from '../../store';
import {resolveDraftCandidate} from '../../store/draftResolution';
import type {Model} from '../../utils/types';
import {ttsRuntime} from '../tts/runtime';

import type {ChatProposal, MemorySet} from './types';

export const residentNow = (): MemorySet => {
  const tts = ttsRuntime.getActiveEngineId();
  return {
    chat: {kind: 'chat', residentBytes: modelStore.loadedModelBytes ?? 0},
    ...(tts !== null && {tts}),
  };
};

export const withAdded = (set: MemorySet, slots: MemorySet): MemorySet => ({
  ...set,
  ...slots,
});

export const pairedDraft = (model: Model): Model | undefined => {
  const candidate = resolveDraftCandidate(
    model,
    modelStore.models,
    modelStore.contextInitParams,
  );
  return candidate.mode === 'paired' ? candidate.draftModel : undefined;
};

/**
 * `draft`: omitted resolves the paired draft the load would use, `null`
 * counts none, a model counts that model.
 */
export const proposeChat = (
  model: Model,
  {
    projector,
    nCtx,
    draft,
  }: {projector?: Model; nCtx?: number; draft?: Model | null} = {},
): ChatProposal => ({
  kind: 'chat',
  model,
  projector,
  draft: draft === undefined ? pairedDraft(model) : (draft ?? undefined),
  settings:
    nCtx === undefined
      ? modelStore.memoryEstimateSettings
      : {...modelStore.memoryEstimateSettings, n_ctx: nCtx},
});
