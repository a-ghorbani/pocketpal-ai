import {Platform} from 'react-native';

import DeviceInfo from 'react-native-device-info';

import {modelStore} from '../../store';
import {memoryStore, osBuildId} from '../../store/MemoryStore';
import {
  PRE_PROBE_FIT_MARGIN,
  resolvedWeightBytes,
} from '../../utils/memoryEstimator';
import {ASR_ANDROID_RAM_SHARE, ASR_IOS_CEILING_SHARE} from '../asr/constants';

import type {MemorySet, TotalRead} from './types';

// Below the measured kill line, as a share of total RAM, on the Galaxy S23
// (0.47), Pixel 9 (0.53), OnePlus 6 (~0.67) and iPhone 13 Pro.
export const CAPACITY_PRIOR_SHARE = 0.45;
// The estimate (fit margin included) ran at most 7.1 % above llama.cpp's
// buffers near the RAM lines, so a refused need is really above total RAM.
export const REFUSE_MARGIN = 1.1;

let lastTotalBytes: number | undefined;

const lastRead = (error: unknown): TotalRead =>
  lastTotalBytes === undefined
    ? {state: 'failed', error}
    : {state: 'read', bytes: lastTotalBytes};

/** Total RAM; an unreadable read falls back to the last one this process made. */
export const readTotalMemory = async (): Promise<TotalRead> => {
  try {
    lastTotalBytes = await DeviceInfo.getTotalMemory();
    return {state: 'read', bytes: lastTotalBytes};
  } catch (error) {
    return lastRead(error);
  }
};

/** `readTotalMemory` for a first render, which must not wait for it. */
export const readTotalMemorySync = (): TotalRead => {
  try {
    lastTotalBytes = DeviceInfo.getTotalMemorySync();
    return {state: 'read', bytes: lastTotalBytes};
  } catch (error) {
    return lastRead(error);
  }
};

/**
 * The lowest of the recent pressure-stopped probes on this OS build, else the
 * prior share of total RAM; null when neither is known.
 */
export const capacity = (totalBytes: number | undefined): number | null => {
  const log = memoryStore.probeLog;
  const stops =
    log?.buildId === osBuildId() && Array.isArray(log.stops)
      ? log.stops.filter(
          stop =>
            Number.isFinite(stop) &&
            stop >= 0 &&
            (totalBytes === undefined || stop <= totalBytes),
        )
      : [];
  if (stops.length > 0) {
    return Math.min(...stops);
  }
  return totalBytes === undefined
    ? null
    : Math.floor(CAPACITY_PRIOR_SHARE * totalBytes);
};

/** iOS pages mapped weights from the file, so they never exhaust RAM. */
export const refuseNeed = ({chat}: MemorySet, needBytes: number): number =>
  Platform.OS === 'ios' &&
  chat &&
  'model' in chat &&
  chat.settings?.use_mmap !== 'false'
    ? needBytes - resolvedWeightBytes(chat.model) * PRE_PROBE_FIT_MARGIN
    : needBytes;

export interface Budget {
  fitBytes: number | null;
  totalBytes: number;
}

/** Dictation and voice entry keep their own shares until they probe. */
export const budgetFor = (op: 'speech', total: TotalRead): Budget => {
  const totalBytes = total.state === 'read' ? total.bytes : undefined;
  if (Platform.OS === 'ios') {
    const ceiling = modelStore.availableMemoryCeiling ?? 0;
    return {
      fitBytes: ceiling === 0 ? null : ceiling * ASR_IOS_CEILING_SHARE,
      totalBytes: totalBytes ?? Infinity,
    };
  }
  return totalBytes === undefined
    ? {fitBytes: null, totalBytes: 0}
    : {
        fitBytes: totalBytes * ASR_ANDROID_RAM_SHARE,
        totalBytes,
      };
};
