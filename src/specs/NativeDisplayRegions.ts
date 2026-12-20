import type {TurboModule} from 'react-native';
import {Platform, TurboModuleRegistry} from 'react-native';

export interface DisplayRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayRegions {
  /**
   * The block where the system draws the clock and the network status, and the
   * camera when it sits with them. Null where the system reports none.
   */
  status: DisplayRegion | null;
  /** The crease of a foldable display. Null while the display lies flat. */
  fold: DisplayRegion | null;
}

export interface Spec extends TurboModule {
  getRegions(): DisplayRegions;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

const NativeDisplayRegions: Spec | null | undefined =
  Platform.OS === 'ios'
    ? TurboModuleRegistry.get<Spec>('DisplayRegions')
    : null;

export default NativeDisplayRegions;
