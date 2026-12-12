import type {MemoryFitStatus} from './types';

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
      : 'tight';
  }
  return 'wont_fit';
};
