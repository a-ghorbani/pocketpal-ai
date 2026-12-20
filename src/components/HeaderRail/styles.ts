import {StyleSheet} from 'react-native';

import type {Theme} from '../../utils/types';
import {RAIL_BUTTON_GAP, RAIL_BUTTON_SIZE} from '../../utils/adaptiveLayout';

export const styles = StyleSheet.create({
  rail: {
    position: 'absolute',
  },
});

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flexDirection: 'column',
      alignItems: 'center',
      gap: RAIL_BUTTON_GAP,
      marginRight: 0,
    },
    button: {
      width: RAIL_BUTTON_SIZE,
      height: RAIL_BUTTON_SIZE,
      margin: 0,
      marginHorizontal: 0,
      borderRadius: RAIL_BUTTON_SIZE / 2,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.outlineVariant,
      backgroundColor: theme.colors.background,
    },
  });
