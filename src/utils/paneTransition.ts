import {Animated, Easing} from 'react-native';

const FADE_OUT_MS = 90;
const FADE_IN_MS = 180;

/** Opacity of the sidebar and the screen next to it. */
export const paneOpacity = new Animated.Value(1);

const fadeTo = (toValue: number, duration: number) =>
  Animated.timing(paneOpacity, {
    toValue,
    duration,
    easing: Easing.out(Easing.cubic),
    useNativeDriver: true,
  });

/**
 * Applies a change that lays the whole window out again while its content is
 * faded out. Text that wraps differently then never seems to jump.
 */
export const changePanes = (change: () => void) => {
  fadeTo(0, FADE_OUT_MS).start(() => {
    change();
    fadeTo(1, FADE_IN_MS).start();
  });
};
