import {modelStore} from '../../store';
import {resolveDraftCandidate} from '../../store/draftResolution';
import type {Model} from '../../utils/types';
import {TTS_ENGINE_RUNTIME_BYTES} from '../tts/constants';
import {ttsRuntime} from '../tts/runtime';
import type {EngineId} from '../tts/types';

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

const engineBytes = (engine: EngineId | undefined): number =>
  engine ? (TTS_ENGINE_RUNTIME_BYTES[engine] ?? 0) : 0;

/**
 * The tts slot at a swap's peak: the outgoing engine stays loaded until the
 * incoming one replaces it, so the larger of the two counts.
 */
export const withTtsSwap = (set: MemorySet, engine: EngineId): MemorySet => ({
  ...set,
  tts: engineBytes(set.tts) > engineBytes(engine) ? set.tts : engine,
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
