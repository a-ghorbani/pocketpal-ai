import type {MemoryFitStatus} from './types';

export const classify = (
  needBytes: number,
  {fitBytes, totalBytes}: {fitBytes: number; totalBytes: number},
): MemoryFitStatus => {
  if (needBytes <= fitBytes) {
    return 'fits';
  }
  return totalBytes > 0 && needBytes <= totalBytes ? 'tight' : 'wont_fit';
};
