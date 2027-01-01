import {BackHandler, Keyboard} from 'react-native';
import {useEffect, useRef} from 'react';

/**
 * Dismisses a popup on Android's hardware back button.
 *
 * Registers a `hardwareBackPress` listener only while `isVisible`, so the
 * event still falls through to React Navigation — and, with nothing open,
 * to `exitApp()` — when the popup is hidden. React Native dispatches back
 * in reverse registration order, so nested popups close innermost-first
 * without any stack bookkeeping.
 *
 * While the keyboard is open, back dismisses the keyboard and keeps the
 * popup open, matching the Android/Material convention.
 *
 * `onDismiss` is read through a ref, so a changing callback never
 * re-registers the listener or goes stale. It is optional: a visible
 * popup without a callback still consumes back (so the app does not exit)
 * but has nothing to dismiss. iOS `BackHandler` is a no-op, so no
 * platform guard is needed.
 */
export const usePopupBackHandler = (
  isVisible: boolean,
  onDismiss: (() => void) | undefined,
): void => {
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    dismissRef.current = onDismiss;
  });

  useEffect(() => {
    if (!isVisible) {
      return;
    }

    let keyboardOpen = false;
    const keyboardShow = Keyboard.addListener('keyboardDidShow', () => {
      keyboardOpen = true;
    });
    const keyboardHide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardOpen = false;
    });

    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (keyboardOpen) {
          Keyboard.dismiss();
          return true;
        }
        dismissRef.current?.();
        return true;
      },
    );

    return () => {
      keyboardShow.remove();
      keyboardHide.remove();
      subscription.remove();
    };
  }, [isVisible]);
};
