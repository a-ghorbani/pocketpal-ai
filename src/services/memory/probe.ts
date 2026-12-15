import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {memoryStore} from '../../store/MemoryStore';
import {CONTEXT_LADDER} from '../../utils/bannerVariantResolver';

import {need} from './need';
import {residentNow} from './residentSet';
import type {MemorySet} from './types';

/** `reachedBytes` and `neededBytes` are bytes added to what was resident. */
export type Confirmed =
  | {status: 'fits'}
  | {status: 'tight'; reachedBytes: number | null; neededBytes: number | null}
  | {status: 'cancelled'};

// The native probe's chunk: a stop before one whole chunk says more about the
// moment than about the phone.
const PROBE_CHUNK_BYTES = 64 * 1024 * 1024;

// Android floor, a share of this phone's RAM: lmkd killed a Galaxy S23
// (Android 17) at 0.60-0.72 GB available. At 0.12 x MemTotal the S23 stopped
// at 0.87 GB or more and survived 20 of 20 probes; a fixed 0.25 GB floor was
// killed in 3 of 16.
export const ANDROID_AVAILABLE_FLOOR_SHARE = 0.12;

const unmeasured: Confirmed = {
  status: 'tight',
  reachedBytes: null,
  neededBytes: null,
};

/**
 * Probes the bytes `set` adds to what is resident now. Only a pressure stop
 * from an empty baseline trains capacity: a resident row is an estimate, and
 * right after a release the phone may still be settling.
 */
export const confirm = async (
  set: MemorySet,
  {afterRelease}: {afterRelease: boolean},
): Promise<Confirmed> => {
  const resident = residentNow();
  let residentBytes: number;
  let target: number;
  try {
    residentBytes = need(resident).needBytes;
    target = Math.ceil(need(set).needBytes - residentBytes);
  } catch (error) {
    console.warn('[memory] probe target failed:', error);
    return unmeasured;
  }
  if (!Number.isFinite(target)) {
    return unmeasured;
  }
  if (target <= 0) {
    return {status: 'fits'};
  }

  const started = Date.now();
  const {reachedBytes, stop} = await NativeHardwareInfo.probeMemory(
    target,
    ANDROID_AVAILABLE_FLOOR_SHARE,
  ).catch(() => ({reachedBytes: 0, stop: 'unavailable'}));
  console.log(
    `[memory] probe target ${target} reached ${reachedBytes} stop ${stop} ms ${Date.now() - started}`,
  );

  switch (stop) {
    case 'target':
      return {status: 'fits'};
    case 'cancelled':
      return {status: 'cancelled'};
    case 'pressure':
      if (
        !afterRelease &&
        residentBytes === 0 &&
        !resident.tts &&
        reachedBytes >= PROBE_CHUNK_BYTES
      ) {
        await memoryStore.recordStop(reachedBytes);
      }
      return {status: 'tight', reachedBytes, neededBytes: target};
    case 'map_failed':
      return {status: 'tight', reachedBytes, neededBytes: target};
    default:
      return unmeasured;
  }
};

/**
 * The largest ladder stop below the set's context whose bytes, with the same
 * model, projector, draft and resident set, fit in what the phone gave.
 */
export const largestFittingContext = (
  set: MemorySet,
  reachedBytes: number,
): number | null => {
  const chat = set.chat;
  if (!chat || !('model' in chat) || chat.settings?.n_ctx === undefined) {
    return null;
  }
  const {settings} = chat;
  const requested = settings.n_ctx;
  try {
    const residentBytes = need(residentNow()).needBytes;
    const fitting = [...CONTEXT_LADDER]
      .reverse()
      .filter(stop => stop < requested)
      .find(
        n_ctx =>
          need({
            ...set,
            chat: {...chat, settings: {...settings, n_ctx}},
          }).needBytes -
            residentBytes <=
          reachedBytes,
      );
    return fitting ?? null;
  } catch {
    return null;
  }
};
