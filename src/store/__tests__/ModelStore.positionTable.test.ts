jest.unmock('../../store');
import * as RNFS from '@dr.pogodin/react-native-fs';
import {initLlama, loadLlamaModelInfo} from 'llama.rn';
import {runInAction} from 'mobx';
import {Platform} from 'react-native';

import {modelStore} from '..';
import {createModel} from '../../../jest/fixtures/models';
import {
  GGUFMemoryFixture,
  GGUFTailFixture,
  ggufMetadata,
  ggufTail,
} from '../../../jest/fixtures/ggufMemory';
import {parseGGUFMetadata} from '../../utils/memoryEstimator';
import {DraftConfig, GGUFMetadata, Model, ModelOrigin} from '../../utils/types';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

const GPT2: GGUFMemoryFixture = 'QuantFactory_gpt2.Q4_0';
const ROPE: GGUFMemoryFixture = 'gemma-4-E2B-it-Q4_0';

const metadata = (
  name: GGUFMemoryFixture,
  over: Partial<GGUFMetadata> = {},
): GGUFMetadata => ({...parseGGUFMetadata(ggufMetadata(name))!, ...over});

const gpt2 = (pos_embd_rows = 1024) =>
  createModel({
    id: `gpt2-${pos_embd_rows}`,
    ggufMetadata: metadata(GPT2, {pos_embd_rows}),
  }) as Model;

const rope = () =>
  createModel({id: 'rope', ggufMetadata: metadata(ROPE)}) as Model;

const paired = (draftModel: Model): DraftConfig => ({
  mode: 'paired',
  resolvedDraftPath: '/tmp/draft.gguf',
  draftModel,
});

const originalOS = Platform.OS;
const setOS = (os: string) =>
  Object.defineProperty(Platform, 'OS', {
    get: () => os,
    configurable: true,
  });

let stored: typeof modelStore.contextInitParams;
let log: jest.SpyInstance;

beforeEach(() => {
  stored = modelStore.contextInitParams;
  runInAction(() => {
    modelStore.contextInitParams = {
      ...stored,
      n_ctx: 2048,
      n_batch: 2048,
      n_ubatch: 2048,
    };
  });
  log = jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  runInAction(() => {
    modelStore.contextInitParams = stored;
  });
  log.mockRestore();
});

const capLines = () =>
  log.mock.calls
    .map(([line]) => line)
    .filter(line => typeof line === 'string' && line.includes('capped at'));

describe('n_ctx at a learned position table', () => {
  const effective = (model?: Model, draftConfig?: DraftConfig) =>
    modelStore.getEffectiveContextInitParams(undefined, draftConfig, model);

  it('caps a GPT-2 load at its 1024-row table, and the batches follow', async () => {
    const params = await effective(gpt2());

    expect(params).toMatchObject({
      n_ctx: 1024,
      n_batch: 1024,
      n_ubatch: 1024,
    });
    expect(capLines()).toEqual([
      '[ModelStore] n_ctx 2048 capped at 1024: position table 1024 rows',
    ]);
  });

  it('caps a user-set 4096 at the table', async () => {
    modelStore.setNContext(4096);

    await expect(effective(gpt2())).resolves.toMatchObject({n_ctx: 1024});
  });

  it('keeps a user-set n_ctx below the table', async () => {
    modelStore.setNContext(512);

    const params = await effective(gpt2());

    expect(params).toMatchObject({n_ctx: 512, n_batch: 512, n_ubatch: 512});
    expect(capLines()).toEqual([]);
  });

  it('rounds a table that is not a multiple of 256 down', async () => {
    await expect(effective(gpt2(1000))).resolves.toMatchObject({n_ctx: 768});
  });

  it('leaves a model at the requested size when its table is longer', async () => {
    await expect(effective(gpt2(8192))).resolves.toMatchObject({n_ctx: 2048});
    expect(capLines()).toEqual([]);
  });

  it.each([
    ['a RoPE model', rope],
    [
      'a GPT-2 model whose scan failed',
      () => createModel({id: 'unread', ggufMetadata: metadata(GPT2)}) as Model,
    ],
    [
      'a model with no metadata',
      () => createModel({id: 'bare', ggufMetadata: undefined}) as Model,
    ],
    ['no model', () => undefined],
  ])('sends the same params as before for %s', async (_case, model) => {
    const today = await effective();

    const params = await effective(model());

    expect(params).toEqual(today);
    expect(params.n_ctx).toBe(2048);
    expect(capLines()).toEqual([]);
  });

  it('caps at a paired draft table when the target has none', async () => {
    await expect(effective(rope(), paired(gpt2()))).resolves.toMatchObject({
      n_ctx: 1024,
    });
  });

  it('takes the shorter of the target and draft tables', async () => {
    await expect(
      effective(gpt2(2048), paired(gpt2(1024))),
    ).resolves.toMatchObject({n_ctx: 1024});
    await expect(
      effective(gpt2(1024), paired(gpt2(2048))),
    ).resolves.toMatchObject({n_ctx: 1024});
  });

  it('caps an embedded-draft load at the target table', async () => {
    await expect(effective(gpt2(), {mode: 'embedded'})).resolves.toMatchObject({
      n_ctx: 1024,
    });
  });
});

describe('loading a GPT-2 file', () => {
  const download = (tail: GGUFTailFixture, info: GGUFMemoryFixture) => {
    const captured = ggufTail(tail);
    (RNFS.read as jest.Mock).mockImplementation(captured.read);
    (RNFS.stat as jest.Mock).mockResolvedValue({
      size: captured.fileSize,
      isFile: () => true,
    });
    (loadLlamaModelInfo as jest.Mock).mockResolvedValue(ggufMetadata(info));
    const model = createModel({
      id: `hf/${tail}.gguf`,
      author: 'hf',
      repo: 'repo',
      filename: `${tail}.gguf`,
      origin: ModelOrigin.HF,
      isLocal: false,
      isDownloaded: true,
      size: captured.fileSize,
      ggufMetadata: undefined,
    }) as Model;
    runInAction(() => {
      modelStore.models = [model];
    });
    return model;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (RNFS.exists as jest.Mock).mockResolvedValue(true);
    (initLlama as jest.Mock).mockReset().mockResolvedValue({
      release: jest.fn().mockResolvedValue(undefined),
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    runInAction(() => {
      modelStore.isContextLoading = false;
      modelStore.loadingModel = undefined;
      modelStore.modelLoadError = null;
      modelStore.context = undefined;
      modelStore.activeModelId = undefined;
    });
  });

  afterEach(() => {
    (RNFS.read as jest.Mock).mockReset();
    setOS(originalOS);
  });

  it.each([
    ['android', 'QuantFactory_gpt2.Q4_0'],
    ['android', 'RichardErkhov_gpt2.Q4_0'],
    ['ios', 'QuantFactory_gpt2.Q4_0'],
  ] as const)(
    'on %s sends n_ctx 1024 for %s and keeps the setting',
    async (os, tail) => {
      setOS(os);
      const model = download(tail, GPT2);

      await modelStore.initContext(model);

      expect(initLlama).toHaveBeenCalledTimes(1);
      const [params] = (initLlama as jest.Mock).mock.calls[0];
      expect(params.n_ctx).toBe(1024);
      expect(modelStore.activeContextSettings?.n_ctx).toBe(params.n_ctx);
      expect(modelStore.contextInitParams.n_ctx).toBe(2048);
    },
  );

  it('caps a record stored before the rows were read, after reading it again', async () => {
    const model = download('QuantFactory_gpt2.Q4_0', GPT2);
    runInAction(() => {
      model.ggufMetadata = {...metadata(GPT2), metadataVersion: 4};
    });

    await modelStore.initContext(model);

    expect(model.ggufMetadata?.pos_embd_rows).toBe(1024);
    const [params] = (initLlama as jest.Mock).mock.calls[0];
    expect(params.n_ctx).toBe(1024);
  });

  it('sends the requested n_ctx for a RoPE model', async () => {
    const model = download('gemma-4-E2B-it-Q4_0', ROPE);

    await modelStore.initContext(model);

    const [params] = (initLlama as jest.Mock).mock.calls[0];
    expect(params.n_ctx).toBe(2048);
    expect(modelStore.activeContextSettings?.n_ctx).toBe(2048);
  });
});
