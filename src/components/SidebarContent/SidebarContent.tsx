import React, {useContext, useEffect, useState} from 'react';
import {
  Animated,
  TouchableOpacity,
  View,
  Alert,
  I18nManager,
  SectionList,
} from 'react-native';
import {observer} from 'mobx-react';
import {Divider, Drawer, Text} from 'react-native-paper';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {DrawerContentComponentProps} from '@react-navigation/drawer';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import {useAdaptiveLayout, useTheme} from '../../hooks';
import {createStyles} from './styles';
import {PlusDrawerItem} from './PlusDrawerItem/PlusDrawerItem';
import {chatSessionStore, SessionMetaData} from '../../store';
import {Menu, RenameModal, Checkbox} from '..';
import {
  BenchmarkIcon,
  ChatIcon,
  EditIcon,
  ModelIcon,
  PalIcon,
  SettingsIcon,
  ShareIcon,
  StarIcon,
  TrashIcon,
  AppInfoIcon,
} from '../../assets/icons';
import {L10nContext} from '../../utils';
import {t} from '../../locales';
import {ROUTES} from '../../utils/navigationConstants';
import {exportChatSession} from '../../utils/exportUtils';
import {openPlus} from '../../services/plus/gate';
import {paneOpacity} from '../../utils/paneTransition';

// Check if app is in debug mode
const isDebugMode = __DEV__;

// Session item props interface
interface SessionItemProps {
  session: SessionMetaData;
  isActive: boolean;
  isPinned: boolean;
  onPress: (sessionId: string) => void;
  onLongPress: (sessionId: string, event: any) => void;
  menuVisible: string | null;
  menuPosition: {x: number; y: number};
  onMenuDismiss: () => void;
  onPressPin: (sessionId: string) => void;
  onPressRename: (session: SessionMetaData) => void;
  onPressDelete: (sessionId: string) => void;
  onPressExport: (sessionId: string) => void;
  onPressSelect: (sessionId: string) => void;
  isSelectionMode: boolean;
  isSelected: boolean;
  onToggleSelection: (sessionId: string) => void;
  theme: any;
  styles: any;
  l10n: any;
}

// Memoized session item component
const SessionItem = React.memo<SessionItemProps>(
  ({
    session,
    isActive,
    isPinned,
    onPress,
    onLongPress,
    menuVisible,
    menuPosition,
    onMenuDismiss,
    onPressPin,
    onPressRename,
    onPressDelete,
    onPressExport,
    onPressSelect,
    isSelectionMode,
    isSelected,
    onToggleSelection,
    theme,
    styles,
    l10n,
  }) => {
    const handlePress = () => {
      if (isSelectionMode) {
        onToggleSelection(session.id);
      } else {
        onPress(session.id);
      }
    };

    const handleLongPress = (event: any) => {
      if (!isSelectionMode) {
        onLongPress(session.id, event);
      }
    };

    return (
      <View style={styles.sessionItemContainer}>
        {isSelectionMode && (
          <View style={styles.sessionCheckbox}>
            <Checkbox
              checked={isSelected}
              onPress={() => onToggleSelection(session.id)}
              testID={`checkbox-${session.id}`}
            />
          </View>
        )}
        <TouchableOpacity
          onPress={handlePress}
          onLongPress={handleLongPress}
          style={styles.sessionTouchable}>
          <Drawer.Item
            active={isActive}
            label={session.title}
            style={styles.sessionDrawerItem}
            right={
              isPinned
                ? () => (
                    <StarIcon
                      width={14}
                      height={14}
                      fill={theme.colors.primary}
                    />
                  )
                : undefined
            }
          />
        </TouchableOpacity>
        {!isSelectionMode && (
          <Menu
            visible={menuVisible === session.id}
            onDismiss={onMenuDismiss}
            anchor={menuPosition}
            style={styles.menu}
            contentStyle={{}}
            anchorPosition="bottom">
            <Menu.Item
              testID={`session-pin-${session.id}`}
              onPress={() => {
                onPressPin(session.id);
                onMenuDismiss();
              }}
              label={
                isPinned
                  ? l10n.components.sidebarContent.unpin
                  : l10n.components.sidebarContent.pin
              }
              leadingIcon={() => (
                <StarIcon
                  width={20}
                  height={20}
                  // star.svg is stroke-only and .svgrrc binds that stroke to the
                  // fill prop, so fill='none' paints nothing. Omitting fill is
                  // what yields an outline; no test can catch this (svg is mocked).
                  {...(isPinned
                    ? {fill: theme.colors.primary}
                    : {stroke: theme.colors.primary})}
                />
              )}
            />
            <Divider style={styles.menuDivider} />
            <Menu.Item
              onPress={() => {
                onPressRename(session);
                onMenuDismiss();
              }}
              label={l10n.common.rename}
              leadingIcon={() => <EditIcon stroke={theme.colors.primary} />}
            />
            <Menu.Item
              onPress={() => {
                onPressExport(session.id);
                onMenuDismiss();
              }}
              label={l10n.common.export}
              leadingIcon={() => <ShareIcon stroke={theme.colors.primary} />}
            />
            <Menu.Item
              onPress={() => {
                onPressDelete(session.id);
                onMenuDismiss();
              }}
              label={l10n.common.delete}
              labelStyle={{color: theme.colors.error}}
              leadingIcon={() => <TrashIcon stroke={theme.colors.error} />}
            />
            <Divider style={styles.menuDivider} />
            <Menu.Item
              onPress={() => {
                onPressSelect(session.id);
                onMenuDismiss();
              }}
              label={`${l10n.components.sidebarContent.select}...`}
            />
          </Menu>
        )}
      </View>
    );
  },
);

SessionItem.displayName = 'SessionItem';

// Selection mode header component
interface SelectionModeHeaderProps {
  selectedCount: number;
  onCancel: () => void;
  onExport: () => void;
  onDelete: () => void;
  l10n: any;
  theme: any;
  styles: any;
}

const SelectionModeHeader: React.FC<SelectionModeHeaderProps> = ({
  selectedCount,
  onCancel,
  onExport,
  onDelete,
  l10n,
  theme,
  styles,
}) => {
  return (
    <View style={styles.selectionModeHeader}>
      <TouchableOpacity onPress={onCancel} testID="cancel-selection-button">
        <Text style={{color: theme.colors.primary}}>{l10n.common.cancel}</Text>
      </TouchableOpacity>

      <Text style={styles.selectedCountText}>
        {t(l10n.components.sidebarContent.nSelected, {
          count: selectedCount.toString(),
        })}
      </Text>

      <View style={styles.headerActions}>
        <TouchableOpacity
          onPress={onExport}
          disabled={selectedCount === 0}
          style={[
            styles.headerActionButton,
            selectedCount === 0 && styles.headerActionButtonDisabled,
          ]}
          testID="bulk-export-button">
          <ShareIcon
            stroke={
              selectedCount === 0
                ? theme.colors.onSurfaceDisabled
                : theme.colors.primary
            }
          />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onDelete}
          disabled={selectedCount === 0}
          style={[
            styles.headerActionButton,
            selectedCount === 0 && styles.headerActionButtonDisabled,
          ]}
          testID="bulk-delete-button">
          <TrashIcon
            stroke={
              selectedCount === 0
                ? theme.colors.onSurfaceDisabled
                : theme.colors.error
            }
          />
        </TouchableOpacity>
      </View>
    </View>
  );
};

SelectionModeHeader.displayName = 'SelectionModeHeader';

// Select all row component
interface SelectAllRowProps {
  allSelected: boolean;
  onToggle: () => void;
  l10n: any;
  styles: any;
}

const SelectAllRow: React.FC<SelectAllRowProps> = ({
  allSelected,
  onToggle,
  l10n,
  styles,
}) => {
  return (
    <TouchableOpacity
      onPress={onToggle}
      style={styles.selectAllRow}
      testID="select-all-row">
      <View style={styles.selectAllCheckbox}>
        <Checkbox checked={allSelected} onPress={onToggle} />
      </View>
      <Text style={styles.selectAllText}>
        {l10n.components.sidebarContent.selectAll}
      </Text>
    </TouchableOpacity>
  );
};

SelectAllRow.displayName = 'SelectAllRow';

export const SidebarContent: React.FC<DrawerContentComponentProps> = observer(
  props => {
    const [menuVisible, setMenuVisible] = useState<string | null>(null);
    const [menuPosition, setMenuPosition] = useState({x: 0, y: 0});
    const [sessionToRename, setSessionToRename] =
      useState<SessionMetaData | null>(null);

    const theme = useTheme();
    const styles = createStyles(theme);
    const l10n = useContext(L10nContext);
    const insets = useSafeAreaInsets();
    const {header, sidebarWidth} = useAdaptiveLayout();
    // Beside the screen, the sidebar also tells which one is showing.
    const activeRoute =
      sidebarWidth > 0
        ? props.state.routes[props.state.index]?.name
        : undefined;

    // Convert groupedSessions to SectionList format
    // observer() HOC handles MobX reactivity, transformation is cheap
    const sections = Object.entries(chatSessionStore.groupedSessions).map(
      ([dateLabel, sessions]) => ({
        title: dateLabel,
        data: sessions,
      }),
    );

    useEffect(() => {
      chatSessionStore.loadSessionList();

      // Set localized date group names whenever the component mounts
      chatSessionStore.setDateGroupNames(
        l10n.components.sidebarContent.dateGroups,
      );
    }, [l10n.components.sidebarContent.dateGroups]);

    const openMenu = React.useCallback((sessionId: string, event: any) => {
      const {nativeEvent} = event;
      setMenuPosition({x: nativeEvent.pageX, y: nativeEvent.pageY});
      setMenuVisible(sessionId);
    }, []);

    const closeMenu = React.useCallback(() => {
      setMenuVisible(null);
    }, []);

    // The drawer router closes the drawer only when the focused route changes.
    const navigateTo = React.useCallback(
      (route: string) => {
        props.navigation.navigate(route);
        props.navigation.closeDrawer();
      },
      [props.navigation],
    );

    const handleSessionPress = React.useCallback(
      async (sessionId: string) => {
        await chatSessionStore.setActiveSession(sessionId);
        navigateTo(ROUTES.CHAT);
      },
      [navigateTo],
    );

    const handleSessionLongPress = React.useCallback(
      (sessionId: string, event: any) => {
        openMenu(sessionId, event);
      },
      [openMenu],
    );

    const handlePressRename = React.useCallback(
      (session: SessionMetaData) => {
        setSessionToRename(session);
        closeMenu();
      },
      [closeMenu],
    );

    const onPressDelete = React.useCallback(
      (sessionId: string) => {
        if (sessionId) {
          Alert.alert(
            l10n.components.sidebarContent.deleteChatTitle,
            l10n.components.sidebarContent.deleteChatMessage,
            [
              {
                text: l10n.common.cancel,
                style: 'cancel',
              },
              {
                text: l10n.common.delete,
                style: 'destructive',
                onPress: async () => {
                  chatSessionStore.resetActiveSession();
                  await chatSessionStore.deleteSession(sessionId);
                  closeMenu();
                },
              },
            ],
          );
        }
      },
      [l10n, closeMenu],
    );

    const handlePressPin = React.useCallback(async (sessionId: string) => {
      await chatSessionStore.togglePinSession(sessionId);
    }, []);

    const handlePressExport = React.useCallback(
      async (sessionId: string) => {
        try {
          await exportChatSession(sessionId);
        } catch {
          Alert.alert(
            l10n.common.error,
            l10n.components.sidebarContent.exportError,
          );
        }
      },
      [l10n],
    );

    const handlePressSelect = React.useCallback(
      (sessionId: string) => {
        chatSessionStore.enterSelectionMode(sessionId);
        closeMenu();
      },
      [closeMenu],
    );

    const handleExitSelectionMode = React.useCallback(() => {
      chatSessionStore.exitSelectionMode();
    }, []);

    const handleToggleSelection = React.useCallback((sessionId: string) => {
      chatSessionStore.toggleSessionSelection(sessionId);
    }, []);

    const handleBulkDelete = React.useCallback(() => {
      const count = chatSessionStore.selectedCount;

      Alert.alert(
        l10n.components.sidebarContent.bulkDeleteTitle,
        t(l10n.components.sidebarContent.bulkDeleteMessage, {
          count: count.toString(),
        }),
        [
          {
            text: l10n.common.cancel,
            style: 'cancel',
          },
          {
            text: l10n.common.delete,
            style: 'destructive',
            onPress: async () => {
              try {
                await chatSessionStore.bulkDeleteSessions();
              } catch {
                Alert.alert(
                  l10n.common.error,
                  l10n.components.sidebarContent.bulkDeleteError,
                );
              }
            },
          },
        ],
      );
    }, [l10n]);

    const handleBulkExport = React.useCallback(async () => {
      try {
        await chatSessionStore.bulkExportSessions();
      } catch {
        Alert.alert(
          l10n.common.error,
          l10n.components.sidebarContent.bulkExportError,
        );
      }
    }, [l10n]);

    // Key extractor for SectionList
    const keyExtractor = React.useCallback(
      (item: SessionMetaData) => item.id,
      [],
    );

    // Render section header (date labels)
    const renderSectionHeader = React.useCallback(
      ({section}: {section: {title: string}}) => (
        <View style={styles.drawerSection}>
          <Text variant="bodySmall" style={styles.dateLabel}>
            {section.title}
          </Text>
        </View>
      ),
      [styles.drawerSection, styles.dateLabel],
    );

    // Render session item
    // observer() HOC handles MobX reactivity for chatSessionStore.activeSessionId
    const renderItem = React.useCallback(
      ({item}: {item: SessionMetaData}) => {
        const isActive = chatSessionStore.activeSessionId === item.id;
        const isSelected = chatSessionStore.selectedSessionIds.has(item.id);
        return (
          <SessionItem
            session={item}
            isActive={isActive}
            isPinned={item.pinned || false}
            onPress={handleSessionPress}
            onLongPress={handleSessionLongPress}
            menuVisible={menuVisible}
            menuPosition={menuPosition}
            onMenuDismiss={closeMenu}
            onPressPin={handlePressPin}
            onPressRename={handlePressRename}
            onPressDelete={onPressDelete}
            onPressExport={handlePressExport}
            onPressSelect={handlePressSelect}
            isSelectionMode={chatSessionStore.isSelectionMode}
            isSelected={isSelected}
            onToggleSelection={handleToggleSelection}
            theme={theme}
            styles={styles}
            l10n={l10n}
          />
        );
      },
      [
        handleSessionPress,
        handleSessionLongPress,
        menuVisible,
        menuPosition,
        closeMenu,
        handlePressPin,
        handlePressRename,
        onPressDelete,
        handlePressExport,
        handlePressSelect,
        handleToggleSelection,
        theme,
        styles,
        l10n,
      ],
    );

    // List header with main menu items
    const ListHeaderComponent = React.useMemo(
      () => (
        <View>
          <Drawer.Section showDivider={false}>
            <Drawer.Item
              label={l10n.components.sidebarContent.menuItems.chat}
              icon={() => <ChatIcon stroke={theme.colors.primary} />}
              active={activeRoute === ROUTES.CHAT}
              onPress={() => navigateTo(ROUTES.CHAT)}
              style={styles.menuDrawerItem}
              testID="drawer-item-chat"
            />
            <Drawer.Item
              label={l10n.components.sidebarContent.menuItems.pals}
              icon={() => <PalIcon stroke={theme.colors.primary} />}
              active={activeRoute === ROUTES.PALS}
              onPress={() => navigateTo(ROUTES.PALS)}
              style={styles.menuDrawerItem}
              testID="drawer-item-pals"
            />
            <Drawer.Item
              label={l10n.components.sidebarContent.menuItems.models}
              icon={() => <ModelIcon stroke={theme.colors.primary} />}
              active={activeRoute === ROUTES.MODELS}
              onPress={() => navigateTo(ROUTES.MODELS)}
              style={styles.menuDrawerItem}
              testID="drawer-item-models"
            />
            <Drawer.Item
              label={l10n.components.sidebarContent.menuItems.benchmark}
              icon={() => <BenchmarkIcon stroke={theme.colors.primary} />}
              active={activeRoute === ROUTES.BENCHMARK}
              onPress={() => navigateTo(ROUTES.BENCHMARK)}
              style={styles.menuDrawerItem}
              testID="drawer-item-benchmark"
            />
            <Drawer.Item
              label={l10n.components.sidebarContent.menuItems.settings}
              icon={() => (
                <SettingsIcon
                  width={24}
                  height={24}
                  stroke={theme.colors.primary}
                />
              )}
              active={activeRoute === ROUTES.SETTINGS}
              onPress={() => navigateTo(ROUTES.SETTINGS)}
              style={styles.menuDrawerItem}
              testID="drawer-item-settings"
            />
            <PlusDrawerItem
              onPress={() => {
                props.navigation.closeDrawer();
                openPlus();
              }}
            />
            <Drawer.Item
              label={l10n.components.sidebarContent.menuItems.appInfo}
              icon={() => (
                <AppInfoIcon
                  width={24}
                  height={24}
                  stroke={theme.colors.primary}
                />
              )}
              active={activeRoute === ROUTES.APP_INFO}
              onPress={() => navigateTo(ROUTES.APP_INFO)}
              style={styles.menuDrawerItem}
            />
            {/* Only show Dev Tools in debug mode */}
            {isDebugMode && (
              <Drawer.Item
                label="Dev Tools"
                icon={() => (
                  <SettingsIcon
                    width={24}
                    height={24}
                    stroke={theme.colors.primary}
                  />
                )}
                active={activeRoute === ROUTES.DEV_TOOLS}
                onPress={() => navigateTo(ROUTES.DEV_TOOLS)}
                style={styles.menuDrawerItem}
              />
            )}
          </Drawer.Section>
          <Divider style={styles.divider} />
        </View>
      ),
      [l10n, theme, styles, navigateTo, props.navigation, activeRoute],
    );

    return (
      <GestureHandlerRootView style={styles.sidebarContainer}>
        <Animated.View
          style={[
            styles.contentWrapper,
            {opacity: paneOpacity},
            {
              paddingTop: header?.top ?? insets.top,
              paddingBottom: insets.bottom,
              paddingStart: I18nManager.isRTL ? insets.right : insets.left,
            },
          ]}>
          {chatSessionStore.isSelectionMode ? (
            <>
              <SelectionModeHeader
                selectedCount={chatSessionStore.selectedCount}
                onCancel={handleExitSelectionMode}
                onExport={handleBulkExport}
                onDelete={handleBulkDelete}
                l10n={l10n}
                theme={theme}
                styles={styles}
              />
              <SelectAllRow
                allSelected={chatSessionStore.allSelected}
                onToggle={() =>
                  chatSessionStore.allSelected
                    ? chatSessionStore.deselectAllSessions()
                    : chatSessionStore.selectAllSessions()
                }
                l10n={l10n}
                styles={styles}
              />
              <Divider style={styles.selectAllDivider} />
              <SectionList
                sections={sections}
                keyExtractor={keyExtractor}
                renderItem={renderItem}
                renderSectionHeader={renderSectionHeader}
                stickySectionHeadersEnabled={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.scrollViewContent}
              />
            </>
          ) : (
            <SectionList
              sections={sections}
              keyExtractor={keyExtractor}
              renderItem={renderItem}
              renderSectionHeader={renderSectionHeader}
              ListHeaderComponent={ListHeaderComponent}
              stickySectionHeadersEnabled={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.scrollViewContent}
            />
          )}
        </Animated.View>
        <RenameModal
          visible={sessionToRename !== null}
          onClose={() => setSessionToRename(null)}
          session={sessionToRename}
        />
      </GestureHandlerRootView>
    );
  },
);
