import type {MemoryEstimateSettings} from '../../utils/memoryEstimator';
import type {Model} from '../../utils/types';
import type {AsrTier} from '../asr/types';
import type {EngineId} from '../tts/types';

/** `check`: past capacity, so a load probes before it decides. */
export type MemoryFitStatus = 'fits' | 'check' | 'wont_fit';

export type MemoryOperation = 'load' | 'badge' | 'context' | 'speech';

export type ChatProposal = {
  kind: 'chat';
  model: Model;
  projector?: Model;
  draft?: Model;
  settings?: MemoryEstimateSettings;
};

export type ResidentChat = {kind: 'chat'; residentBytes: number};

export type ChatComponent = ChatProposal | ResidentChat;

export interface MemorySet {
  chat?: ChatComponent;
  stt?: AsrTier;
  tts?: EngineId;
}

export interface NeedRow {
  kind: 'chat' | 'stt' | 'tts';
  bytes: number;
}

export type TotalRead =
  | {state: 'pending'}
  | {state: 'read'; bytes: number}
  | {state: 'failed'; error: unknown};

export type MemoryCheck =
  | {
      kind: 'checked';
      status: MemoryFitStatus;
      needBytes: number;
      /** null: no capacity is known (total RAM unread and no probe log). */
      capacityBytes: number | null;
      /** null: total RAM is unread. */
      totalBytes: number | null;
      rows: NeedRow[];
    }
  | {kind: 'unavailable'; error: unknown};
