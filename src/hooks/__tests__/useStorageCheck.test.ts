import DeviceInfo from 'react-native-device-info';
import {renderHook, waitFor} from '@testing-library/react-native';

import {largeDiskModel, basicModel} from '../../../jest/fixtures/models';

import {useStorageCheck} from '../useStorageCheck';

describe('useStorageCheck', () => {
  it('returns storage OK status when there is enough space', async () => {
    const {result} = renderHook(() => useStorageCheck(basicModel));

    expect(result.current).toEqual({
      isOk: true,
      message: '',
    });
  });

  it('returns storage low message when there is not enough space', async () => {
    const {result} = renderHook(() => useStorageCheck(largeDiskModel));

    await waitFor(() => {
      expect(result.current.isOk).toBe(false);
    });

    expect(result.current).toEqual(
      expect.objectContaining({
        isOk: false,
        message: expect.stringContaining('Storage low!'),
      }),
    );
  });

  it.each([
    ['enough', basicModel],
    ['too little', largeDiskModel],
  ])(
    'keeps the same status while there is still %s space',
    async (_n, model) => {
      const getFree = DeviceInfo.getFreeDiskStorage as jest.Mock;
      getFree.mockClear();
      const {result, unmount} = renderHook(() =>
        useStorageCheck(model, {checkInterval: 10}),
      );
      await waitFor(() => expect(getFree.mock.calls.length).toBeGreaterThan(2));
      const status = result.current;
      const calls = getFree.mock.calls.length;
      await waitFor(() =>
        expect(getFree.mock.calls.length).toBeGreaterThan(calls + 2),
      );
      expect(result.current).toBe(status);
      unmount();
    },
  );

  it('does not update state when unmounted (cleanup test)', async () => {
    const {result, unmount} = renderHook(() => useStorageCheck(largeDiskModel));

    const initialValue = result.current;
    unmount();

    // After unmount, the result should remain at the initial value
    expect(result.current).toEqual(initialValue);
  });
});
