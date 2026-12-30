/**
 * Jest mock for `@pocketpalai/react-native-speech`.
 *
 * The real package ships untranspiled source + TurboModule bindings, neither
 * of which Jest can load. We expose the subset PocketPal uses, including
 * `createSpeechStream` (v2.1.0+) which returns a handle with
 * `append/finalize/cancel`. Each stream is a jest-tracked object so tests
 * can assert on the calls forwarded into it.
 */

type FinishListener = (event: {utteranceId?: string}) => void;
const finishListeners = new Set<FinishListener>();

type StartListener = (event: {utteranceId?: string}) => void;
const startListeners = new Set<StartListener>();

const onStart = jest.fn((listener: StartListener) => {
  startListeners.add(listener);
  return {
    remove: jest.fn(() => {
      startListeners.delete(listener);
    }),
  };
});

/** Test helper: emit an `onStart` event to all registered listeners. */
export const __emitStart = (utteranceId?: string) => {
  for (const l of Array.from(startListeners)) {
    l({utteranceId});
  }
};

/** Test helper: number of currently-registered onStart listeners. */
export const __startListenerCount = () => startListeners.size;

/** Test helper: clear onStart listeners between tests. */
export const __resetStartListeners = () => {
  startListeners.clear();
};

const onFinish = jest.fn((listener: FinishListener) => {
  finishListeners.add(listener);
  return {
    remove: jest.fn(() => {
      finishListeners.delete(listener);
    }),
  };
});

/**
 * Test helper: emit an `onFinish` event to all registered listeners.
 * Exported so tests can drive the streaming chain without a real native
 * module.
 */
export const __emitFinish = (utteranceId?: string) => {
  for (const l of Array.from(finishListeners)) {
    l({utteranceId});
  }
};

/** Test helper: number of currently-registered onFinish listeners. */
export const __finishListenerCount = () => finishListeners.size;

/** Test helper: clear listeners between tests. */
export const __resetFinishListeners = () => {
  finishListeners.clear();
};

export interface MockSpeechStream {
  voiceId?: string;
  options?: Record<string, unknown>;
  append: jest.Mock;
  finalize: jest.Mock;
  cancel: jest.Mock;
  onProgress: jest.Mock;
}

const createdStreams: MockSpeechStream[] = [];

const createSpeechStream = jest.fn(
  (voiceId?: string, options?: Record<string, unknown>): MockSpeechStream => {
    const stream: MockSpeechStream = {
      voiceId,
      options,
      append: jest.fn(),
      finalize: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
      onProgress: jest.fn(() => jest.fn()),
    };
    createdStreams.push(stream);
    return stream;
  },
);

/** The native rejection when Android's system speech engine did not start. */
export const __engineStartFailure = () =>
  Object.assign(new Error('Failed to initialize TTS engine'), {
    code: 'speech_error',
  });

/**
 * Test helper: the next stream behaves like the library's when the system
 * engine does not start (2.11.6): its first batch fails, `onError` fires
 * once, later appends are dropped, and `finalize()` rejects with that error.
 */
export const __failNextStreamEngineStart = () => {
  createSpeechStream.mockImplementationOnce(
    (voiceId?: string, options?: Record<string, unknown>) => {
      const error = __engineStartFailure();
      let failed = false;
      const stream: MockSpeechStream = {
        voiceId,
        options,
        append: jest.fn(() => {
          if (failed) {
            return;
          }
          failed = true;
          (options?.onError as ((e: Error) => void) | undefined)?.(error);
        }),
        finalize: jest.fn(() => Promise.reject(error)),
        cancel: jest.fn().mockResolvedValue(undefined),
        onProgress: jest.fn(() => jest.fn()),
      };
      createdStreams.push(stream);
      return stream;
    },
  );
};

/** Test helper: list of streams created since the last reset. */
export const __getCreatedStreams = (): MockSpeechStream[] => createdStreams;

/** Test helper: clear stream history between tests. */
export const __resetCreatedStreams = () => {
  createdStreams.length = 0;
};

const Speech = {
  initialize: jest.fn().mockResolvedValue(undefined),
  speak: jest.fn().mockResolvedValue(undefined),
  stop: jest.fn().mockResolvedValue(undefined),
  release: jest.fn().mockResolvedValue(undefined),
  getAvailableVoices: jest.fn().mockResolvedValue([
    {
      identifier: 'com.apple.voice.Sarah',
      name: 'Sarah',
      language: 'en-US',
      quality: 0,
    },
  ]),
  openVoiceDataInstaller: jest.fn().mockResolvedValue(undefined),
  createSpeechStream,
  onStart,
  onFinish,
  registerEngine: jest.fn(),
  getEngineSupport: jest
    .fn()
    .mockResolvedValue({supported: false, reason: 'not-compiled'}),
};

export default Speech;

export const onAudioInterruption = jest.fn(() => ({remove: jest.fn()}));

/** Mirror of the fork's `TTSEngine` enum — minimum surface used by tests. */
export enum TTSEngine {
  OS_NATIVE = 'os-native',
  KOKORO = 'kokoro',
  SUPERTONIC = 'supertonic',
  POCKET = 'pocket',
  KITTEN = 'kitten',
}
