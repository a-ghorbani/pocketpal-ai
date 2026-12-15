import {useEffect, useState} from 'react';

import {readTotalMemory} from '../services/memory';
import type {TotalRead} from '../services/memory';

/** The device's total RAM, read once `enabled` turns true. */
export const useTotalMemory = (enabled = true): TotalRead => {
  const [total, setTotal] = useState<TotalRead>({state: 'pending'});
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    readTotalMemory().then(read => !cancelled && setTotal(read));
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return total;
};
