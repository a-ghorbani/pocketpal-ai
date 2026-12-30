import {StyleSheet} from 'react-native';
import {Theme} from '../../utils/types';
import {
  HEADER_ROW_HEIGHT,
  type HeaderLayout,
  type SideMargins,
} from '../../utils/adaptiveLayout';
import {EdgeInsets} from 'react-native-safe-area-context';

export const createStyles = ({
  theme,
  insets,
  headerHeight,
  header,
  paneInsets,
}: {
  theme: Theme;
  insets: EdgeInsets;
  headerHeight: number;
  header: HeaderLayout | null;
  paneInsets: SideMargins;
}) =>
  StyleSheet.create({
    container: {
      height: headerHeight,
      paddingTop: insets.top,
      paddingLeft: paneInsets.left,
      paddingRight: paneInsets.right,
      ...(header && {
        height: header.height,
        paddingTop: header.top,
        paddingBottom: header.height - header.top - HEADER_ROW_HEIGHT,
        paddingLeft: Math.max(paneInsets.left, header.left),
        paddingRight: Math.max(paneInsets.right, header.right),
      }),
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 10,
    },
    leftSection: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      flexShrink: 1,
    },
    menuIcon: {
      height: 40,
      width: 40,
      justifyContent: 'center',
      alignItems: 'center',
    },
    headerWithoutDivider: {
      elevation: 0,
      shadowOpacity: 0,
      borderBottomWidth: 0,
      backgroundColor: theme.colors.background,
    },
    headerWithDivider: {
      backgroundColor: theme.colors.background,
    },
  });
