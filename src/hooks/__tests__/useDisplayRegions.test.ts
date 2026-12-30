import * as React from 'react';

import {act, renderHook} from '@testing-library/react-native';

import type {DisplayRegions} from '../../specs/NativeDisplayRegions';

const closed: DisplayRegions = {
  status: {x: 382, y: 0, width: 84, height: 174},
  fold: null,
};
const open: DisplayRegions = {
  status: {x: 867, y: 0, width: 84, height: 124},
  fold: null,
};

const mockRemove = jest.fn();
let mockRegions: DisplayRegions = closed;
let mockEmit: ((next: DisplayRegions) => void) | undefined;

const loadHook = (nativeModule: object | null) => {
  let hook!: typeof import('../useDisplayRegions');
  jest.isolateModules(() => {
    jest.doMock('../../specs/NativeDisplayRegions', () => ({
      __esModule: true,
      default: nativeModule,
    }));
    // The hook has to run on the renderer's copy of React.
    jest.doMock('react', () => React);
    const {NativeEventEmitter} = require('react-native');
    NativeEventEmitter.mockImplementation(() => ({
      addListener: (_: string, listener: typeof mockEmit) => {
        mockEmit = listener;
        return {remove: mockRemove};
      },
    }));
    hook = require('../useDisplayRegions');
  });
  return hook.useDisplayRegions;
};

describe('useDisplayRegions', () => {
  beforeEach(() => {
    mockRegions = closed;
    mockEmit = undefined;
    mockRemove.mockClear();
  });

  it('reports no region where the system has no such module', () => {
    const useDisplayRegions = loadHook(null);

    const {result} = renderHook(() => useDisplayRegions());

    expect(result.current).toEqual({status: null, fold: null});
  });

  it('starts with the current regions and follows them', () => {
    const useDisplayRegions = loadHook({getRegions: () => mockRegions});

    const {result, unmount} = renderHook(() => useDisplayRegions());
    expect(result.current).toEqual(closed);

    act(() => mockEmit!(open));
    expect(result.current).toEqual(open);

    unmount();
    expect(mockRemove).toHaveBeenCalledTimes(1);
  });
});
