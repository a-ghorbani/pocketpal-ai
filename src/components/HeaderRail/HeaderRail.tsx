import React from 'react';
import {
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import Reanimated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import {useAdaptiveLayout, useTheme} from '../../hooks';
import {RAIL_EDGE_MARGIN} from '../../utils/adaptiveLayout';

import {createStyles, styles} from './styles';

const FADE_MS = 160;

interface HeaderRailProps {
  children?: React.ReactNode;
  /**
   * Where a surface rising from the bottom starts, in window coordinates. The
   * column steps aside when the surface reaches it, as the composer does above
   * the keyboard of a short window.
   */
  coveredFrom?: SharedValue<number>;
  /** Style of the buttons while they stay in the header's row. */
  rowStyle?: StyleProp<ViewStyle>;
}

/**
 * Holds the buttons at the end of a header. They stay in the header's row,
 * or stand under the clock where the system gives it a column of its own.
 * The wrapper is the same in both, so an open sheet survives a fold.
 */
export const HeaderRail: React.FC<HeaderRailProps> = ({
  children,
  coveredFrom,
  rowStyle,
}) => {
  const {rail} = useAdaptiveLayout();
  const height = useSharedValue(0);
  const top = rail?.top;

  const visibility = useAnimatedStyle(() => {
    const covered =
      top !== undefined &&
      coveredFrom !== undefined &&
      top + height.value > coveredFrom.value;
    return {opacity: withTiming(covered ? 0 : 1, {duration: FADE_MS})};
  }, [top, coveredFrom]);

  const onLayout = (event: LayoutChangeEvent) => {
    height.value = event.nativeEvent.layout.height;
  };

  return (
    <Reanimated.View
      testID="header-rail"
      pointerEvents="box-none"
      onLayout={onLayout}
      style={[
        rail
          ? [
              styles.rail,
              {top},
              rail.side === 'left'
                ? {left: RAIL_EDGE_MARGIN}
                : {right: RAIL_EDGE_MARGIN},
            ]
          : rowStyle,
        visibility,
      ]}>
      {children}
    </Reanimated.View>
  );
};

/** Styles that turn a row of icon buttons into a rail, or null in a row. */
export const useHeaderRailStyles = () => {
  const theme = useTheme();
  const {rail} = useAdaptiveLayout();

  return rail && createStyles(theme);
};
