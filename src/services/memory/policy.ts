import {REFUSE_MARGIN} from './budget';
import type {MemoryFitStatus} from './types';

/** Model loads and the model surfaces: refuse only above physical RAM. */
export const zone = (
  needBytes: number,
  refuseNeedBytes: number,
  {
    capacityBytes,
    totalBytes,
  }: {capacityBytes: number | null; totalBytes: number | undefined},
  acceptedNeedBytes?: number | null,
): MemoryFitStatus => {
  if (
    totalBytes !== undefined &&
    refuseNeedBytes > REFUSE_MARGIN * totalBytes
  ) {
    return 'wont_fit';
  }
  if (capacityBytes !== null && needBytes <= capacityBytes) {
    return 'fits';
  }
  return acceptedNeedBytes != null && needBytes <= acceptedNeedBytes
    ? 'fits'
    : 'check';
};

/** Dictation and voice entry, on their own shares until they probe. */
export const classify = (
  needBytes: number,
  {fitBytes, totalBytes}: {fitBytes: number | null; totalBytes: number},
  acceptedNeedBytes?: number | null,
): MemoryFitStatus => {
  if (fitBytes === null || needBytes <= fitBytes) {
    return 'fits';
  }
  if (totalBytes > 0 && needBytes <= totalBytes) {
    return acceptedNeedBytes != null && needBytes <= acceptedNeedBytes
      ? 'fits'
      : 'check';
  }
  return 'wont_fit';
};
