import {getModelMemoryRequirement} from '../../utils/memoryEstimator';
import {ASR_TIERS} from '../asr/constants';
import {TTS_ENGINE_RUNTIME_BYTES} from '../tts/constants';

import type {ChatComponent, MemorySet, NeedRow} from './types';

const chatBytes = (chat: ChatComponent): number =>
  'residentBytes' in chat
    ? chat.residentBytes
    : getModelMemoryRequirement(
        chat.model,
        chat.projector,
        chat.settings,
        chat.draft,
      );

export const need = (set: MemorySet): {rows: NeedRow[]; needBytes: number} => {
  const rows: NeedRow[] = [];
  if (set.chat) {
    rows.push({kind: 'chat', bytes: chatBytes(set.chat)});
  }
  if (set.stt) {
    rows.push({kind: 'stt', bytes: ASR_TIERS[set.stt].runtimeBytes});
  }
  const ttsBytes = set.tts ? TTS_ENGINE_RUNTIME_BYTES[set.tts] : null;
  if (ttsBytes !== null) {
    rows.push({kind: 'tts', bytes: ttsBytes});
  }
  return {rows, needBytes: rows.reduce((sum, row) => sum + row.bytes, 0)};
};
