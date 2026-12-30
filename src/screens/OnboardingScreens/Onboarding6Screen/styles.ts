import {StyleSheet} from 'react-native';

import type {Theme} from '../../../utils/types';

export const createStyles = (theme: Theme, isShort: boolean) =>
  StyleSheet.create({
    header: {
      alignItems: 'center',
      gap: isShort ? theme.spacing.s : theme.spacing.sm,
      paddingHorizontal: theme.spacing.m,
    },
    palBody: {
      ...theme.typography.bodyS,
      color: theme.colors.onSurfaceVariant,
      textAlign: 'center',
      maxWidth: 335,
    },
    subtitle: {
      ...theme.typography.bodyS,
      color: theme.colors.onSurfaceVariant,
      textAlign: 'center',
      marginTop: isShort ? 0 : theme.spacing.ml,
      marginBottom: theme.spacing.s,
    },
    options: {
      width: '100%',
      maxWidth: 335,
      alignSelf: 'center',
    },
  });
