jest.unmock('../../store');
import * as fs from 'fs';
import * as path from 'path';
import {gunzipSync} from 'zlib';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {loadLlamaModelInfo} from 'llama.rn';
import {runInAction} from 'mobx';
import {Platform} from 'react-native';

import {modelStore} from '..';
import {
  GGUF_METADATA_VERSION,
  getModelMemoryRequirement,
  MemoryEstimateSettings,
  parseGGUFMetadata,
  PRE_PROBE_FIT_MARGIN,
} from '../../utils/memoryEstimator';
import {budgetFor} from '../../services/memory/budget';
import {classify} from '../../services/memory/policy';
import {GGUFTensorTail, readLocalGGUFTensorTail} from '../../utils/ggufHeader';
import {createDefaultContextInitParams} from '../../utils/contextInitParamsVersions';
import {isMTPCapable} from '../../utils/mtp';
import {
  CacheType,
  ContextInitParams,
  GGUFMetadata,
  Model,
} from '../../utils/types';
import {createModel} from '../../../jest/fixtures/models';
import {
  BufferCapture,
  FlashAttnCapture,
  GGUFMemoryFixture,
  GGUFTailFixture,
  WrittenCapture,
  bufferCapture,
  bufferCaptures,
  embeddingTensors,
  ggufFileSize,
  ggufMetadata,
  ggufTail,
  tiedCopyBytes,
  writtenCapture,
  writtenCaptures,
} from '../../../jest/fixtures/ggufMemory';
import {localReadFor} from '../../utils/__tests__/ggufFixture';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../utils/ggufHeader', () => ({
  ...jest.requireActual('../../utils/ggufHeader'),
  readLocalGGUFTensorTail: jest.fn(),
}));

const GiB = 1024 ** 3;
const OVERHEAD_BYTES_PER_VOCAB_TOKEN = 384;

type FlashAttnSetting = ContextInitParams['flash_attn_type'];

const originalOS = Platform.OS;
const setOS = (os: string) =>
  Object.defineProperty(Platform, 'OS', {
    get: () => os,
    configurable: true,
  });

const TAIL_CAPTURES: Partial<Record<GGUFMemoryFixture, GGUFTailFixture>> = {
  'gemma-3n-E2B-it-Q4_K_M': 'gemma-3n-E2B-it-Q4_K_M',
  'gemma-4-E2B-it-Q4_0': 'gemma-4-E2B-it-Q4_0',
  'gemma-4-E4B-it-Q4_0': 'gemma-4-E4B-it-Q4_0',
};

// What a lazy load maps from the file instead of holding resident.
const lazyBytes = (name: GGUFMemoryFixture) => {
  const tail = TAIL_CAPTURES[name];
  return tail ? ggufTail(tail).lazyBytes : 0;
};

async function downloadedModel(name: GGUFMemoryFixture): Promise<Model> {
  const model = createModel({
    id: name,
    filename: `${name}.gguf`,
    size: ggufFileSize(name),
    isDownloaded: true,
    ggufMetadata: undefined,
  }) as Model;
  (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce(ggufMetadata(name));
  (readLocalGGUFTensorTail as jest.Mock).mockImplementation(
    async (_path: string, _layout: unknown, names: readonly string[] = []) => ({
      ...embeddingTensors(name),
      spans: Object.fromEntries(
        names.map(tensor => [
          tensor,
          lazyBytes(name) > 0 ? [{offset: 0, nextOffset: lazyBytes(name)}] : [],
        ]),
      ),
    }),
  );
  await modelStore.fetchAndPersistGGUFMetadata(model);
  return model;
}

function settings(
  n_ctx: number,
  flash_attn_type: FlashAttnSetting,
): MemoryEstimateSettings {
  return {
    ...createDefaultContextInitParams(),
    n_ctx,
    n_batch: 512,
    n_ubatch: 512,
    cache_type_k: CacheType.F16,
    cache_type_v: CacheType.F16,
    flash_attn_type,
    no_extra_bufts: false,
    state_cache_budget_mb: 0,
  };
}

// The captured `auto` resolved to flash attention on.
const settingFor = (fa: FlashAttnCapture): FlashAttnSetting =>
  fa === 'off' ? 'off' : 'on';

const overhead = (name: GGUFMemoryFixture) =>
  Number(ggufMetadata(name)['tokenizer.ggml.tokens.length']) *
  OVERHEAD_BYTES_PER_VOCAB_TOKEN;

// What an Android CPU load holds: the buffers less what it maps lazily, the
// tied embedding's second copy, and the compute the fill wrote.
const androidReference = (name: GGUFMemoryFixture, capture: WrittenCapture) =>
  capture.model -
  lazyBytes(name) +
  tiedCopyBytes(name) +
  capture.context +
  capture.compute +
  overhead(name);

// What Metal holds: the buffers as reserved, less what the load maps lazily.
const iosReference = (name: GGUFMemoryFixture, capture: BufferCapture) =>
  capture.model -
  lazyBytes(name) +
  capture.context +
  capture.compute +
  overhead(name);

async function errorAgainst(
  name: GGUFMemoryFixture,
  n_ctx: number,
  flashAttn: FlashAttnSetting,
  reference: number,
): Promise<number> {
  const model = await downloadedModel(name);
  const estimate =
    getModelMemoryRequirement(model, undefined, settings(n_ctx, flashAttn)) /
    PRE_PROBE_FIT_MARGIN;
  return estimate / reference - 1;
}

const FAMILIES: [string, GGUFMemoryFixture][] = [
  ['dense GQA', 'Qwen_Qwen3-1.7B-Q4_K_M'],
  ['dense GQA', 'Qwen_Qwen3-4B-Q4_K_M'],
  ['dense GQA', 'HuggingFaceTB_SmolLM3-3B-Q4_0'],
  ['dense MHA', 'smollm2-1.7b-instruct-q4_k_m'],
  ['dense GQA', 'mistralai_Ministral-3-3B-Instruct-2512-Q4_0'],
  ['Phi-3.5', 'Phi-3.5-mini-instruct-Q4_K_M'],
  ['Phi-4-mini', 'microsoft_Phi-4-mini-instruct-Q4_0'],
  ['looped layers', 'Nanbeige4.3-3B-Q4_K_M'],
  ['Gemma 3 sliding window', 'gemma-3-1b-it-Q4_K_M'],
  ['Gemma 3 sliding window', 'gemma-3-4b-it-Q4_0'],
  ['Gemma 3n shared KV', 'gemma-3n-E2B-it-Q4_K_M'],
  ['Gemma 4 E-series', 'gemma-4-E2B-it-Q4_0'],
  ['Gemma 4 E-series', 'gemma-4-E4B-it-Q4_0'],
  ['hybrid short convolution', 'LFM2.5-350M-Q4_K_M'],
  ['hybrid short convolution', 'LFM2.5-1.2B-Instruct-Q4_K_M'],
  ['hybrid short convolution', 'LFM2-2.6B-Q4_K_M'],
  ['hybrid MoE', 'LFM2.5-8B-A1B-Q4_0'],
  ['hybrid gated delta', 'Qwen3.5-0.8B-Q4_0'],
  ['hybrid gated delta', 'Qwen3.5-2B-Q4_0'],
  ['hybrid gated delta', 'Qwen3.5-4B-Q4_0'],
  ['Qwen3-VL text side', 'Qwen3-VL-2B-Instruct-Q4_K_M'],
];

const expectInBand = (error: number) => {
  expect(error).toBeGreaterThanOrEqual(-0.05);
  expect(error).toBeLessThanOrEqual(0.1);
};

describe('text-side estimate against llama.cpp', () => {
  beforeEach(() => {
    (loadLlamaModelInfo as jest.Mock).mockReset();
    (readLocalGGUFTensorTail as jest.Mock).mockReset();
  });

  afterEach(() => setOS(originalOS));

  describe('on Android, against written compute and the tied copy', () => {
    beforeEach(() => setOS('android'));

    describe.each(FAMILIES)('%s (%s)', (_family, name) => {
      it.each(writtenCaptures(name).map(c => [c.n_ctx, c.fa, c] as const))(
        'is within -5%/+10% at n_ctx %i, flash attention %s',
        async (n_ctx, fa, capture) => {
          expectInBand(
            await errorAgainst(
              name,
              n_ctx,
              fa,
              androidReference(name, capture),
            ),
          );
        },
      );
    });
  });

  describe('on iOS, against reserved buffers', () => {
    beforeEach(() => setOS('ios'));

    describe.each(FAMILIES)('%s (%s)', (_family, name) => {
      it.each(bufferCaptures(name).map(c => [c.n_ctx, c.fa, c] as const))(
        'is within -5%/+10% at n_ctx %i, flash attention %s',
        async (n_ctx, fa, capture) => {
          expectInBand(
            await errorAgainst(
              name,
              n_ctx,
              settingFor(fa),
              iosReference(name, capture),
            ),
          );
        },
      );
    });
  });

  describe('flash attention setting', () => {
    const name: GGUFMemoryFixture = 'LFM2.5-1.2B-Instruct-Q4_K_M';

    it.each<[FlashAttnSetting, 'off' | 'on']>([
      ['off', 'off'],
      ['auto', 'off'],
      [undefined, 'off'],
      ['on', 'on'],
    ])(
      'on android, %s is measured against the fa=%s fill at 16k',
      async (flashAttn, filledAs) => {
        setOS('android');

        expectInBand(
          await errorAgainst(
            name,
            16384,
            flashAttn,
            androidReference(name, writtenCapture(name, 16384, filledAs)),
          ),
        );
      },
    );

    it.each<[FlashAttnSetting, FlashAttnCapture]>([
      ['off', 'off'],
      ['auto', 'auto'],
      [undefined, 'auto'],
      ['on', 'auto'],
    ])(
      'on ios, %s is measured against the fa=%s buffers at 16k',
      async (flashAttn, capturedAs) => {
        setOS('ios');

        expectInBand(
          await errorAgainst(
            name,
            16384,
            flashAttn,
            iosReference(name, bufferCapture(name, 16384, capturedAs)),
          ),
        );
      },
    );
  });

  it('stays at or under the previous estimate for Qwen3-4B Q4_K_M at 3k on Android', async () => {
    setOS('android');
    const model = await downloadedModel('Qwen_Qwen3-4B-Q4_K_M');
    // (weights + whole-model KV + (vocab + embd) x 512 x 4) x 1.1
    const previousEstimate = 3593340960;

    const requirement = getModelMemoryRequirement(
      model,
      undefined,
      settings(3072, 'off'),
    );
    const estimate = requirement / PRE_PROBE_FIT_MARGIN;

    expect(estimate).toBeLessThanOrEqual(previousEstimate);
    expect(estimate / GiB).toBeCloseTo(3.34, 2);
    expect(requirement / GiB).toBeCloseTo(3.51, 2);
  });
});

describe('tensor scan through the metadata read', () => {
  const header = new Uint8Array(
    gunzipSync(
      fs.readFileSync(
        path.join(
          __dirname,
          '../../../jest/fixtures/gguf-memory/headers/LFM2.5-350M-Q4_K_M.gguf-header.gz',
        ),
      ),
    ),
  );
  const name: GGUFMemoryFixture = 'LFM2.5-350M-Q4_K_M';
  const read = async (layout: Record<string, number> = {}) => {
    const model = createModel({
      id: name,
      filename: `${name}.gguf`,
      size: ggufFileSize(name),
      isDownloaded: true,
      ggufMetadata: undefined,
    }) as Model;
    (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      ...ggufMetadata(name),
      ...layout,
    });
    await modelStore.fetchAndPersistGGUFMetadata(model);
    return model;
  };

  beforeEach(() => {
    (loadLlamaModelInfo as jest.Mock).mockReset();
    (readLocalGGUFTensorTail as jest.Mock).mockImplementation(
      jest.requireActual('../../utils/ggufHeader').readLocalGGUFTensorTail,
    );
    setOS('android');
  });

  afterEach(() => {
    (RNFS.read as jest.Mock).mockReset();
    (readLocalGGUFTensorTail as jest.Mock).mockReset();
    setOS(originalOS);
  });

  it('stores the tied copy read from the local header with the metadata', async () => {
    (RNFS.read as jest.Mock).mockImplementation(localReadFor(header));

    const model = await read();

    expect(model.ggufMetadata).toMatchObject({
      metadataVersion: 7,
      n_vocab: 65536,
      tied_embd_bytes: 1024 * 65536 * (210 / 256),
    });
  });

  it('reads the prefix and the tensor-info tail, nothing more', async () => {
    (RNFS.read as jest.Mock).mockImplementation(localReadFor(header));

    await read();

    const calls = (RNFS.read as jest.Mock).mock.calls;
    const tailLength = calls[1][1];
    const tensorCount = new DataView(header.buffer).getUint32(8, true);
    expect(calls.map(([, length, position]) => [length, position])).toEqual([
      [24, 0],
      [tailLength, ggufMetadata(name).data_offset - tailLength],
    ]);
    expect(tailLength).toBeLessThanOrEqual(tensorCount * 119 + 32);
  });

  it('scans on iOS too, and stores no tied copy there', async () => {
    setOS('ios');
    (RNFS.read as jest.Mock).mockImplementation(localReadFor(header));

    const model = await read();

    expect(RNFS.read).toHaveBeenCalledTimes(2);
    expect(model.ggufMetadata).toMatchObject({metadataVersion: 7});
    expect(model.ggufMetadata?.tied_embd_bytes).toBeUndefined();
    expect(model.ggufMetadata?.pos_embd_rows).toBeUndefined();
  });

  it('keeps the metadata, without the field, when the scan fails, and counts the Q8_0 bound', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (RNFS.read as jest.Mock).mockImplementation(
      localReadFor(header.slice(0, 4096)),
    );

    const model = await read();
    const withBound = getModelMemoryRequirement(
      model,
      undefined,
      settings(2048, 'off'),
    );
    const scanned = {
      ...model,
      ggufMetadata: {
        ...model.ggufMetadata!,
        tied_embd_bytes: 1024 * 65536 * (210 / 256),
      },
    };

    expect(model.ggufMetadata).toMatchObject({metadataVersion: 7});
    expect(model.ggufMetadata).not.toHaveProperty('tied_embd_bytes', 0);
    expect(model.ggufMetadata?.tied_embd_bytes).toBeUndefined();
    expect(
      (withBound -
        getModelMemoryRequirement(scanned, undefined, settings(2048, 'off'))) /
        PRE_PROBE_FIT_MARGIN,
    ).toBeCloseTo(65536 * 1024 * (34 / 32) - 1024 * 65536 * (210 / 256), 0);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('tensor scan failed'),
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it.each([
    ['version 1', {version: 1}],
    ['alignment 48', {alignment: 48}],
    ['alignment 2048', {alignment: 2048}],
    ['data offset past 64 MiB', {data_offset: 64 * 1024 * 1024 + 32}],
    [
      'a data offset inside the tensor-info section',
      {data_offset: 2386656 - 32},
    ],
  ])(
    'keeps the metadata, without the field, for a reported %s',
    async (_case, layout) => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      (RNFS.read as jest.Mock).mockImplementation(localReadFor(header));

      const model = await read(layout);

      expect(model.ggufMetadata).toMatchObject({metadataVersion: 7});
      expect(model.ggufMetadata?.tied_embd_bytes).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('tensor scan failed'),
        expect.any(Error),
      );
      warn.mockRestore();
    },
  );
});

describe('position table through the metadata read', () => {
  const gpt2: GGUFMemoryFixture = 'QuantFactory_gpt2.Q4_0';
  const read = async (
    tail: GGUFTailFixture,
    os: string,
    metadata: GGUFMemoryFixture = gpt2,
  ) => {
    setOS(os);
    const captured = ggufTail(tail);
    (RNFS.read as jest.Mock).mockImplementation(captured.read);
    (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce(
      ggufMetadata(metadata),
    );
    const model = createModel({
      id: tail,
      filename: `${tail}.gguf`,
      size: captured.fileSize,
      isDownloaded: true,
      ggufMetadata: undefined,
    }) as Model;
    await modelStore.fetchAndPersistGGUFMetadata(model);
    return model;
  };

  beforeEach(() => {
    (loadLlamaModelInfo as jest.Mock).mockReset();
    (readLocalGGUFTensorTail as jest.Mock).mockImplementation(
      jest.requireActual('../../utils/ggufHeader').readLocalGGUFTensorTail,
    );
  });

  afterEach(() => {
    (RNFS.read as jest.Mock).mockReset();
    (readLocalGGUFTensorTail as jest.Mock).mockReset();
    setOS(originalOS);
  });

  it.each([
    ['android', 'QuantFactory_gpt2.Q4_0'],
    ['android', 'RichardErkhov_gpt2.Q4_0'],
    ['ios', 'QuantFactory_gpt2.Q4_0'],
    ['ios', 'RichardErkhov_gpt2.Q4_0'],
  ] as const)('stores the rows on %s for %s', async (os, tail) => {
    const model = await read(tail, os);

    expect(model.ggufMetadata).toMatchObject({
      metadataVersion: 7,
      architecture: 'gpt2',
      context_length: 1024,
      pos_embd_rows: 1024,
    });
  });

  it('stores no rows for a RoPE model', async () => {
    const model = await read(
      'gemma-4-E2B-it-Q4_0',
      'ios',
      'gemma-4-E2B-it-Q4_0',
    );

    expect(model.ggufMetadata?.lazy_bytes).toBe(
      ggufTail('gemma-4-E2B-it-Q4_0').lazyBytes,
    );
    expect(model.ggufMetadata?.pos_embd_rows).toBeUndefined();
  });

  it.each([
    ['one dim', [1024]],
    ['three dims', [768, 1024, 1]],
    ['a zero dim', [768, 0]],
    ['a dim past 2^53', [768, 2 ** 53 + 2]],
  ])('stores no rows for a table with %s', async (_case, dims) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (readLocalGGUFTensorTail as jest.Mock).mockResolvedValueOnce({
      posEmbd: {type: 0, dims},
      hasOutput: true,
      spans: {},
    });

    const model = await read('QuantFactory_gpt2.Q4_0', 'android');

    expect(model.ggufMetadata).toMatchObject({architecture: 'gpt2'});
    expect(model.ggufMetadata?.pos_embd_rows).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('position_embd.weight'),
      dims,
    );
    warn.mockRestore();
  });

  it('keeps the metadata without rows when the scan throws', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (readLocalGGUFTensorTail as jest.Mock).mockRejectedValueOnce(
      new Error('gguf tensor count out of range'),
    );

    const model = await read('QuantFactory_gpt2.Q4_0', 'ios');

    expect(model.ggufMetadata).toMatchObject({
      metadataVersion: 7,
      architecture: 'gpt2',
    });
    expect(model.ggufMetadata?.pos_embd_rows).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('n_ctx stays uncapped'),
      expect.any(Error),
    );
    warn.mockRestore();
  });
});

describe('lazy tensors through the metadata read', () => {
  const GEMMA4_TAILS: GGUFTailFixture[] = [
    'gemma-4-E2B-it-Q4_0',
    'gemma-4-E2B-it-Q4_K_M',
    'gemma-4-E4B-it-Q4_0',
    'gemma-4-E4B-it-Q4_K_M',
  ];
  const metadataFor = (tail: GGUFTailFixture): GGUFMemoryFixture =>
    tail.startsWith('gemma-4-E2B')
      ? 'gemma-4-E2B-it-Q4_0'
      : tail.startsWith('gemma-4-E4B')
        ? 'gemma-4-E4B-it-Q4_0'
        : 'gemma-3n-E2B-it-Q4_K_M';
  const read = async (
    tail: GGUFTailFixture,
    readBytes = ggufTail(tail).read,
  ) => {
    const captured = ggufTail(tail);
    const model = createModel({
      id: tail,
      filename: `${tail}.gguf`,
      size: captured.fileSize,
      isDownloaded: true,
      ggufMetadata: undefined,
    }) as Model;
    (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      ...ggufMetadata(metadataFor(tail)),
      data_offset: captured.layout.dataOffset,
    });
    (RNFS.read as jest.Mock).mockImplementation(readBytes);
    await modelStore.fetchAndPersistGGUFMetadata(model);
    return model;
  };

  beforeEach(() => {
    (loadLlamaModelInfo as jest.Mock).mockReset();
    (readLocalGGUFTensorTail as jest.Mock).mockImplementation(
      jest.requireActual('../../utils/ggufHeader').readLocalGGUFTensorTail,
    );
  });

  afterEach(() => {
    (RNFS.read as jest.Mock).mockReset();
    (readLocalGGUFTensorTail as jest.Mock).mockReset();
    setOS(originalOS);
  });

  describe.each(['android', 'ios'])('on %s', os => {
    beforeEach(() => setOS(os));

    it.each(GEMMA4_TAILS)(
      'stores the per-layer embedding bytes read from the %s tail',
      async tail => {
        const model = await read(tail);

        expect(model.ggufMetadata).toMatchObject({
          metadataVersion: 7,
          architecture: 'gemma4',
          lazy_bytes: ggufTail(tail).lazyBytes,
        });
        expect(model.ggufMetadata?.tied_embd_bytes === undefined).toBe(
          os === 'ios',
        );
        expect(RNFS.read).toHaveBeenCalledTimes(2);
      },
    );

    it('stores no lazy bytes for Gemma 3n, whose architecture reads nothing lazily', async () => {
      const model = await read('gemma-3n-E2B-it-Q4_K_M');

      expect(model.ggufMetadata).toMatchObject({architecture: 'gemma3n'});
      expect(model.ggufMetadata?.lazy_bytes).toBeUndefined();
      expect(model.ggufMetadata?.pos_embd_rows).toBeUndefined();
      expect(RNFS.read).toHaveBeenCalledTimes(2);
    });

    it('lowers the E2B estimate by the per-layer embedding, on the metadata path', async () => {
      const model = await read('gemma-4-E2B-it-Q4_0');
      const full = {
        ...model,
        ggufMetadata: {...model.ggufMetadata!, lazy_bytes: undefined},
      };
      const lowered = getModelMemoryRequirement(
        model,
        undefined,
        settings(2048, 'off'),
      );

      expect(
        getModelMemoryRequirement(full, undefined, settings(2048, 'off')) -
          lowered,
      ).toBeCloseTo(1614807040 * PRE_PROBE_FIT_MARGIN, 0);
      expect(lowered).toBeLessThan(model.size);
    });
  });

  describe('on android, each field from the same read stands alone', () => {
    const actual = jest.requireActual('../../utils/ggufHeader')
      .readLocalGGUFTensorTail as typeof readLocalGGUFTensorTail;
    const tamperedRead = (tamper: (tail: GGUFTensorTail) => GGUFTensorTail) =>
      (readLocalGGUFTensorTail as jest.Mock).mockImplementation(
        async (...args: Parameters<typeof readLocalGGUFTensorTail>) =>
          tamper(await actual(...args)),
      );
    let warn: jest.SpyInstance;

    beforeEach(() => {
      setOS('android');
      warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => warn.mockRestore());

    it('keeps the lazy bytes when the token_embd descriptor is unrecognised', async () => {
      tamperedRead(tail => ({...tail, tokenEmbd: {type: 9999, dims: [1]}}));

      const model = await read('gemma-4-E2B-it-Q4_0');

      expect(model.ggufMetadata?.lazy_bytes).toBe(
        ggufTail('gemma-4-E2B-it-Q4_0').lazyBytes,
      );
      expect(model.ggufMetadata?.tied_embd_bytes).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('keeps the tied copy when the lazy tensor is listed twice', async () => {
      tamperedRead(tail => {
        const [ple] = tail.spans['per_layer_token_embd.weight'];
        return {
          ...tail,
          spans: {'per_layer_token_embd.weight': [ple, ple]},
        };
      });

      const model = await read('gemma-4-E2B-it-Q4_0');

      expect(model.ggufMetadata?.lazy_bytes).toBeUndefined();
      expect(model.ggufMetadata?.tied_embd_bytes).toEqual(expect.any(Number));
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the metadata without lazy or tied bytes when the tail exceeds the scan cap', async () => {
    setOS('android');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const captured = ggufTail('gemma-4-E2B-it-Q4_0');
    const overCap = async (file: string, length: number, position: number) => {
      if (position !== 0) {
        return captured.read(file, length, position);
      }
      const prefix = Buffer.from(
        await captured.read(file, length, position),
        'base64',
      );
      prefix.writeUInt32LE(1025, 8);
      return prefix.toString('base64');
    };

    const model = await read('gemma-4-E2B-it-Q4_0', overCap);

    expect(model.ggufMetadata).toMatchObject({
      metadataVersion: 7,
      architecture: 'gemma4',
    });
    expect(model.ggufMetadata?.lazy_bytes).toBeUndefined();
    expect(model.ggufMetadata?.tied_embd_bytes).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('tensor scan failed'),
      expect.any(Error),
    );
    warn.mockRestore();
  });
});

describe('metadata stored by an earlier version', () => {
  // What the scalar-only parse stored: a per-layer head_count_kv fell back to
  // head_count, and the vocabulary came from a per-architecture table.
  const lfm2V1: GGUFMetadata = {
    architecture: 'lfm2',
    n_layers: 16,
    n_embd: 2048,
    n_head: 32,
    n_head_kv: 32,
    n_vocab: 65536,
    n_embd_head_k: 64,
    n_embd_head_v: 64,
    context_length: 128000,
  };
  const qwen35V1: GGUFMetadata = {
    architecture: 'qwen35',
    n_layers: 25,
    n_embd: 1024,
    n_head: 8,
    n_head_kv: 2,
    n_vocab: 128000,
    n_embd_head_k: 256,
    n_embd_head_v: 256,
    context_length: 262144,
    nextn_predict_layers: 1,
  };
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const storedModel = (name: GGUFMemoryFixture, stored: GGUFMetadata) => {
    runInAction(() => {
      modelStore.models = [
        createModel({
          id: name,
          filename: `${name}.gguf`,
          size: ggufFileSize(name),
          isDownloaded: true,
          ggufMetadata: stored,
        }) as Model,
      ];
    });
    return modelStore.models[0];
  };
  const backfill = () =>
    (
      modelStore as unknown as {loadMissingGGUFMetadata: () => void}
    ).loadMissingGGUFMetadata();

  beforeEach(() => {
    (loadLlamaModelInfo as jest.Mock).mockReset();
  });

  it('is re-read at launch, and the estimate follows', async () => {
    const model = storedModel('LFM2.5-1.2B-Instruct-Q4_K_M', lfm2V1);
    const before = getModelMemoryRequirement(
      model,
      undefined,
      settings(16384, 'off'),
    );
    (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce(
      ggufMetadata('LFM2.5-1.2B-Instruct-Q4_K_M'),
    );

    backfill();
    await flush();

    expect(model.ggufMetadata).toMatchObject({
      metadataVersion: 7,
      n_head_kv: 8,
      context_length: 128000,
    });
    expect(
      getModelMemoryRequirement(model, undefined, settings(16384, 'off')),
    ).toBeLessThan(before);
  });

  it.each([5, 6])(
    'is re-read once when stored at version %i',
    async metadataVersion => {
      const name = 'LFM2.5-1.2B-Instruct-Q4_K_M';
      const model = storedModel(name, {
        ...parseGGUFMetadata(ggufMetadata(name))!,
        metadataVersion,
      });
      (loadLlamaModelInfo as jest.Mock).mockResolvedValue(ggufMetadata(name));

      backfill();
      await flush();

      expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
      expect(model.ggufMetadata?.metadataVersion).toBe(GGUF_METADATA_VERSION);

      backfill();
      await flush();

      expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
    },
  );

  it.each([2, 3])(
    'is re-read for a looped model stored at version %i without its loop count, and the estimate counts every pass',
    async metadataVersion => {
      const name = 'Nanbeige4.3-3B-Q4_K_M';
      const model = storedModel(name, {
        ...parseGGUFMetadata(ggufMetadata(name))!,
        num_loops: undefined,
        metadataVersion,
      });
      const before = getModelMemoryRequirement(
        model,
        undefined,
        settings(4096, 'off'),
      );
      (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce(
        ggufMetadata(name),
      );

      backfill();
      await flush();

      expect(model.ggufMetadata?.num_loops).toBe(2);
      expect(
        getModelMemoryRequirement(model, undefined, settings(4096, 'off')),
      ).toBeGreaterThan(before);
    },
  );

  it('stays readable while the header read is in flight', async () => {
    const model = storedModel('Qwen3.5-0.8B-Q4_0', qwen35V1);
    const stored = model.ggufMetadata;
    let finishRead: (info: Record<string, unknown>) => void = () => {};
    (loadLlamaModelInfo as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => {
        finishRead = resolve;
      }),
    );

    backfill();
    await flush();

    expect(model.ggufMetadata).toBe(stored);
    expect(isMTPCapable(model)).toBe(false);
    expect(model.ggufMetadata?.context_length).toBe(262144);

    finishRead(ggufMetadata('Qwen3.5-0.8B-Q4_0'));
    await flush();

    expect(model.ggufMetadata).toMatchObject({
      metadataVersion: 7,
      nextn_predict_layers: 1,
      context_length: 262144,
    });
  });

  it('is kept when the header read fails', async () => {
    const model = storedModel('Qwen3.5-0.8B-Q4_0', qwen35V1);
    const stored = model.ggufMetadata;
    (loadLlamaModelInfo as jest.Mock).mockRejectedValueOnce(
      new Error('std::runtime_error'),
    );

    backfill();
    await flush();

    expect(model.ggufMetadata).toBe(stored);
  });

  it('is kept unstamped when the header is one the parse now rejects', async () => {
    const tooDeep = {...qwen35V1, n_layers: 513};
    const model = storedModel('Qwen3.5-0.8B-Q4_0', tooDeep);
    const stored = model.ggufMetadata;
    (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce({
      ...ggufMetadata('Qwen3.5-0.8B-Q4_0'),
      'qwen35.block_count': '513',
    });

    backfill();
    await flush();

    expect(model.ggufMetadata).toBe(stored);
    expect(
      getModelMemoryRequirement(model, undefined, settings(4096, 'off')),
    ).toBe(model.size * 1.2);
  });

  it('is not re-read once current', async () => {
    const model = await downloadedModel('Qwen_Qwen3-4B-Q4_K_M');
    storedModel('Qwen_Qwen3-4B-Q4_K_M', model.ggufMetadata!);

    backfill();
    await flush();

    expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
  });
});

describe('load check for a looped model on a Galaxy S23', () => {
  // Calibration read from the app's storage on a Galaxy S23 (7,242,452 kB RAM).
  const total = {state: 'read', bytes: 7242452 * 1024} as const;
  const calibration = {
    largestSuccessfulLoad: 3879648024,
    availableMemoryCeiling: 3782918144,
  };
  const original = {
    largestSuccessfulLoad: modelStore.largestSuccessfulLoad,
    availableMemoryCeiling: modelStore.availableMemoryCeiling,
  };

  beforeEach(() => {
    setOS('android');
    runInAction(() => Object.assign(modelStore, calibration));
  });

  afterEach(() => {
    setOS(originalOS);
    runInAction(() => Object.assign(modelStore, original));
  });

  it.each([
    [2048, 'fits'],
    [4096, 'tight'],
  ])('classes the n_ctx %i load as %s', async (n_ctx, status) => {
    const model = await downloadedModel('Nanbeige4.3-3B-Q4_K_M');
    const budget = budgetFor('load', total);
    if (budget.kind !== 'line') {
      throw new Error('no load budget');
    }

    expect(
      classify(
        getModelMemoryRequirement(model, undefined, settings(n_ctx, 'off')),
        budget,
      ),
    ).toBe(status);
  });
});
