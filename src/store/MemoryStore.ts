import {makeAutoObservable, observable, runInAction} from 'mobx';
import {makePersistable} from 'mobx-persist-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import DeviceInfo from 'react-native-device-info';

const PROBE_LOG_SIZE = 5;

let buildId: string | undefined;

/** Probes measure the OS, so an OS update starts a fresh log. */
export const osBuildId = (): string => {
  buildId ??= DeviceInfo.getBuildIdSync() || 'unknown';
  return buildId;
};

export interface ProbeLog {
  buildId: string;
  /** Safe reaches of pressure-stopped probes, oldest first. */
  stops: number[];
}

/** What the memory probe measured on this phone. */
export class MemoryStore {
  probeLog: ProbeLog | undefined = undefined;
  hydrated: Promise<void>;

  constructor() {
    makeAutoObservable<MemoryStore, 'hydrated'>(
      this,
      {hydrated: false, probeLog: observable.ref},
      {autoBind: true},
    );
    this.hydrated = makePersistable(this, {
      name: 'MemoryStore',
      properties: ['probeLog'],
      storage: AsyncStorage,
    }).then(
      () => undefined,
      err => {
        console.warn('[MemoryStore] hydration failed:', err);
      },
    );
  }

  async recordStop(reachedBytes: number): Promise<void> {
    await this.hydrated;
    const current = osBuildId();
    runInAction(() => {
      const stops =
        this.probeLog?.buildId === current && Array.isArray(this.probeLog.stops)
          ? this.probeLog.stops
          : [];
      this.probeLog = {
        buildId: current,
        stops: [...stops, reachedBytes].slice(-PROBE_LOG_SIZE),
      };
    });
  }
}

export const memoryStore = new MemoryStore();
