import {useSyncExternalStore} from 'react';
import {NativeEventEmitter} from 'react-native';

import NativeDisplayRegions, {
  type DisplayRegions,
} from '../specs/NativeDisplayRegions';

const NO_REGIONS: DisplayRegions = {status: null, fold: null};

let regions = NativeDisplayRegions?.getRegions() ?? NO_REGIONS;

const subscribe = (onChange: () => void) => {
  if (!NativeDisplayRegions) {
    return () => {};
  }
  const subscription = new NativeEventEmitter(NativeDisplayRegions).addListener(
    'onDisplayRegionsChange',
    next => {
      regions = next as unknown as DisplayRegions;
      onChange();
    },
  );
  // The window may have changed between the first read and this listener.
  regions = NativeDisplayRegions.getRegions();
  return () => subscription.remove();
};

const getSnapshot = () => regions;

/** The parts of the window the system keeps for itself, as they change. */
export const useDisplayRegions = (): DisplayRegions =>
  useSyncExternalStore(subscribe, getSnapshot);
