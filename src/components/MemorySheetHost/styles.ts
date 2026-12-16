import {StyleSheet} from 'react-native';

import {Theme} from '../../utils/types';

export const createStyles = ({theme}: {theme: Theme}) =>
  StyleSheet.create({
    content: {
      paddingHorizontal: 24,
      paddingBottom: 12,
    },
    body: {
      ...theme.fonts.bodyMedium,
      color: theme.colors.onSurfaceVariant,
    },
    actions: {
      flexDirection: 'column',
      paddingHorizontal: 24,
    },
  });
