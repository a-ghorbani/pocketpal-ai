import {Platform} from 'react-native';
import {runInAction} from 'mobx';
import DeviceInfo from 'react-native-device-info';

import {ASR_TIERS} from '../../services/asr';
import type {EngineId} from '../../services/tts';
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
    jest.spyOn(console, 'warn').mockImplementationOnce(() => {});
    (DeviceInfo.getTotalMemory as jest.Mock).mockRejectedValueOnce(
      new Error('unavailable'),
    );
    runInAction(() => {
      modelStore.loadedModelBytes = 1e9;
    });

    await runVoiceCommand('memory::wont-fit');

    expect(modelStore.loadedModelBytes).toBe(1e9);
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
