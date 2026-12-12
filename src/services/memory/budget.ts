import {Platform} from 'react-native';

import DeviceInfo from 'react-native-device-info';

import {modelStore} from '../../store';
import {ASR_ANDROID_RAM_SHARE, ASR_IOS_CEILING_SHARE} from '../asr/constants';

import type {MemoryOperation, TotalRead} from './types';

export type Budget =
  | {kind: 'line'; fitBytes: number | null; totalBytes: number}
  | {kind: 'unavailable'; error: unknown};

export const readTotalMemory = async (): Promise<TotalRead> => {
  try {
    return {state: 'read', bytes: await DeviceInfo.getTotalMemory()};
  } catch (error) {
    return {state: 'failed', error};
  }
};

const unread = (total: TotalRead): unknown =>
  total.state === 'failed' ? total.error : new Error('Total memory not read');

export const budgetFor = (op: MemoryOperation, total: TotalRead): Budget => {
  const {largestSuccessfulLoad, availableMemoryCeiling} = modelStore;
  const calibrated =
    largestSuccessfulLoad !== undefined || availableMemoryCeiling !== undefined;
  const calibratedLine = Math.max(
    largestSuccessfulLoad ?? 0,
    availableMemoryCeiling ?? 0,
  );
  const totalBytes = total.state === 'read' ? total.bytes : undefined;

  switch (op) {
    case 'load':
      if (calibrated) {
        return {
          kind: 'line',
          fitBytes: calibratedLine,
          totalBytes: totalBytes ?? Infinity,
        };
      }
      if (totalBytes === undefined) {
        return {kind: 'unavailable', error: unread(total)};
      }
      // Cold start: no calibration data yet, use conservative fallback
      // Use heuristic: min(60% of RAM, RAM - 1.2GB)
      return {
        kind: 'line',
        fitBytes: Math.max(Math.min(totalBytes * 0.6, totalBytes - 1.2e9), 0),
        totalBytes,
      };
    case 'badge':
      if (totalBytes === undefined) {
        return {kind: 'unavailable', error: unread(total)};
      }
      return {kind: 'line', fitBytes: calibratedLine, totalBytes};
    case 'context':
      return {
        kind: 'line',
        fitBytes: calibratedLine,
        totalBytes: totalBytes ?? 0,
      };
    case 'speech':
      if (Platform.OS === 'ios') {
        const ceiling = availableMemoryCeiling ?? 0;
        return {
          kind: 'line',
          fitBytes: ceiling === 0 ? null : ceiling * ASR_IOS_CEILING_SHARE,
          totalBytes: totalBytes ?? Infinity,
        };
      }
      return totalBytes === undefined
        ? {kind: 'line', fitBytes: null, totalBytes: 0}
        : {
            kind: 'line',
            fitBytes: totalBytes * ASR_ANDROID_RAM_SHARE,
            totalBytes,
          };
  }
};
