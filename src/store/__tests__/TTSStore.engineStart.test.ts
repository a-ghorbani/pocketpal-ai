import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import Speech from '@pocketpalai/react-native-speech';

import {
  __failNextStreamEngineStart,
  __getCreatedStreams,
  __resetCreatedStreams,
} from '../../../__mocks__/external/@pocketpalai/react-native-speech';

jest.mock('mobx-persist-store', () => ({
  makePersistable: jest.fn().mockReturnValue(Promise.resolve()),
}));

jest.mock('../ModelStore', () => ({
  modelStore: require('../../../__mocks__/stores/modelStore').mockModelStore,
}));

const mockHoldSpeechService = jest.fn().mockResolvedValue(undefined);
const mockReleaseSpeechService = jest.fn();
jest.mock('../../services/tts/speechService', () => ({
  holdSpeechService: (copy: unknown) => mockHoldSpeechService(copy),
  releaseSpeechService: () => mockReleaseSpeechService(),
  onSpeechServiceStop: () => () => {},
}));

import {TTSStore} from '../TTSStore';
import {ttsRuntime} from '../../services/tts';
import type {Voice} from '../../services/tts';

const SYSTEM_VOICE: Voice = {
  id: 'en-us-x-sfg-local',
  name: 'Voice 2',
  engine: 'system',
  language: 'en-US',
};

const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setImmediate(r));
  }
};

const makeStore = async () => {
  (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValueOnce(8 * 1024 ** 3);
  const store = new TTSStore();
  await store.init();
  store.setCurrentVoice(SYSTEM_VOICE);
  return store;
};

const reply = async (store: TTSStore, messageId: string) => {
  store.onAssistantMessageStart(messageId);
  await flush();
  store.onAssistantMessageChunk(messageId, 'Paris is the capital. ');
  store.onAssistantMessageChunk(messageId, 'It lies on the Seine.');
  store.onAssistantMessageComplete(
    messageId,
    'Paris is the capital. It lies on the Seine.',
  );
  await flush();
};

describe('TTSStore when the Android system speech engine never starts', () => {
  const platform = Platform.OS;
  const unhandled = jest.fn();
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    __resetCreatedStreams();
    ttsRuntime._resetForTests();
    Platform.OS = 'android';
    process.on('unhandledRejection', unhandled);
    consoleError = jest.spyOn(console, 'error');
  });

  afterEach(() => {
    process.off('unhandledRejection', unhandled);
    consoleError.mockRestore();
    Platform.OS = platform;
  });

  const expectNoUserVisibleError = async () => {
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  };

  it('ends an auto-spoken reply at idle, releases the service, and speaks the next reply', async () => {
    const store = await makeStore();
    store.setAutoSpeak(true);
    await flush();
    __failNextStreamEngineStart();

    await reply(store, 'msg-1');

    const [failed] = __getCreatedStreams();
    expect(failed.options).not.toHaveProperty('onError');
    expect(failed.finalize).toHaveBeenCalledTimes(1);
    expect(store.playbackState).toEqual({mode: 'idle'});
    expect(mockHoldSpeechService).toHaveBeenCalledTimes(1);
    expect(mockReleaseSpeechService).toHaveBeenCalledTimes(1);
    await expectNoUserVisibleError();

    await reply(store, 'msg-2');

    const next = __getCreatedStreams()[1];
    expect(next.append.mock.calls.map(([t]) => t).join('')).toBe(
      'Paris is the capital. It lies on the Seine.',
    );
    expect(next.finalize).toHaveBeenCalledTimes(1);
    expect(store.playbackState).toEqual({mode: 'idle'});
    expect(mockReleaseSpeechService).toHaveBeenCalledTimes(2);
    await expectNoUserVisibleError();
  });

  it('ends a Play at idle and plays again on a second tap', async () => {
    const store = await makeStore();
    __failNextStreamEngineStart();

    await store.play('msg-1', 'Paris is the capital.');

    expect(store.playbackState).toEqual({mode: 'idle'});
    expect(mockReleaseSpeechService).toHaveBeenCalledTimes(1);
    await expectNoUserVisibleError();

    await store.play('msg-1', 'Paris is the capital.');

    const [, second] = __getCreatedStreams();
    expect(second.append).toHaveBeenCalledWith('Paris is the capital.');
    expect(second.finalize).toHaveBeenCalledTimes(1);
    expect(store.playbackState).toEqual({mode: 'idle'});
    await expectNoUserVisibleError();
  });

  it('marks a voice reply as failed speech and opens the next one clean', async () => {
    const store = await makeStore();
    store.setVoiceOutputActive(true);
    __failNextStreamEngineStart();

    await reply(store, 'msg-1');

    expect(store.voiceStreamFailed).toBe('msg-1');
    expect(store.voiceSpeechStarted).toBeNull();
    expect(store.playbackState).toEqual({mode: 'idle'});
    expect(mockHoldSpeechService).not.toHaveBeenCalled();
    await expectNoUserVisibleError();

    await reply(store, 'msg-2');

    expect(store.voiceStreamFailed).toBeNull();
    expect(store.playbackState).toEqual({mode: 'idle'});
    expect(Speech.createSpeechStream).toHaveBeenCalledTimes(2);
    await expectNoUserVisibleError();
  });
});
