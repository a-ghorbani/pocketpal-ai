import React, {useState} from 'react';

import {
  Divider,
  Menu as PaperMenu,
  MenuProps as PaperMenuProps,
} from 'react-native-paper';

import {
  useMenuStatusBarHeight,
  usePopupBackHandler,
  useTheme,
} from '../../hooks';

import {createStyles} from './styles';
import {MenuItem, MenuItemProps} from './MenuItem';

const Separator = () => {
  const theme = useTheme();
  const styles = createStyles(theme);
  return <Divider style={styles.separator} />;
};

const GroupSeparator = () => {
  const theme = useTheme();
  const styles = createStyles(theme);
  return (
    <PaperMenu.Item
      title=""
      style={[
        styles.groupSeparator,
        {backgroundColor: theme.colors.menuGroupSeparator},
      ]}
      disabled
    />
  );
};

export interface MenuProps extends Omit<PaperMenuProps, 'theme' | 'children'> {
  children?: React.ReactNode;
  selectable?: boolean;
}

export const Menu: React.FC<MenuProps> & {
  Item: typeof MenuItem;
  GroupSeparator: typeof GroupSeparator;
  Separator: typeof Separator;
} = ({children, selectable = false, ...menuProps}) => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const [hasActiveSubmenu, setHasActiveSubmenu] = useState(false);
  const statusBarHeight = useMenuStatusBarHeight();

  const handleSubmenuOpen = () => setHasActiveSubmenu(true);
  const handleSubmenuClose = () => setHasActiveSubmenu(false);

  // Guard: don't open menu with no children (prevents PaperMenu layout hang)
  const effectiveVisible =
    menuProps.visible && React.Children.toArray(children).length > 0;

  // Android hardware back dismisses the menu while it is visible; nested
  // SubMenus register later and therefore close first (LIFO dispatch).
  usePopupBackHandler(effectiveVisible, menuProps.onDismiss);

  return (
    <PaperMenu
      {...menuProps}
      visible={effectiveVisible}
      style={[
        styles.menu,
        hasActiveSubmenu && styles.menuWithSubmenu,
        menuProps.style,
      ]}
      statusBarHeight={statusBarHeight}
      contentStyle={[
        styles.content,
        hasActiveSubmenu && styles.contentWithSubmenu,
      ]}>
      {React.Children.map(children, child => {
        if (!React.isValidElement<MenuItemProps>(child)) {
          return child;
        }

        // Only pass submenu props to MenuItem components, not to Separator or GroupSeparator
        if (child.type === MenuItem) {
          return React.cloneElement(child, {
            onSubmenuOpen: handleSubmenuOpen,
            onSubmenuClose: handleSubmenuClose,
            selectable,
          });
        }

        return child;
      })}
    </PaperMenu>
  );
};

Menu.Item = MenuItem;
Menu.GroupSeparator = GroupSeparator;
Menu.Separator = Separator;
