import {toJS} from 'mobx';

import {LocalCompletionEngine} from '../../api/completionEngines';
import {modelStore} from '../../store';
import {stopQuietly} from '../../utils/stopQuietly';
import {serverBaseParams} from '../localApiServer/chatCompletion';
import {buildChatParams, validateChatRequest} from '../localApiServer/wire';
import {buildSeraphyxRequest} from './request';
import type {SeraphyxMessage, SeraphyxMode} from './request';

export async function completeSeraphyx(
  mode: SeraphyxMode,
  text: string,
  history: readonly SeraphyxMessage[],
  signal: AbortSignal,
): Promise<string> {
  const validated = validateChatRequest(
    buildSeraphyxRequest(mode, text, history),
  );
  if (!validated.ok) {
    throw new Error(validated.error.message);
  }
  if (!(modelStore.engine instanceof LocalCompletionEngine)) {
    throw new Error('Load a downloaded local model first.');
  }
  const lease = modelStore.tryAcquireGeneration();
  if (!lease) {
    throw new Error('Model is busy or unavailable. Try again.');
  }
  const cancel = () => lease.abort();
  const stop = () => stopQuietly(() => lease.engine.stopCompletion());
  try {
    if (!(lease.engine instanceof LocalCompletionEngine)) {
      throw new Error('Remote models are not allowed in Seraphyx.');
    }
    if (signal.aborted || lease.signal.aborted) {
      throw new Error('Generation cancelled.');
    }
    signal.addEventListener('abort', cancel, {once: true});
    lease.signal.addEventListener('abort', stop, {once: true});
    const params = buildChatParams(
      validated.request,
      serverBaseParams(),
      toJS(modelStore.activeModel?.stopWords) ?? [],
    );
    delete params.tools;
    delete params.tool_choice;
    const result = await lease.engine.completion(params);
    if (signal.aborted || lease.signal.aborted || result.interrupted) {
      throw new Error('Generation cancelled.');
    }
    const reply = result.content?.trim();
    if (!reply) {
      throw new Error('No answer returned. Try another local model.');
    }
    return reply;
  } finally {
    signal.removeEventListener('abort', cancel);
    lease.signal.removeEventListener('abort', stop);
    lease.end();
  }
}
