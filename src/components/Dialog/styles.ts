import {StyleSheet} from 'react-native';

import {Theme} from '../../utils/types';
import type {AdaptiveLayout} from '../../utils/adaptiveLayout';

export const createStyles = (
  theme: Theme,
  {dialog}: Pick<AdaptiveLayout, 'dialog'>,
  scrollableBorderShown?: boolean,
) =>
  StyleSheet.create({
    dialog: {
      //maxHeight: '90%',
      backgroundColor: theme.colors.background,
      borderRadius: 15,
      margin: 0,
      marginLeft: dialog.left,
      marginRight: dialog.right,
      marginTop: dialog.top,
      padding: 0,
      width: dialog.width,
      alignSelf: 'center',
    },
    dialogTitle: {
      fontSize: 16,
      fontWeight: 'bold',
    },
    dialogContent: {
      maxHeight: dialog.pageHeight * 0.65,
      paddingHorizontal: 24,
      borderTopWidth: scrollableBorderShown ? 1 : 0,
      borderBottomWidth: scrollableBorderShown ? 1 : 0,
      backgroundColor: theme.colors.background,
    },
    dialogActionButton: {
      minWidth: 70,
    },
    actionsContainer: {
      flexDirection: 'row',
      justifyContent: 'space-around',
      paddingHorizontal: 16,
      paddingBottom: 16,
    },
  });
