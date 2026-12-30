import {StyleSheet} from 'react-native';

import type {Theme} from '../../utils/types';
import type {AdaptiveLayout} from '../../utils/adaptiveLayout';

const BANNER_MAX_WIDTH = 440;

// Covers the title of the screen, between the menu button and the status items.
export const overlayStyles = (
  theme: Theme,
  topInset: number,
  {header, paneWidth, sidebarWidth, paneInsets}: AdaptiveLayout,
) => {
  const left = Math.max(paneInsets.left, header?.left ?? 0) + 50;
  const right = Math.max(paneInsets.right, header?.right ?? 0) + 45;

  return StyleSheet.create({
    root: {
      position: 'absolute',
      top: (header?.top ?? topInset) - 4,
      left: left + sidebarWidth,
      right,
      zIndex: 100,
      // Stays next to the menu button when the pane is wider than the banner.
      ...(paneWidth - left - right > BANNER_MAX_WIDTH && {
        right: undefined,
        width: BANNER_MAX_WIDTH,
      }),
    },
  });
};

export const bannerStyles = (theme: Theme) =>
  StyleSheet.create({
    root: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.s,
      backgroundColor: theme.colors.background,
      borderRadius: theme.radius.m,
      borderWidth: theme.stroke.xs,
      borderColor: theme.colors.mutedLight,
      paddingVertical: 6,
      paddingHorizontal: 10,
      shadowColor: theme.colors.shadow,
      shadowOffset: {width: 0, height: 2},
      shadowOpacity: 0.06,
      shadowRadius: 8,
      elevation: 4,
    },
    avatar: {
      width: 26,
      height: 26,
      borderRadius: theme.radius.xs,
      backgroundColor: theme.colors.secondaryDefault,
      borderWidth: theme.stroke.xs,
      borderColor: theme.colors.mutedLight,
    },
    content: {
      flex: 1,
      gap: 2,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.s,
    },
    title: {
      ...theme.typography.uiS,
      flex: 1,
      color: theme.colors.onBackground,
    },
    failedTitle: {
      color: theme.colors.error,
    },
    failedSubject: {
      flexShrink: 1,
    },
    failedMessage: {
      ...theme.typography.captionS,
      color: theme.colors.onSurfaceVariant,
    },
    eta: {
      ...theme.typography.captionS,
      color: theme.colors.outlineVariant,
    },
    track: {
      backgroundColor: theme.colors.secondaryDefault,
      borderRadius: theme.radius.xxl,
      padding: 1,
      overflow: 'hidden',
    },
    fill: {
      height: 3,
      borderRadius: theme.radius.xxl,
      backgroundColor: theme.colors.accent.greenStrong,
    },
    dismiss: {
      width: 22,
      height: 22,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.s,
    },
    badge: {
      paddingHorizontal: theme.spacing.s,
      paddingVertical: 1,
      borderRadius: theme.radius.xxl,
      backgroundColor: theme.colors.secondaryDefault,
    },
    badgeText: {
      ...theme.typography.captionS,
      color: theme.colors.onSurfaceVariant,
    },
    stop: {
      paddingHorizontal: theme.spacing.s,
      height: 24,
      borderRadius: theme.radius.s,
      borderWidth: theme.stroke.xs,
      borderColor: theme.colors.mutedLight,
      backgroundColor: theme.colors.secondaryDefault,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stopText: {
      ...theme.typography.captionS,
      color: theme.colors.onBackground,
    },
  });
