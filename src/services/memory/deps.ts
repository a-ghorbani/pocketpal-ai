import {modelStore} from '../../store';
import type {Model} from '../../utils/types';
import {ttsRuntime} from '../tts/runtime';

import {pairedDraft} from './residentSet';

/**
 * Every store and runtime value the budget and the resident set read. An
 * observer calls it in render and spreads it into the deps of the memo or
 * effect that runs the check.
 */
export const memoryDeps = (model?: Model) =>
  [
    modelStore.largestSuccessfulLoad,
    modelStore.availableMemoryCeiling,
    modelStore.loadedModelBytes,
    ttsRuntime.getActiveEngineId(),
    model && pairedDraft(model)?.id,
  ] as const;
