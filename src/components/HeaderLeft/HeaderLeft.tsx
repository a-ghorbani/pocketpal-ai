import React, {useCallback, useContext, useRef} from 'react';
import {TouchableOpacity, type HostInstance} from 'react-native';
import {DrawerNavigationProp} from '@react-navigation/drawer';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import {observer} from 'mobx-react';
import {useReducedMotion} from 'react-native-reanimated';

import {styles} from './styles';
import {claimPlusReturnFocus, releasePlusReturnFocus} from './plusReturnFocus';
import {MenuIcon} from '../../assets/icons';
import {useAdaptiveLayout, useTheme} from '../../hooks';
import {uiStore} from '../../store';
import {L10nContext} from '../../utils';
import {changePanes} from '../../utils/paneTransition';

export const HeaderLeft: React.FC = observer(() => {
  const theme = useTheme();
  const l10n = useContext(L10nContext);
  const {isWide} = useAdaptiveLayout();
  const reduceMotion = useReducedMotion();
  const navigation = useNavigation<DrawerNavigationProp<any>>();
  const buttonRef = useRef<HostInstance>(null);

  useFocusEffect(
    useCallback(() => {
      const node = buttonRef.current;
      claimPlusReturnFocus(node);
      return () => releasePlusReturnFocus(node);
    }, []),
  );

  const toggleSidebar = () => {
    const toggle = () => uiStore.setSidebarHidden(!uiStore.sidebarHidden);
    if (reduceMotion) {
      toggle();
    } else {
      changePanes(toggle);
    }
  };

  return (
    <TouchableOpacity
      ref={buttonRef}
      style={[styles.menuIcon]}
      testID="menu-button"
      accessibilityLabel={
        isWide ? l10n.components.headerLeft.sidebar : 'Open drawer'
      }
      accessibilityState={isWide ? {expanded: !uiStore.sidebarHidden} : {}}
      onPress={isWide ? toggleSidebar : () => navigation.openDrawer()}>
      <MenuIcon stroke={theme.colors.primary} />
    </TouchableOpacity>
  );
});
