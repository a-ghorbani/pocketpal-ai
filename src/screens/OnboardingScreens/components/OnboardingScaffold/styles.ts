import {I18nManager, StyleSheet} from 'react-native';

import type {Theme} from '../../../../utils/types';

const BAR_MAX_WIDTH = 440;

export const createStyles = (theme: Theme, isShort: boolean) =>
  StyleSheet.create({
    root: {
      flex: 1,
      // Figma `Color/Background/Muted` (#fafafa) is the canvas. Our
      // closest token is `surface` (#F9FAFB). The previous binding to
      // `surfaceVariant` (#e4e4e6) was too dark and caused the muted
      // stepper dots (#e5e3e1) to blend into the background.
      backgroundColor: theme.colors.surface,
    },
    pages: {
      flexDirection: 'row',
    },
    page: {
      width: '50%',
    },
    lowerPage: {
      flex: 1,
    },
    body: {
      flex: 1,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.m,
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.m,
      position: 'relative',
    },
    bodyCentered: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xl,
    },
    bodyTop: {
      alignItems: 'center',
      paddingTop: theme.spacing.xxl,
      gap: isShort ? theme.spacing.sm : theme.spacing.ml,
    },
    topLeftSlot: {
      position: 'absolute',
      top: 16,
      // Logical start edge: physical left in LTR, physical right in RTL.
      ...(I18nManager.isRTL ? {right: 16} : {left: 16}),
      zIndex: 2,
    },
    bottom: {
      width: '100%',
      maxWidth: BAR_MAX_WIDTH,
      alignSelf: 'center',
    },
  });
