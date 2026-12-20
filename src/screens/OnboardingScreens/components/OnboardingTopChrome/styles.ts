import {I18nManager, StyleSheet} from 'react-native';

import type {Theme} from '../../../../utils/types';
import {
  HEADER_ROW_HEIGHT,
  type AdaptiveLayout,
} from '../../../../utils/adaptiveLayout';

const SKIP_HEIGHT = 28;

export const createStyles = (
  theme: Theme,
  topInset: number,
  {window, isWide, header, paneInsets}: AdaptiveLayout,
) => {
  // The row sits 30pt below the safe area, or level with the clock where the
  // header goes around the status items.
  const rowCenter = header ? header.top + HEADER_ROW_HEIGHT / 2 : topInset + 30;
  const left = Math.max(paneInsets.left, header?.left ?? 0);
  const right = Math.max(paneInsets.right, header?.right ?? 0);

  return StyleSheet.create({
    root: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      zIndex: 10,
    },
    band: {
      height: rowCenter + 30,
      position: 'relative',
    },
    // Horizontally centered on the screen content, which fills the second of
    // two facing pages in a wide window. Slot is non-interactive so taps fall
    // through to whatever sits underneath in that band.
    stepperSlot: {
      position: 'absolute',
      top: rowCenter,
      left: isWide ? window.width / 2 : paneInsets.left,
      right: paneInsets.right,
      alignItems: 'center',
    },
    stepperOverride: {
      alignSelf: 'center',
    },
    topRightSlot: {
      position: 'absolute',
      top: rowCenter - SKIP_HEIGHT / 2,
      // Logical end edge: physical right in LTR, physical left in RTL.
      ...(I18nManager.isRTL ? {left: 16 + left} : {right: 16 + right}),
    },
  });
};
