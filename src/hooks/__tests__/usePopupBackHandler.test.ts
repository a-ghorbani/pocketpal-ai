import {BackHandler, Keyboard} from 'react-native';

import {act, renderHook} from '../../../jest/test-utils';

import {usePopupBackHandler} from '../usePopupBackHandler';

// Mirror the BackHandler spy pattern used by PlusHost.test.tsx: collect the
// handlers a component registers, then dispatch back in reverse order (the
// order React Native uses on Android).
type Handler = Parameters<typeof BackHandler.addEventListener>[1];
let backHandlers: Handler[] = [];

type KeyboardHandler = (event?: any) => void;
let keyboardHandlers: Record<string, KeyboardHandler[]> = {};

const pressBack = (): boolean => {
  for (const handler of [...backHandlers].reverse()) {
    if (handler({type: 'hardwareBackPress', timeStamp: 0})) {
      return true;
    }
  }
  return false;
};

const emitKeyboard = (event: 'keyboardDidShow' | 'keyboardDidHide') => {
  for (const handler of keyboardHandlers[event] ?? []) {
    handler();
  }
};

const renderPopup = (initialVisible: boolean, onDismiss?: () => void) =>
  renderHook(
    ({visible}: {visible: boolean}) => usePopupBackHandler(visible, onDismiss),
    {initialProps: {visible: initialVisible}},
  );

describe('usePopupBackHandler', () => {
  beforeEach(() => {
    backHandlers = [];
    keyboardHandlers = {keyboardDidShow: [], keyboardDidHide: []};
    jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, handler) => {
        backHandlers.push(handler);
        return {
          remove: () => {
            backHandlers = backHandlers.filter(h => h !== handler);
          },
        };
      });
    jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      handler: KeyboardHandler,
    ) => {
      keyboardHandlers[event] = keyboardHandlers[event] ?? [];
      keyboardHandlers[event].push(handler);
      return {
        remove: () => {
          keyboardHandlers[event] = (keyboardHandlers[event] ?? []).filter(
            h => h !== handler,
          );
        },
      };
    }) as any);
    jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('registers back and keyboard listeners only while visible', () => {
    renderPopup(false);

    expect(BackHandler.addEventListener).not.toHaveBeenCalled();
    expect(Keyboard.addListener).not.toHaveBeenCalled();
    expect(backHandlers).toHaveLength(0);

    // Show, then hide: listeners must be torn down on the way out.
    const {rerender} = renderPopup(true);
    expect(backHandlers).toHaveLength(1);
    expect(keyboardHandlers.keyboardDidShow).toHaveLength(1);
    expect(keyboardHandlers.keyboardDidHide).toHaveLength(1);

    rerender({visible: false});
    expect(backHandlers).toHaveLength(0);
    expect(keyboardHandlers.keyboardDidShow).toHaveLength(0);
    expect(keyboardHandlers.keyboardDidHide).toHaveLength(0);
  });

  it('removes every subscription on unmount', () => {
    const {unmount} = renderPopup(true);
    expect(backHandlers).toHaveLength(1);

    unmount();

    expect(backHandlers).toHaveLength(0);
    expect(keyboardHandlers.keyboardDidShow).toHaveLength(0);
    expect(keyboardHandlers.keyboardDidHide).toHaveLength(0);
  });

  it('consumes back and invokes the dismiss callback', () => {
    const onDismiss = jest.fn();
    renderPopup(true, onDismiss);

    let handled = false;
    act(() => {
      handled = pressBack();
    });

    expect(handled).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('dismisses the keyboard and keeps the popup open while it is shown', () => {
    const onDismiss = jest.fn();
    renderPopup(true, onDismiss);

    act(() => {
      emitKeyboard('keyboardDidShow');
    });

    let handled = false;
    act(() => {
      handled = pressBack();
    });

    expect(handled).toBe(true);
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();

    // Once the keyboard is hidden, back dismisses the popup again.
    act(() => {
      emitKeyboard('keyboardDidHide');
    });
    act(() => {
      pressBack();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('invokes the latest callback without re-registering the listener', () => {
    const first = jest.fn();
    const second = jest.fn();
    const {rerender} = renderHook(
      ({visible, onDismiss}: {visible: boolean; onDismiss: () => void}) =>
        usePopupBackHandler(visible, onDismiss),
      {initialProps: {visible: true, onDismiss: first}},
    );

    expect(BackHandler.addEventListener).toHaveBeenCalledTimes(1);

    // Changing the callback must update the ref, not re-register the listener.
    rerender({visible: true, onDismiss: second});
    expect(BackHandler.addEventListener).toHaveBeenCalledTimes(1);

    act(() => {
      pressBack();
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('consumes back without throwing when no dismiss callback is provided', () => {
    renderPopup(true, undefined);

    let handled = false;
    act(() => {
      handled = pressBack();
    });

    expect(handled).toBe(true);
  });
});
