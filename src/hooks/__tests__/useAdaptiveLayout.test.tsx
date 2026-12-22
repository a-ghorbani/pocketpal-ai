import {act, renderHook} from '@testing-library/react-native';

import type {DisplayRegions} from '../../specs/NativeDisplayRegions';
import {uiStore} from '../../store';
import {AdaptiveLayoutProvider, useAdaptiveLayout} from '../useAdaptiveLayout';

const closed = {
  frame: {x: 0, y: 0, width: 466, height: 678},
  insets: {top: 0, right: 84, bottom: 34, left: 0},
  regions: {status: {x: 382, y: 0, width: 84, height: 174}, fold: null},
};
const open = {
  frame: {x: 0, y: 0, width: 951, height: 669},
  insets: {top: 0, right: 84, bottom: 34, left: 0},
  regions: {status: {x: 867, y: 0, width: 84, height: 124}, fold: null},
};

let mockWindow: {
  frame: typeof closed.frame;
  insets: typeof closed.insets;
  regions: DisplayRegions;
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaFrame: () => mockWindow.frame,
  useSafeAreaInsets: () => mockWindow.insets,
}));
jest.mock('../useDisplayRegions', () => ({
  useDisplayRegions: () => mockWindow.regions,
}));

const renderLayout = () => {
  const layouts: ReturnType<typeof useAdaptiveLayout>[] = [];
  const view = renderHook(
    () => {
      const layout = useAdaptiveLayout();
      layouts.push(layout);
      return layout;
    },
    {wrapper: AdaptiveLayoutProvider},
  );
  return {...view, layouts};
};

describe('AdaptiveLayoutProvider', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockWindow = closed;
    uiStore.sidebarHidden = false;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('goes from one posture to the next without the steps in between', () => {
    const {result, rerender, layouts} = renderLayout();
    expect(result.current.window.width).toBe(466);

    // The new window is here before its status items.
    mockWindow = {...open, regions: closed.regions};
    rerender({});
    expect(result.current.window.width).toBe(466);

    mockWindow = open;
    rerender({});
    expect(result.current).toMatchObject({
      window: {width: 951, height: 669},
      isWide: true,
      rail: {side: 'right', top: 124},
    });
    expect(layouts.every(layout => layout.header !== null)).toBe(true);
  });

  it('stops waiting for status items that never come', () => {
    const {result, rerender} = renderLayout();

    mockWindow = {...open, regions: closed.regions};
    rerender({});
    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(result.current).toMatchObject({window: {width: 951}, header: null});
  });

  it('follows a window that has no status items at once', () => {
    const none = {status: null, fold: null};
    mockWindow = {...closed, regions: none};
    const {result, rerender} = renderLayout();

    mockWindow = {...open, regions: none};
    rerender({});

    expect(result.current.window.width).toBe(951);
  });

  it('keeps the same layout when nothing changed', () => {
    const {result, rerender} = renderLayout();
    const before = result.current;

    mockWindow = {...closed, insets: {...closed.insets}};
    rerender({});

    expect(result.current).toBe(before);
  });
});
