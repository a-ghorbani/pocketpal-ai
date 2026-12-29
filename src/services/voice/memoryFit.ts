import type {AsrTier} from '../asr/types';
import type {MemoryCheck, MemoryFitStatus} from '../memory';

/** One model's share of `neededBytes`, as the platform's rule counts it. */
export interface VoiceMemoryRow {
  kind: 'chat' | 'stt' | 'tts';
  bytes: number;
}

export interface VoiceMemoryFit {
  status: MemoryFitStatus;
  /** The Whisper tier whose runtime bytes the stt row counts. */
  sttTier: AsrTier;
  breakdown: {
    /** Sums to `neededBytes`. */
    rows: VoiceMemoryRow[];
    neededBytes: number;
    totalBytes: number;
  };
}

/** With no fit line the sheet has nothing to compare, so it shows no rows. */
export const toVoiceMemoryFit = (
  memory: Extract<MemoryCheck, {kind: 'checked'}>,
  sttTier: AsrTier,
): VoiceMemoryFit =>
  memory.capacityBytes === null
    ? {
        status: 'fits',
        sttTier,
        breakdown: {rows: [], neededBytes: 0, totalBytes: 0},
      }
    : {
        status: memory.status,
        sttTier,
        breakdown: {
          rows: memory.rows,
          neededBytes: memory.needBytes,
          totalBytes: memory.totalBytes ?? Infinity,
        },
      };
