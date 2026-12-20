import {StyleSheet} from 'react-native';

import type {Theme} from '../../../../utils/types';

// Figma chips: 177×160, two per row in a 362 wide grid with an 8px gap.
const CELL_WIDTH = 177;

export const createStyles = (
  theme: Theme,
  {columns, isShort}: {columns: number; isShort: boolean},
) =>
  StyleSheet.create({
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      width: '100%',
      maxWidth: columns * CELL_WIDTH + (columns - 1) * theme.spacing.s,
      justifyContent: 'center',
      gap: theme.spacing.s,
    },
    cell: {
      // Shrinks a little so that two still fit in a narrow column.
      flexGrow: 1,
      flexBasis: CELL_WIDTH - 27,
      maxWidth: CELL_WIDTH,
      // The default cells would push the last row off a short screen.
      height: isShort ? 128 : 160,
    },
    glyph: {
      width: isShort ? 32 : 40,
      height: isShort ? 32 : 40,
    },
    chip: {
      flex: 1,
      borderRadius: theme.radius.s,
      backgroundColor: theme.colors.background,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: isShort ? theme.spacing.s : theme.spacing.ml,
      alignItems: 'center',
      justifyContent: 'center',
      gap: isShort ? theme.spacing.xs : theme.spacing.sm,
    },
    chipElse: {
      backgroundColor: 'transparent',
      borderWidth: theme.stroke.sm,
      borderColor: theme.colors.outline,
    },
    chipSelected: {
      backgroundColor: theme.colors.secondaryContainer,
    },
    label: {
      ...theme.typography.titleS,
      color: theme.colors.onBackground,
      textAlign: 'center',
      width: '100%',
    },
    description: {
      ...theme.typography.bodyS,
      color: theme.colors.onBackground,
      opacity: 0.7,
      textAlign: 'center',
      width: '100%',
    },
    textBlock: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
      width: '100%',
    },
  });
