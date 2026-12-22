import * as React from 'react';
import {Animated, Appearance, StatusBar, StyleSheet, View} from 'react-native';

import {observer} from 'mobx-react';
import {isHydrated} from 'mobx-persist-store';
import {NavigationContainer} from '@react-navigation/native';
import {Provider as PaperProvider} from 'react-native-paper';
import {BottomSheetModalProvider} from '@gorhom/bottom-sheet';
import {
  createDrawerNavigator,
  type DrawerHeaderProps,
} from '@react-navigation/drawer';
import {getHeaderTitle, Header} from '@react-navigation/elements';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {KeyboardProvider} from 'react-native-keyboard-controller';
import {
  gestureHandlerRootHOC,
  GestureHandlerRootView,
} from 'react-native-gesture-handler';

import {asrStore, purchaseStore, ttsStore, uiStore} from './src/store';
import {AdaptiveLayoutProvider, useAdaptiveLayout, useTheme} from './src/hooks';
import {useDeepLinking} from './src/hooks/useDeepLinking';
import {useNavigationBarAppearance} from './src/hooks/useNavigationBarAppearance';
import {Theme} from './src/utils/types';

import {l10n, initLocale} from './src/locales';
import {L10nContext} from './src/utils';
import {HEADER_ROW_HEIGHT, SIDEBAR_WIDTH} from './src/utils/adaptiveLayout';
import {withOpacity} from './src/utils/colorUtils';
import {paneOpacity} from './src/utils/paneTransition';
import {ROUTES} from './src/utils/navigationConstants';

import {
  SidebarContent,
  ModelsHeaderRight,
  PalHeaderRight,
  HeaderLeft,
  HeaderRail,
  AppWithMigration,
  TTSSetupSheet,
  DownloadOverlay,
  HubRunSheetHost,
  PlusA11yScope,
  PlusHost,
} from './src/components';
import {
  AutomationBridge,
  BenchmarkRunnerScreen,
  PlusTestFeatureScreen,
  fakeStore,
  plusShipOverride,
} from './src/__automation__';
import {
  ChatScreen,
  ModelsScreen,
  SettingsScreen,
  BenchmarkScreen,
  AboutScreen,

  // Dev tools screen. Only available in debug mode.
  DevToolsScreen,
} from './src/screens';
import PalsScreen from './src/screens/PalsScreen';
import {OnboardingStack} from './src/screens/OnboardingScreens';

// Check if app is in debug mode
const isDebugMode = __DEV__;

if (__E2E__) {
  fakeStore.restore();
  plusShipOverride.restore();
}

const Drawer = createDrawerNavigator();

// Wrapped once: a wrapper made during render is a new component every time, and
// would remount the screens whenever the navigator renders again.
const ChatRoot = gestureHandlerRootHOC(ChatScreen);
const PalsRoot = gestureHandlerRootHOC(PalsScreen);
const ModelsRoot = gestureHandlerRootHOC(ModelsScreen);
const BenchmarkRoot = gestureHandlerRootHOC(BenchmarkScreen);
const SettingsRoot = gestureHandlerRootHOC(SettingsScreen);
const AboutRoot = gestureHandlerRootHOC(AboutScreen);
const DevToolsRoot = gestureHandlerRootHOC(DevToolsScreen);
const BenchmarkRunnerRoot = __E2E__
  ? gestureHandlerRootHOC(BenchmarkRunnerScreen)
  : null;
const PlusTestFeatureRoot = __E2E__
  ? gestureHandlerRootHOC(PlusTestFeatureScreen)
  : null;

// Component that handles deep linking - must be inside NavigationContainer
const DeepLinkHandler = () => {
  useDeepLinking();
  return null;
};

// Branches between the OnboardingStack (first-launch flow) and the main
// Drawer.Navigator. Both children mount under the same provider tree —
// switching does NOT remount providers above this point.
//
// The hydration check is belt-and-suspenders. AppWithMigrationWrapper
// already gates render on `isHydrated(uiStore)`, but reading the same
// observable here keeps the contract local and survives refactors of the
// outer gate.
type SwitchPointProps = {drawer: React.ReactNode};
const SwitchPoint: React.FC<SwitchPointProps> = observer(({drawer}) => {
  if (!isHydrated(uiStore)) {
    return null;
  }
  if (!uiStore.hasCompletedOnboarding) {
    return <OnboardingStack />;
  }
  return <>{drawer}</>;
});

// Goes around the status items. The end buttons are the same component beside
// the clock and under it, so a menu or a dialog they opened survives a turn.
const AdaptiveHeader = ({layout, options, route}: DrawerHeaderProps) => {
  const {header, paneInsets} = useAdaptiveLayout();

  return (
    <View>
      <Header
        {...options}
        layout={layout}
        title={getHeaderTitle(options, route.name)}
        headerRight={undefined}
      />
      <HeaderRail
        rowStyle={[
          adaptiveHeaderStyles.endButtons,
          header && {
            top: header.top,
            right: Math.max(paneInsets.right, header.right),
          },
        ]}>
        {options.headerRight?.({canGoBack: false})}
      </HeaderRail>
    </View>
  );
};

const renderAdaptiveHeader = (props: DrawerHeaderProps) => (
  <AdaptiveHeader {...props} />
);

const adaptiveHeaderStyles = StyleSheet.create({
  endButtons: {
    position: 'absolute',
    height: HEADER_ROW_HEIGHT,
    justifyContent: 'center',
  },
});

const renderPane = ({children}: {children: React.ReactElement}) => (
  <Animated.View style={[paneStyles.fill, {opacity: paneOpacity}]}>
    {children}
  </Animated.View>
);

const paneStyles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});

// The main screens behind the sidebar. Wide windows keep the sidebar next to the
// screen; narrower ones slide it in from the edge.
const MainDrawer = () => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const l10nData = React.useContext(L10nContext);
  const {window, isWide, sidebarWidth, paneWidth, header, paneInsets} =
    useAdaptiveLayout();

  const sidebarBorder = withOpacity(theme.colors.onSurfaceVariant, 0.2);
  const headerHeight = header && {height: header.height};
  // Keeps the row of buttons level with the clock.
  const headerRow = header && {
    marginBottom: header.height - header.top - HEADER_ROW_HEIGHT,
  };
  const headerWithoutDivider = [styles.headerWithoutDivider, headerHeight];

  return (
    <Drawer.Navigator
      screenOptions={{
        headerLeft: () => <HeaderLeft />,
        drawerType: sidebarWidth > 0 ? 'permanent' : undefined,
        drawerStyle: {
          width:
            sidebarWidth ||
            (window.width > 400 ? SIDEBAR_WIDTH : window.width * 0.8),
          backgroundColor: theme.colors.surface,
          // The navigator sets the colour of one side, depending on RTL.
          borderLeftColor: sidebarBorder,
          borderRightColor: sidebarBorder,
        },
        // A folding window shrinks before this layout follows. Clip the screen
        // for that moment instead of squeezing it beside the sidebar.
        sceneStyle: {
          minWidth: paneWidth,
          backgroundColor: theme.colors.background,
        },
        // The menu button brings the hidden sidebar back in a wide window.
        swipeEnabled: !isWide,
        headerStyle: [{backgroundColor: theme.colors.background}, headerHeight],
        headerTintColor: theme.colors.onBackground,
        headerTitleStyle: styles.headerTitle,
        ...(header && {
          header: renderAdaptiveHeader,
          headerStatusBarHeight: header.top,
          headerTitleContainerStyle: headerRow,
          headerLeftContainerStyle: [
            headerRow,
            {marginStart: Math.max(paneInsets.left, header.left)},
          ],
          headerRightContainerStyle: [
            headerRow,
            {marginEnd: Math.max(paneInsets.right, header.right)},
          ],
        }),
      }}
      screenLayout={renderPane}
      drawerContent={props => <SidebarContent {...props} />}>
      <Drawer.Screen
        name={ROUTES.CHAT}
        component={ChatRoot}
        options={{
          headerShown: false,
        }}
      />
      <Drawer.Screen
        name={ROUTES.PALS}
        component={PalsRoot}
        options={{
          headerRight: () => <PalHeaderRight />,
          headerStyle: headerWithoutDivider,
          title: l10nData.screenTitles.pals,
        }}
      />
      <Drawer.Screen
        name={ROUTES.MODELS}
        component={ModelsRoot}
        options={{
          headerRight: () => <ModelsHeaderRight />,
          headerStyle: headerWithoutDivider,
          title: l10nData.screenTitles.models,
        }}
      />
      <Drawer.Screen
        name={ROUTES.BENCHMARK}
        component={BenchmarkRoot}
        options={{
          headerStyle: headerWithoutDivider,
          title: l10nData.screenTitles.benchmark,
        }}
      />
      <Drawer.Screen
        name={ROUTES.SETTINGS}
        component={SettingsRoot}
        options={{
          headerStyle: headerWithoutDivider,
          title: l10nData.screenTitles.settings,
        }}
      />
      <Drawer.Screen
        name={ROUTES.APP_INFO}
        component={AboutRoot}
        options={{
          headerStyle: headerWithoutDivider,
          title: l10nData.screenTitles.appInfo,
        }}
      />

      {/* Only show Dev Tools screen in debug mode */}
      {isDebugMode && (
        <Drawer.Screen
          name={ROUTES.DEV_TOOLS}
          component={DevToolsRoot}
          options={{
            headerStyle: headerWithoutDivider,
            title: 'Dev Tools',
          }}
        />
      )}

      {/*
        E2E-only deep-link-driven benchmark matrix runner.
        Hidden from the drawer sidebar via
        drawerItemStyle:{display:'none'}; reachable only by
        the deep link pocketpal://e2e/benchmark in the e2e
        flavor build (see useDeepLinking cold-launch effect
        and android/app/src/e2e/AndroidManifest.xml).
      */}
      {BenchmarkRunnerRoot && (
        <Drawer.Screen
          name={ROUTES.BENCHMARK_RUNNER}
          component={BenchmarkRunnerRoot}
          options={{
            headerStyle: headerWithoutDivider,
            title: 'Benchmark Runner',
            drawerItemStyle: {display: 'none'},
          }}
        />
      )}
      {PlusTestFeatureRoot && (
        <Drawer.Screen
          name={ROUTES.PLUS_TEST_FEATURE}
          component={PlusTestFeatureRoot}
          options={{
            headerStyle: headerWithoutDivider,
            title: 'Plus Test Feature',
            drawerItemStyle: {display: 'none'},
          }}
        />
      )}
    </Drawer.Navigator>
  );
};

const App = observer(() => {
  const theme = useTheme();
  useNavigationBarAppearance();
  const styles = createStyles(theme);
  const currentL10n = l10n[uiStore.language];

  // Initialize locale with the current language
  React.useEffect(() => {
    initLocale(uiStore.language);
  }, []);

  // Initialize TTS store (memory gate + AppState/session listeners).
  // Fire-and-forget: `init()` is idempotent and swallows its own errors.
  React.useEffect(() => {
    ttsStore.init().catch(() => {
      // init() swallows its own errors; catch to satisfy no-floating-promises.
    });
    asrStore.init().catch(() => {
      // init() swallows its own errors; catch to satisfy no-floating-promises.
    });
  }, []);

  React.useEffect(() => {
    purchaseStore
      .start(__E2E__ ? {store: fakeStore, beforeInit: fakeStore.restore} : {})
      .catch(error => console.warn('Purchase recovery failed:', error));
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <StatusBar barStyle={theme.dark ? 'light-content' : 'dark-content'} />
      {__E2E__ ? <AutomationBridge /> : null}
      <SafeAreaProvider>
        <KeyboardProvider statusBarTranslucent navigationBarTranslucent>
          <AdaptiveLayoutProvider>
            <PaperProvider theme={theme}>
              <L10nContext.Provider value={currentL10n}>
                <NavigationContainer>
                  <DeepLinkHandler />
                  <PlusA11yScope>
                    <BottomSheetModalProvider>
                      <SwitchPoint drawer={<MainDrawer />} />
                      <TTSSetupSheet />
                      <DownloadOverlay />
                      <HubRunSheetHost />
                    </BottomSheetModalProvider>
                  </PlusA11yScope>
                  <PlusHost />
                </NavigationContainer>
              </L10nContext.Provider>
            </PaperProvider>
          </AdaptiveLayoutProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
});

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    root: {
      flex: 1,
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
    headerTitle: {
      ...theme.fonts.titleSmall,
    },
  });

// Neutral background-only hold, rendered until mobx-persist-store has
// loaded UIStore from AsyncStorage. It is a single full-screen View whose
// only meaningful property is backgroundColor, resolved from the system
// color scheme. Deliberately carries NO branding, NO Text, NO
// SafeAreaProvider, NO insets, and NO spinner: a flat colored View has
// nothing to match against either native launch surface (iOS has a branded
// storyboard, Android has no native launch screen), so it cannot diverge
// from native on any axis and reads simply as "app launching".
const splashStyles = StyleSheet.create({
  light: {flex: 1, backgroundColor: '#ffffff'},
  dark: {flex: 1, backgroundColor: '#000000'},
});

const HydrationHold = () => (
  <View
    testID="hydration-splash"
    style={
      Appearance.getColorScheme() === 'dark'
        ? splashStyles.dark
        : splashStyles.light
    }
  />
);

// Wrap the App component with AppWithMigration to show migration UI when
// needed. Gates the first render of any theme-consuming subtree on
// mobx-persist-store hydration so persisted `language` and `colorScheme`
// are observed on first paint.
//
// The gate must wrap App itself (App calls useTheme() BEFORE <PaperProvider>
// mounts), so AppWithMigrationWrapper — which sits above App and has no
// theme dependency — is the chosen host. While unhydrated it renders the
// neutral background-only hold above.
const AppWithMigrationWrapper = observer(() => {
  if (!isHydrated(uiStore)) {
    return <HydrationHold />;
  }
  return (
    <AppWithMigration>
      <App />
    </AppWithMigration>
  );
});

export default AppWithMigrationWrapper;
