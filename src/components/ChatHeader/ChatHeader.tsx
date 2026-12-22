import React from 'react';
import {Platform, View} from 'react-native';
import {observer} from 'mobx-react';
import {type SharedValue} from 'react-native-reanimated';

import {createStyles} from './styles';
import {HeaderRail} from '../HeaderRail';
import {HeaderRight} from '../HeaderRight';
import {ChatHeaderTitle} from '../ChatHeaderTitle';
import {
  useSafeAreaFrame,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import {getDefaultHeaderHeight} from '@react-navigation/elements';
import {useAdaptiveLayout, useTheme} from '../../hooks';
import {chatSessionStore} from '../../store';
import {HeaderLeft} from '../HeaderLeft';

interface ChatHeaderProps {
  /** Where the surface rising from the bottom starts; see HeaderRail. */
  coveredFrom?: SharedValue<number>;
}

export const ChatHeader: React.FC<ChatHeaderProps> = observer(
  ({coveredFrom}) => {
    const theme = useTheme();

    const insets = useSafeAreaInsets();
    const layout = useSafeAreaFrame();
    const {header, paneInsets} = useAdaptiveLayout();

    // On models with Dynamic Island the status bar height is smaller than the safe area top inset.
    // https://github.com/react-navigation/react-navigation/blob/e4815c538536ddccf4207b87bf3e2f1603dedd84/packages/elements/src/Header/Header.tsx#L52
    // NOTE: in v7, this is fixed and getDefaultHeaderHeight returns the correct height.

    const hasDynamicIsland = Platform.OS === 'ios' && insets.top > 50;
    const statusBarHeight = hasDynamicIsland ? insets.top - 5 : insets.top;

    const headerHeight = getDefaultHeaderHeight(layout, false, statusBarHeight);

    const styles = createStyles({
      theme,
      insets,
      headerHeight,
      header,
      paneInsets,
    });

    const headerStyle = chatSessionStore?.shouldShowHeaderDivider
      ? styles.headerWithDivider
      : styles.headerWithoutDivider;

    return (
      <View testID="header-view" style={[styles.container, headerStyle]}>
        <View style={styles.leftSection}>
          <HeaderLeft />
          <ChatHeaderTitle />
        </View>
        <HeaderRail coveredFrom={coveredFrom}>
          <HeaderRight />
        </HeaderRail>
      </View>
    );
  },
);
