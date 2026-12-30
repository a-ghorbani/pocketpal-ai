import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {I18nManager, useWindowDimensions} from 'react-native';

import {comparer} from 'mobx';
import {observer} from 'mobx-react';
import {
  useSafeAreaFrame,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import {uiStore} from '../store';
import {
  computeAdaptiveLayout,
  CONTENT_MAX_WIDTH,
  readableMargins,
  type AdaptiveLayout,
} from '../utils/adaptiveLayout';

import {useDisplayRegions} from './useDisplayRegions';

const AdaptiveLayoutContext = createContext<AdaptiveLayout | null>(null);

const NO_INSETS = {top: 0, right: 0, bottom: 0, left: 0};
const NO_REGIONS = {status: null, fold: null};

// The longest wait for a window, its safe area and its regions to agree.
const SETTLE_MS = 300;

/** Lays the app out again whenever the window is resized, folded or opened. */
export const AdaptiveLayoutProvider: React.FC<{children: React.ReactNode}> =
  observer(({children}) => {
    const {width, height} = useSafeAreaFrame();
    const insets = useSafeAreaInsets();
    const regions = useDisplayRegions();
    const {sidebarHidden} = uiStore;

    const latest = useMemo(
      () =>
        computeAdaptiveLayout({width, height}, insets, regions, {
          sidebarHidden,
          isRTL: I18nManager.isRTL,
        }),
      [width, height, insets, regions, sidebarHidden],
    );

    // A turn or a fold reports the window, its safe area and the status items
    // one after the other. In between, the status items fit nowhere and the
    // header would be lost, with any menu it has open. Keep the last layout
    // that held together until the next one does.
    const [layout, setLayout] = useState(latest);
    const isNew = !comparer.structural(latest, layout);
    const isSettled =
      latest.header !== null ||
      layout.header === null ||
      regions.status === null;
    if (isNew && isSettled) {
      setLayout(latest);
    }
    useEffect(() => {
      if (!isNew || isSettled) {
        return undefined;
      }
      const timer = setTimeout(() => setLayout(latest), SETTLE_MS);
      return () => clearTimeout(timer);
    }, [latest, isNew, isSettled]);

    return (
      <AdaptiveLayoutContext.Provider value={layout}>
        {children}
      </AdaptiveLayoutContext.Provider>
    );
  });

export const useAdaptiveLayout = (): AdaptiveLayout => {
  const layout = useContext(AdaptiveLayoutContext);
  const {width, height} = useWindowDimensions();

  return useMemo(
    () =>
      layout ??
      computeAdaptiveLayout({width, height}, NO_INSETS, NO_REGIONS, {
        sidebarHidden: true,
        isRTL: I18nManager.isRTL,
      }),
    [layout, width, height],
  );
};

/**
 * Margins for the content of a scrolling screen: clear of the status items and
 * no wider than `maxWidth`. The scroll view itself keeps the full width.
 */
export const useContentMargins = (maxWidth: number = CONTENT_MAX_WIDTH) => {
  const layout = useAdaptiveLayout();

  return useMemo(() => {
    const {left, right} = readableMargins(layout, maxWidth);
    return {marginLeft: left, marginRight: right};
  }, [layout, maxWidth]);
};

/**
 * Keeps the scroll indicator of a full-width screen next to its content. The
 * system places it once, often while the open drawer still holds the screen
 * aside, and leaves it in the middle of the text.
 */
export const useScrollIndicatorProps = () => {
  const {paneInsets} = useAdaptiveLayout();
  const {bottom} = useSafeAreaInsets();

  return useMemo(
    () => ({
      automaticallyAdjustsScrollIndicatorInsets: false,
      scrollIndicatorInsets: {right: paneInsets.right, bottom},
    }),
    [paneInsets.right, bottom],
  );
};
