import {Platform} from 'react-native';
import {runInAction} from 'mobx';
import DeviceInfo from 'react-native-device-info';

import {ASR_TIERS} from '../../services/asr';
import type {AsrTier} from '../../services/asr';
import type {TotalRead} from '../../services/memory';
import {TTS_ENGINE_RUNTIME_BYTES, ttsRuntime} from '../../services/tts';
import type {Engine, EngineId} from '../../services/tts';
import {toVoiceMemoryFit} from '../../services/voice';
import {
  asrStore,
  chatSessionStore,
  modelStore,
  ttsStore,
  voiceModeStore,
} from '../../store';

import * as RNFS from '@dr.pogodin/react-native-fs';

import {vtrace} from '../../utils/voiceTrace';
import {runVoiceCommand, voiceTraceDump} from '../voiceAutomation';

const memory = jest.requireActual('../../services/memory');

/** What voice entry would show for `engine` after the forced band. */
const voiceEntryFit = async (engine: EngineId) => {
  const tier = asrStore.selectedTier;
  return toVoiceMemoryFit(
    await memory.checkNow(
      memory.withTtsSwap(
        memory.withAdded(memory.residentNow(), {stt: tier}),
        engine,
      ),
      'speech',
    ),
    tier,
  );
};

/** The forced band's write before it moved onto the memory module. */
const previousForcedBytes = (
  os: 'ios' | 'android',
  availableMemoryCeiling: number | undefined,
  total: TotalRead,
  wontFit: boolean,
  tier: AsrTier,
  engine: EngineId | undefined,
): number | undefined => {
  const totalBytes = total.state === 'read' ? total.bytes : undefined;
  let device:
    | {os: 'ios'; ceilingBytes: number; totalBytes: number}
    | {os: 'android'; totalBytes: number}
    | null;
  if (os === 'ios') {
    device = {
      os,
      ceilingBytes: availableMemoryCeiling ?? 0,
      totalBytes: totalBytes ?? Infinity,
    };
  } else {
    device = totalBytes === undefined ? null : {os, totalBytes};
  }
  if (!device || (wontFit && !Number.isFinite(device.totalBytes))) {
    return undefined;
  }
  const budget =
    device.os === 'ios' ? device.ceilingBytes * 0.8 : device.totalBytes * 0.45;
  const stt = ASR_TIERS[tier].runtimeBytes;
  const tts = TTS_ENGINE_RUNTIME_BYTES[engine ?? 'supertonic'] ?? 0;
  const pastBudget = Math.max(tts / 2, 1);
  return wontFit
    ? device.totalBytes - stt + 1
    : budget + pastBudget - stt - tts;
};

const leaveLoaded = (id: EngineId) =>
  ttsRuntime.acquire(
    {id, loadInto: jest.fn().mockResolvedValue(undefined)} as unknown as Engine,
    async () => undefined,
  );

describe('runVoiceCommand', () => {
  const initialOS = Platform.OS;

  afterEach(() => {
    Platform.OS = initialOS;
  });

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    (voiceModeStore as any).reset();
    runInAction(() => {
      (ttsStore as any).currentVoice = {
        id: 'F1',
        name: 'F1',
        engine: 'supertonic',
      };
    });
  });

  it.each([
    ['unlock::on', true],
    ['unlock::off', false],
  ])('%s sets the unlock override', async (cmd, unlocked) => {
    await runVoiceCommand(cmd);
    expect(voiceModeStore.isUnlocked).toBe(unlocked);
  });

  it('unlock::plus clears the override so the Plus entitlement decides', async () => {
    await runVoiceCommand('unlock::on');
    await runVoiceCommand('unlock::plus');
    expect(voiceModeStore.unlockOverride).toBeNull();
  });

  it.each([
    ['gate::on', true],
    ['gate::off', false],
  ])('%s moves the device tier across the gate', async (cmd, supported) => {
    await runVoiceCommand(cmd);
    expect(voiceModeStore.supported).toBe(supported);
  });

  it.each([
    ['state::listening', {phase: 'listening', micMuted: false}],
    ['state::muted', {phase: 'listening', micMuted: true}],
    ['state::thinking', {phase: 'thinking'}],
    ['state::speaking', {phase: 'speaking'}],
    ['state::error', {phase: 'listening', lastError: 'reply_failed'}],
    ['state::bar', {phase: 'listening', presentation: 'bar'}],
    ['state::closed', {phase: 'closed'}],
  ])('%s forces the session state', async (cmd, expected) => {
    await runVoiceCommand(cmd);
    expect(voiceModeStore).toMatchObject(expected);
  });

  describe('setup', () => {
    afterEach(() => {
      runInAction(() => {
        asrStore.selectedTier = 'base';
        asrStore.downloadStates.small = 'not_installed';
      });
    });

    it.each([
      ['setup::complete', 'ready'],
      ['setup::incomplete', 'not_installed'],
    ])('%s sets the in-use whisper tier to %s', async (cmd, state) => {
      runInAction(() => {
        asrStore.selectedTier = 'small';
      });
      await runVoiceCommand(cmd);
      expect(asrStore.downloadStates.small).toBe(state);
    });
  });

  it.each([
    ['android', 'memory::tight', 'tight'],
    ['android', 'memory::wont-fit', 'wont_fit'],
    ['ios', 'memory::tight', 'tight'],
    ['ios', 'memory::wont-fit', 'wont_fit'],
  ] as const)(
    'on %s, %s sizes the chat model for that band',
    async (os, cmd, status) => {
      Platform.OS = os;
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8e9);
      await runVoiceCommand(cmd);

      const fit = await voiceEntryFit('supertonic');
      expect(fit.status).toBe(status);
    },
  );

  it.each(['memory::tight', 'memory::wont-fit'] as const)(
    'with a system voice, %s sizes the chat model with no voice share',
    async cmd => {
      Platform.OS = 'android';
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8e9);
      runInAction(() => {
        (ttsStore as any).currentVoice = {
          id: 'en-gb-x-gba-local',
          name: 'Voice 1',
          engine: 'system',
        };
      });
      await runVoiceCommand(cmd);

      const fit = await voiceEntryFit('system');
      expect(fit.status).toBe(cmd === 'memory::tight' ? 'tight' : 'wont_fit');
      expect(fit.breakdown.rows.map(r => r.kind)).toEqual(['chat', 'stt']);
    },
  );

  it.each(['android', 'ios'] as const)(
    'on %s, memory::wont-fit sizes the models past total RAM',
    async os => {
      Platform.OS = os;
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8e9);
      await runVoiceCommand('memory::wont-fit');

      const stt = ASR_TIERS[asrStore.selectedTier].runtimeBytes;
      expect((modelStore.loadedModelBytes ?? 0) + stt).toBeGreaterThan(8e9);
    },
  );

  it('on iOS with total RAM unreadable, memory::wont-fit leaves the chat size alone', async () => {
    Platform.OS = 'ios';
    (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(
      new Error('unavailable'),
    );
    runInAction(() => {
      modelStore.loadedModelBytes = 1e9;
    });

    await runVoiceCommand('memory::wont-fit');

    expect(modelStore.loadedModelBytes).toBe(1e9);
  });

  describe('forced bands against their previous writes', () => {
    const UNTOUCHED = 123;
    const original = {
      availableMemoryCeiling: modelStore.availableMemoryCeiling,
      loadedModelBytes: modelStore.loadedModelBytes,
      selectedTier: asrStore.selectedTier,
    };

    afterEach(() => {
      ttsRuntime._resetForTests();
      runInAction(() => {
        Object.assign(modelStore, {
          availableMemoryCeiling: original.availableMemoryCeiling,
          loadedModelBytes: original.loadedModelBytes,
        });
        asrStore.selectedTier = original.selectedTier;
      });
    });

    const totals: TotalRead[] = [
      ...[-1, 0, 2e9, 2.9e9, 4e9, 8e9, 12e9].map(
        bytes => ({state: 'read', bytes}) as const,
      ),
      {state: 'failed', error: new Error('read failed')},
    ];
    const engines = [
      undefined,
      'system',
      'kitten',
      'kokoro',
      'supertonic',
      'phonon',
    ] as const;
    const tiers = ['base', 'small', 'large-turbo'] as const;

    it('writes what it wrote before wherever voice entry has a fit line, and nothing elsewhere', async () => {
      const mismatches: unknown[] = [];
      let cells = 0;
      for (const os of ['ios', 'android'] as const) {
        Platform.OS = os;
        for (const ceiling of [undefined, 0, 2.5e9, 4e9, 5e9]) {
          for (const total of totals) {
            (DeviceInfo.getTotalMemory as jest.Mock).mockImplementation(() =>
              total.state === 'read'
                ? Promise.resolve(total.bytes)
                : Promise.reject(new Error('read failed')),
            );
            for (const wontFit of [false, true]) {
              for (const tier of tiers) {
                for (const engine of engines) {
                  for (const sameLoaded of [false, true]) {
                    cells++;
                    ttsRuntime._resetForTests();
                    if (sameLoaded && engine) {
                      await leaveLoaded(engine);
                    }
                    runInAction(() => {
                      modelStore.availableMemoryCeiling = ceiling;
                      modelStore.loadedModelBytes = UNTOUCHED;
                      asrStore.selectedTier = tier;
                      (ttsStore as any).currentVoice = engine
                        ? {id: 'v', name: 'v', engine}
                        : null;
                    });
                    await runVoiceCommand(
                      wontFit ? 'memory::wont-fit' : 'memory::tight',
                    );
                    const written = modelStore.loadedModelBytes;
                    const previous = previousForcedBytes(
                      os,
                      ceiling,
                      total,
                      wontFit,
                      tier,
                      engine,
                    );
                    const hasFitLine =
                      os === 'android'
                        ? total.state === 'read'
                        : (ceiling ?? 0) !== 0;
                    const cell = {os, ceiling, total, wontFit, tier, engine};
                    if (hasFitLine) {
                      if (written !== (previous ?? UNTOUCHED)) {
                        mismatches.push({...cell, written, previous});
                      }
                    } else {
                      const entry = await voiceEntryFit(engine ?? 'supertonic');
                      if (written !== UNTOUCHED || entry.status !== 'fits') {
                        mismatches.push({...cell, written, entry});
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
      expect(cells).toBe(5760);
      expect(mismatches).toEqual([]);
    });

    it.each([
      ['ios', 'memory::tight', 'tight'],
      ['ios', 'memory::wont-fit', 'wont_fit'],
      ['android', 'memory::tight', 'tight'],
      ['android', 'memory::wont-fit', 'wont_fit'],
    ] as const)(
      'on %s with Kokoro left loaded and a Kitten voice, %s lands %s for voice entry',
      async (os, cmd, status) => {
        Platform.OS = os;
        (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8e9);
        runInAction(() => {
          modelStore.availableMemoryCeiling = 5e9;
          (ttsStore as any).currentVoice = {
            id: 'k',
            name: 'k',
            engine: 'kitten',
          };
        });
        await leaveLoaded('kokoro');

        await runVoiceCommand(cmd);

        const fit = await voiceEntryFit('kitten');
        expect(fit.status).toBe(status);
        expect(fit.breakdown.rows).toContainEqual({
          kind: 'tts',
          bytes: TTS_ENGINE_RUNTIME_BYTES.kokoro,
        });
      },
    );

    it.each([
      ['ios', 5e9 * 0.8],
      ['android', 8e9 * 0.45],
    ] as const)(
      'on %s with Kokoro left loaded and a Kitten voice, memory::tight sizes the band from Kokoro',
      async (os, line) => {
        Platform.OS = os;
        (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8e9);
        runInAction(() => {
          modelStore.availableMemoryCeiling = 5e9;
          (ttsStore as any).currentVoice = {
            id: 'k',
            name: 'k',
            engine: 'kitten',
          };
        });
        await leaveLoaded('kokoro');

        await runVoiceCommand('memory::tight');

        const fit = await voiceEntryFit('kitten');
        expect(fit.breakdown.neededBytes).toBeCloseTo(
          line + TTS_ENGINE_RUNTIME_BYTES.kokoro / 2,
          0,
        );
      },
    );
  });

  it('seed::spoken adds a spoken question and a spoken answer', async () => {
    await runVoiceCommand('seed::spoken');

    const rows = (
      chatSessionStore.addMessageToCurrentSession as jest.Mock
    ).mock.calls.map(([row]) => row);
    expect(rows.map(row => [row.type, row.metadata.spoken])).toEqual([
      ['text', true],
      ['assistant_turn', true],
    ]);
  });

  it('trace::dump publishes the trace and writes it to a file', async () => {
    Platform.OS = 'ios';
    await runVoiceCommand('trace::clear');
    vtrace('phase', {to: 'thinking'});

    await runVoiceCommand('trace::dump');

    expect(voiceTraceDump.get()).toMatch(/^\d+ phase to=thinking$/);
    expect(RNFS.writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/\/voice-trace\.txt$/),
      voiceTraceDump.get(),
      'utf8',
    );
  });

  it('trace::clear empties the trace and the published dump', async () => {
    vtrace('tap', {phase: 'listening'});
    await runVoiceCommand('trace::dump');
    expect(voiceTraceDump.get()).not.toBe('');

    await runVoiceCommand('trace::clear');
    await runVoiceCommand('trace::dump');

    expect(voiceTraceDump.get()).toBe('');
  });
});
