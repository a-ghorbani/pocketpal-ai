import {Platform} from 'react-native';
import {runInAction} from 'mobx';

import {modelStore} from '../../../store';
import {formatBytes} from '../../../utils/formatters';
import {ASR_IOS_CEILING_SHARE, ASR_TIERS} from '../../asr/constants';
import type {AsrTier} from '../../asr/types';
import {check} from '../../memory';
import type {MemoryCheck, TotalRead} from '../../memory';
import {TTS_ENGINE_RUNTIME_BYTES} from '../../tts/constants';
import type {EngineId} from '../../tts/types';
import {toVoiceMemoryFit} from '../memoryFit';

const sttBytes = ASR_TIERS.base.runtimeBytes;
const ttsBytes = TTS_ENGINE_RUNTIME_BYTES.supertonic;

type Memory =
  | {os: 'android'; total: TotalRead}
  | {os: 'ios'; ceilingBytes: number; total: TotalRead};

const read = (bytes: number): TotalRead => ({state: 'read', bytes});
const android = (totalBytes: number): Memory => ({
  os: 'android',
  total: read(totalBytes),
});
const ios = (ceilingBytes: number, totalBytes = 6e9): Memory => ({
  os: 'ios',
  ceilingBytes,
  total: Number.isFinite(totalBytes)
    ? read(totalBytes)
    : {state: 'failed', error: new Error('unreadable')},
});
const failedAndroid: Memory = {
  os: 'android',
  total: {state: 'failed', error: new Error('unreadable')},
};

const voiceFit = ({
  memory,
  chatBytes,
  sttTier = 'base',
  engine = 'supertonic',
}: {
  memory: Memory;
  chatBytes: number;
  sttTier?: AsrTier;
  engine?: EngineId;
}) => {
  Object.defineProperty(Platform, 'OS', {
    get: () => memory.os,
    configurable: true,
  });
  runInAction(() => {
    modelStore.availableMemoryCeiling =
      memory.os === 'ios' ? memory.ceilingBytes : undefined;
  });
  const result = check(
    {
      chat: {kind: 'chat', residentBytes: chatBytes},
      stt: sttTier,
      tts: engine,
    },
    'speech',
    memory.total,
  );
  return toVoiceMemoryFit(
    result as Extract<MemoryCheck, {kind: 'checked'}>,
    sttTier,
  );
};

describe('toVoiceMemoryFit', () => {
  const originalOS = Platform.OS;
  const originalCeiling = modelStore.availableMemoryCeiling;

  afterAll(() => {
    Object.defineProperty(Platform, 'OS', {
      get: () => originalOS,
      configurable: true,
    });
    runInAction(() => {
      modelStore.availableMemoryCeiling = originalCeiling;
    });
  });

  it('counts chat and stt only for a voice that runs outside the app', () => {
    const fit = voiceFit({
      memory: android(7.4e9),
      chatBytes: 3.23e9,
      engine: 'system',
    });
    expect(fit.breakdown.rows).toEqual([
      {kind: 'chat', bytes: 3.23e9},
      {kind: 'stt', bytes: sttBytes},
    ]);
    expect(fit.breakdown.neededBytes).toBe(3.23e9 + sttBytes);
  });

  it('is tight for a 3.23 GB chat model on a 7.4 GB Android phone', () => {
    const fit = voiceFit({
      memory: android(7.4e9),
      chatBytes: 3.23e9,
      engine: 'kitten',
    });
    expect(fit.status).toBe('tight');
  });

  it('is tight for an 8 GB chat model with Small and a voice on a 16 GB phone', () => {
    const fit = voiceFit({
      memory: android(15.8e9),
      chatBytes: 8e9,
      sttTier: 'small',
    });
    expect(fit.status).toBe('tight');
    expect(fit.breakdown.totalBytes).toBe(15.8e9);
  });

  it.each([
    ['8 GB', 8e9, '8.5 GB'],
    ['9.5 GB', 9.5e9, '10 GB'],
  ])(
    'is tight for a %s chat model with Base and Phonon on a 12 GB phone',
    (_name, chatBytes, needed) => {
      const fit = voiceFit({
        memory: android(12.2e9),
        chatBytes,
        engine: 'phonon',
      });
      expect(fit.status).toBe('tight');
      expect(formatBytes(fit.breakdown.neededBytes, 1)).toBe(needed);
      expect(formatBytes(fit.breakdown.totalBytes, 1)).toBe('12.2 GB');
    },
  );

  it("won't fit when the models pass total RAM", () => {
    const fit = voiceFit({
      memory: android(7.4e9),
      chatBytes: 7.2e9,
      engine: 'kitten',
    });
    expect(fit.status).toBe('wont_fit');
    expect(fit.breakdown.totalBytes).toBe(7.4e9);
  });

  it('fits a 1.4 GB chat model on the same phone', () => {
    const fit = voiceFit({memory: android(7.4e9), chatBytes: 1.4e9});
    expect(fit.status).toBe('fits');
    expect(fit.breakdown).toEqual({
      rows: [
        {kind: 'chat', bytes: 1.4e9},
        {kind: 'stt', bytes: sttBytes},
        {kind: 'tts', bytes: ttsBytes},
      ],
      neededBytes: 1.4e9 + sttBytes + ttsBytes,
      totalBytes: 7.4e9,
    });
  });

  it('is tight on Android when whisper fits but the voice does not', () => {
    const budget = 7.4e9 * 0.45;
    const fit = voiceFit({
      memory: android(7.4e9),
      chatBytes: budget - sttBytes - ttsBytes / 2,
    });
    expect(fit.status).toBe('tight');
  });

  it('on iOS counts the chat model, whisper and the voice against pre-load free memory', () => {
    const fit = voiceFit({memory: ios(4e9), chatBytes: 2e9});
    expect(fit.status).toBe('fits');
    expect(fit.breakdown).toEqual({
      rows: [
        {kind: 'chat', bytes: 2e9},
        {kind: 'stt', bytes: sttBytes},
        {kind: 'tts', bytes: ttsBytes},
      ],
      neededBytes: 2e9 + sttBytes + ttsBytes,
      totalBytes: 6e9,
    });
  });

  it('is tight on iOS when whisper fits under pre-load free memory but the voice does not', () => {
    const fit = voiceFit({
      memory: ios(4e9),
      chatBytes: 4e9 * ASR_IOS_CEILING_SHARE - sttBytes - ttsBytes / 2,
    });
    expect(fit.status).toBe('tight');
  });

  it("on iOS won't fit only above total RAM", () => {
    const at = (chatBytes: number) =>
      voiceFit({memory: ios(4e9, 6e9), chatBytes});
    expect(at(4e9 * ASR_IOS_CEILING_SHARE - sttBytes + 1).status).toBe('tight');
    const tight = at(6e9 - sttBytes - ttsBytes);
    expect(tight.status).toBe('tight');
    expect(tight.breakdown.totalBytes).toBe(6e9);
    const wontFit = at(6e9 - sttBytes - ttsBytes + 1);
    expect(wontFit.status).toBe('wont_fit');
    expect(wontFit.breakdown.totalBytes).toBe(6e9);
  });

  it.each([
    ['1.7B', 1.9e9, 'fits'],
    ['4B Q4', 3.2e9, 'tight'],
  ] as const)(
    'on iOS with 4.2 GB free before any load, chat model %s with Base → %s',
    (_name, chatBytes, status) => {
      expect(voiceFit({memory: ios(4.2e9), chatBytes}).status).toBe(status);
    },
  );

  it('on iOS passes an unreadable total RAM through when tight', () => {
    const fit = voiceFit({memory: ios(4e9, Infinity), chatBytes: 4e9});
    expect(fit.status).toBe('tight');
    expect(fit.breakdown.totalBytes).toBe(Infinity);
  });

  it('fits with no rows on iOS while pre-load free memory is unknown', () => {
    const fit = voiceFit({memory: ios(0), chatBytes: 9e9});
    expect(fit).toEqual({
      status: 'fits',
      sttTier: 'base',
      breakdown: {rows: [], neededBytes: 0, totalBytes: 0},
    });
  });

  it('counts the given tier and names it on the fit', () => {
    const fit = voiceFit({
      memory: android(7.4e9),
      chatBytes: 1.4e9,
      sttTier: 'small',
    });
    expect(fit.sttTier).toBe('small');
    expect(fit.breakdown.rows).toContainEqual({
      kind: 'stt',
      bytes: 650_000_000,
    });
  });

  it('names the tier on the early fits result too', () => {
    const fit = voiceFit({
      memory: failedAndroid,
      chatBytes: 0,
      sttTier: 'large-turbo',
    });
    expect(fit.sttTier).toBe('large-turbo');
  });

  it('fits with no rows when memory could not be read', () => {
    const fit = voiceFit({memory: failedAndroid, chatBytes: 9e9});
    expect(fit).toEqual({
      status: 'fits',
      sttTier: 'base',
      breakdown: {rows: [], neededBytes: 0, totalBytes: 0},
    });
  });

  const memories: Memory[] = [
    android(4e9),
    android(7.4e9),
    android(15.8e9),
    ios(0),
    ios(4.2e9),
    ios(4.2e9, Infinity),
  ];
  const grid = memories.flatMap(memory =>
    [0, 1.36e9, 3.23e9, 8e9].flatMap(chatBytes =>
      (['base', 'small'] as const).flatMap(sttTier =>
        (['kitten', 'supertonic'] as const).map(
          engine => [memory, chatBytes, sttTier, engine] as const,
        ),
      ),
    ),
  );

  it.each(grid)(
    'fits exactly when the rows fit the budget (%o, chat %d, %s, %s)',
    (memory, chatBytes, sttTier, engine) => {
      const fit = voiceFit({memory, chatBytes, sttTier, engine});
      const needed =
        chatBytes +
        ASR_TIERS[sttTier].runtimeBytes +
        TTS_ENGINE_RUNTIME_BYTES[engine];
      const budget =
        memory.os === 'ios'
          ? memory.ceilingBytes * ASR_IOS_CEILING_SHARE
          : (memory.total as {bytes: number}).bytes * 0.45;
      expect(fit.status === 'fits').toBe(
        (memory.os === 'ios' && memory.ceilingBytes === 0) || needed <= budget,
      );
    },
  );

  describe('Kokoro on Android', () => {
    const totalBytes = 7.5e9;
    const iosKokoroBytes = TTS_ENGINE_RUNTIME_BYTES.kokoro;
    let kokoroBytes = 0;
    jest.isolateModules(() => {
      const {Platform: isolated} = require('react-native');
      const os = isolated.OS;
      Object.defineProperty(isolated, 'OS', {
        configurable: true,
        get: () => 'android',
      });
      kokoroBytes = require('../../tts/constants').TTS_ENGINE_RUNTIME_BYTES
        .kokoro;
      Object.defineProperty(isolated, 'OS', {
        configurable: true,
        get: () => os,
      });
    });

    beforeAll(() => {
      TTS_ENGINE_RUNTIME_BYTES.kokoro = kokoroBytes;
    });

    afterAll(() => {
      TTS_ENGINE_RUNTIME_BYTES.kokoro = iosKokoroBytes;
    });

    const fitWith = (chatBytes: number, engine: EngineId = 'kokoro') =>
      voiceFit({memory: android(totalBytes), chatBytes, engine});
    const roomForChat = () => totalBytes - sttBytes - kokoroBytes;

    it("won't fit when chat, Base and Kokoro pass total RAM", () => {
      const fit = fitWith(roomForChat() + 1);

      expect(fit.status).toBe('wont_fit');
      expect(fit.breakdown.rows).toContainEqual({
        kind: 'tts',
        bytes: kokoroBytes,
      });
    });

    it('is tight up to total RAM, where the FP32 figure would not fit', () => {
      expect(fitWith(roomForChat()).status).toBe('tight');
      expect(TTS_ENGINE_RUNTIME_BYTES.supertonic).toBe(500_000_000);
      expect(fitWith(roomForChat(), 'supertonic').status).toBe('wont_fit');
    });
  });
});
