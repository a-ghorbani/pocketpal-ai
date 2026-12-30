import {StyleSheet} from 'react-native';

import {Theme} from '../../../utils/types';
import {uiStore} from '../../../store';
import {
  RAIL_BUTTON_SIZE,
  RAIL_EDGE_MARGIN,
} from '../../../utils/adaptiveLayout';

const FAB_SIZE = 56;
// Paper's own margin around the button.
const FAB_MARGIN = 16;

export const createStyles = (theme: Theme) => {
  const isDark = uiStore.colorScheme === 'dark';

  return StyleSheet.create({
    fab: {
      bottom: 0,
      right: 16,
      backgroundColor: theme.colors.background,
      borderColor: theme.colors.outline,
      borderWidth: isDark ? 1 : 0,
    },
    // Nothing else stands at the bottom of the status column, so the button
    // lines up with the header buttons there.
    groupInRail: {
      paddingRight:
        RAIL_EDGE_MARGIN + (RAIL_BUTTON_SIZE - FAB_SIZE) / 2 - FAB_MARGIN,
    },
    fabInRail: {
      right: 0,
    },
    actionButton: {
      backgroundColor: theme.colors.background,
      borderColor: theme.colors.outline,
      borderWidth: isDark ? 1 : 0,
    },
    icon: {
      width: 24,
      height: 24,
    },
  });
};
