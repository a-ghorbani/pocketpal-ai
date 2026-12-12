import {formatBytes} from '../formatters';
import {advertisedRamBytes} from '../memoryDisplay';

describe('advertisedRamBytes', () => {
  const GiB = 2 ** 30;

  it.each([
    [15.8e9, '16 GB'],
    [12.1e9, '12 GB'],
    [7.4e9, '8 GB'],
    [5.8e9, '6 GB'],
    [8 * GiB, '8 GB'],
    [6 * GiB, '6 GB'],
    [2.7e9, '3 GB'],
    [1.4 * GiB, '1.5 GB'],
    [40 * GiB, '40 GB'],
  ])('%s bytes reads as %s', (total, expected) => {
    expect(formatBytes(advertisedRamBytes(total), 1)).toBe(expected);
  });
});
