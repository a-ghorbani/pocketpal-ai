import {useState} from 'react';

import {readTotalMemorySync} from '../services/memory';
import type {TotalRead} from '../services/memory';

/** The device's total RAM, read once on mount, before the first render. */
export const useTotalMemory = (): TotalRead => useState(readTotalMemorySync)[0];
