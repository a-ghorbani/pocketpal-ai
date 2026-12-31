jest.unmock('../../store');
import {initLlama, loadLlamaModelInfo} from 'llama.rn';
import {runInAction} from 'mobx';
import * as RNFS from '@dr.pogodin/react-native-fs';

import {ggufMetadata as capturedModelInfo} from '../../../jest/fixtures/ggufMemory';
import {createModel} from '../../../jest/fixtures/models';
import {checkNow} from '../../services/memory';
import {
  GGUF_METADATA_VERSION,
  parseGGUFMetadata,
} from '../../utils/memoryEstimator';
import {
  isDraftOnlyModel,
  isDraftVerdictPending,
  isMTPCapable,
} from '../../utils/mtp';
import {Model, ModelOrigin} from '../../utils/types';
import {resolveDraftCandidate} from '../draftResolution';
import {modelStore} from '..';

// Each fixture is derived from a real GGUF file, read-only: `modelInfo` is
// what llama.rn's loadLlamaModelInfo returns for it, `prefix` its first 24
// bytes, and `tail` its verbatim bytes in the window that ends at data_offset.
// Sources (Hugging Face path, SHA-256 of the whole file):
//   ggml-org/Qwen3.5-4B-GGUF/mtp-Qwen3.5-4B-Q4_0.gguf
//     ed8be990c89a87df4bfa09201707802fb0a59308ce10cda664a820ee352e71df
//   ggml-org/Qwen3.8-Flash-Next-GGUF/mtp-Qwen3.8-Flash-Next-Q4_0.gguf
//     a27ac69780379db307a1aabbd9ab1aaf8e9df935c0609d505629dc60455a22de
//   unsloth/Qwen3.5-0.8B-MTP-GGUF/Qwen3.5-0.8B-Q4_0.gguf
//     380a01e92fb3eae00c2da19e41f2fa28eb407a5e458cdfcd43391e57e46f7d20
//   ggml-org/Qwen3.5-4B-GGUF/Qwen3.5-4B-Q4_K_M.gguf
//     217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14
//   SimeronAI/Marlin-4B/Marlin-4B-Q4_K_M.gguf
//     0cc87d65eadfa1323765ff362e1e21645d139e5ebb1487c8a382c6667a63faa6
//   ggml-org/gemma-4-E2B-it-GGUF/mtp-gemma-4-E2B-it-Q8_0.gguf
//     c4fba8d43b40c9fab8c3db15ca6ef00fd28192208753f1f038269c176437068a
import marlin4B from '../../../jest/fixtures/ggufHeaders/Marlin-4B-Q4_K_M.json';
import mtpGemma4E2B from '../../../jest/fixtures/ggufHeaders/mtp-gemma-4-E2B-it-Q8_0.json';
import mtpQwen35_4B from '../../../jest/fixtures/ggufHeaders/mtp-Qwen3.5-4B-Q4_0.json';
import mtpQwen38FlashNext from '../../../jest/fixtures/ggufHeaders/mtp-Qwen3.8-Flash-Next-Q4_0.json';
import qwen35_08B from '../../../jest/fixtures/ggufHeaders/Qwen3.5-0.8B-Q4_0.json';
import qwen35_4B from '../../../jest/fixtures/ggufHeaders/Qwen3.5-4B-Q4_K_M.json';
// The record an Android build of this app persisted after downloading
// mtp-Qwen3.5-4B-Q4_0.gguf through Hugging Face search (read from its
// ModelStore storage on the device, unedited).
import persistedDraftRecord from '../../../jest/fixtures/ggufHeaders/mtp-Qwen3.5-4B-Q4_0.record.json';

jest.mock('../../services/downloads', () => ({
  DownloadCancelledError: class extends Error {},
  downloadManager: {
    isDownloading: jest.fn().mockReturnValue(false),
    startDownload: jest.fn(),
    cancelDownload: jest.fn(),
    setCallbacks: jest.fn(),
    syncWithActiveDownloads: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

type HeaderFixture = {
  source: {file: string; bytes: number};
  modelInfo: Record<string, string | number> & {
    data_offset: number;
    'general.architecture': string;
  };
  prefix: {offset: number; base64: string};
  tail: {offset: number; length: number; base64: string};
};

// Serves the file the way the device would: its real size, and its real
// bytes for the captured ranges. Any other range was not captured.
const serveFile = (header: HeaderFixture) => {
  const ranges = [header.prefix, header.tail].map(range => ({
    start: range.offset,
    bytes: Buffer.from(range.base64, 'base64'),
  }));
  (RNFS.stat as jest.Mock).mockResolvedValue({
    size: header.source.bytes,
    isFile: () => true,
  });
  (RNFS.read as jest.Mock).mockImplementation(
    async (_path: string, length: number, position: number) => {
      const range = ranges.find(
        ({start, bytes}) =>
          position >= start && position + length <= start + bytes.length,
      );
      if (!range) {
        throw new Error(`range ${position}+${length} not in the fixture`);
      }
      return range.bytes
        .subarray(position - range.start, position - range.start + length)
        .toString('base64');
    },
  );
  (loadLlamaModelInfo as jest.Mock).mockResolvedValue(header.modelInfo);
};

const hfRecord = (author: string, repo: string, filename: string): Model =>
  createModel({
    id: `${author}/${repo}/${filename}`,
    author,
    repo,
    name: filename.replace(/\.gguf$/, ''),
    filename,
    origin: ModelOrigin.HF,
    isLocal: false,
    isDownloaded: true,
    ggufMetadata: undefined,
  }) as Model;

const readHeader = async (model: Model, header: HeaderFixture) => {
  serveFile(header);
  modelStore.models = [model];
  await modelStore.fetchAndPersistGGUFMetadata(model);
  // The header was read: the record now carries the file's own architecture.
  expect(model.ggufMetadata?.architecture).toBe(
    header.modelInfo['general.architecture'],
  );
};

describe('draft-only GGUF after its header is read (real headers)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (RNFS.exists as jest.Mock).mockResolvedValue(true);
  });

  it.each([
    ['ggml-org', 'Qwen3.5-4B-GGUF', mtpQwen35_4B],
    ['ggml-org', 'Qwen3.8-Flash-Next-GGUF', mtpQwen38FlashNext],
  ])(
    '%s/%s draft (target arch, nextn, no trunk) stays draft-only',
    async (author, repo, header) => {
      const model = hfRecord(author, repo, header.source.file);
      expect(isDraftOnlyModel(model)).toBe(true);

      await readHeader(model, header as HeaderFixture);

      expect(model.ggufMetadata?.nextn_predict_layers).toBe(1);
      expect(isDraftOnlyModel(model)).toBe(true);
    },
  );

  it('reads the same metadata the device persisted for the draft', async () => {
    const model = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      mtpQwen35_4B.source.file,
    );

    await readHeader(model, mtpQwen35_4B);

    expect(model.ggufMetadata).toMatchObject({
      ...persistedDraftRecord.ggufMetadata,
      n_vocab: mtpQwen35_4B.modelInfo['tokenizer.ggml.tokens.length'],
      has_trunk: false,
    });
  });

  it('a draft record persisted after its header was read is draft-only', () => {
    const record = {...persistedDraftRecord} as unknown as Model;

    expect(record.ggufMetadata?.architecture).toBe('qwen35');
    expect(isDraftOnlyModel(record)).toBe(true);
  });

  const prefixAndWindow = (header: HeaderFixture) => {
    const path = (RNFS.read as jest.Mock).mock.calls[0][0];
    return [
      [path, 24, 0, 'base64'],
      [
        path,
        header.tail.length,
        header.modelInfo.data_offset - header.tail.length,
        'base64',
      ],
    ];
  };

  it('reads the trunk and the tensor tail from the 24-byte prefix and the tail window only', async () => {
    const model = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      mtpQwen35_4B.source.file,
    );

    await readHeader(model, mtpQwen35_4B);

    expect((RNFS.read as jest.Mock).mock.calls).toEqual([
      ...prefixAndWindow(mtpQwen35_4B),
      ...prefixAndWindow(mtpQwen35_4B),
    ]);
  });

  it('reads the tensor tail but no trunk for a header without MTP layers', async () => {
    const model = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      qwen35_4B.source.file,
    );

    await readHeader(model, qwen35_4B);

    expect((RNFS.read as jest.Mock).mock.calls).toEqual(
      prefixAndWindow(qwen35_4B),
    );
    expect(model.ggufMetadata?.has_trunk).toBeUndefined();
  });

  it.each([
    ['mtp-Qwen3.5-4B-Q4_0', mtpQwen35_4B],
    ['mtp-Qwen3.8-Flash-Next-Q4_0', mtpQwen38FlashNext],
  ])(
    'the %s draft header under a chat-like file name is draft-only once read',
    async (_source, header) => {
      const model = hfRecord(
        'ggml-org',
        'Qwen3.5-4B-GGUF',
        'Qwen3.5-4B-draft-Q4_0.gguf',
      );
      expect(isDraftOnlyModel(model)).toBe(false);

      await readHeader(model, header as HeaderFixture);

      expect(model.ggufMetadata?.has_trunk).toBe(false);
      expect(isDraftOnlyModel(model)).toBe(true);
    },
  );

  it('a chat header with embedded MTP layers under an mtp- file name is loadable once read', async () => {
    const model = hfRecord(
      'unsloth',
      'Qwen3.5-0.8B-MTP-GGUF',
      'mtp-Qwen3.5-0.8B-Q4_0.gguf',
    );
    expect(isDraftOnlyModel(model)).toBe(true);

    await readHeader(model, qwen35_08B);

    expect(model.ggufMetadata?.has_trunk).toBe(true);
    expect(isDraftOnlyModel(model)).toBe(false);
  });

  it.each([
    ['unsloth', 'Qwen3.5-0.8B-MTP-GGUF', qwen35_08B.source.file, qwen35_08B],
    ['ggml-org', 'Qwen3.5-4B-GGUF', qwen35_4B.source.file, qwen35_4B],
    // A filename never overrides a chat model the header proves.
    ['ggml-org', 'Qwen3.5-4B-GGUF', 'mtp-Qwen3.5-4B-Q4_K_M.gguf', qwen35_4B],
  ])(
    '%s/%s/%s chat model stays loadable',
    async (author, repo, filename, header) => {
      const model = hfRecord(author, repo, filename);

      await readHeader(model, header as HeaderFixture);

      expect(isDraftOnlyModel(model)).toBe(false);
    },
  );
});

describe('loading a draft-only GGUF (real headers)', () => {
  const activeContext = {
    release: jest.fn().mockResolvedValue(undefined),
    isMultimodalEnabled: jest.fn().mockResolvedValue(false),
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

  const expectRefused = () => {
    expect(initLlama).not.toHaveBeenCalled();
    expect(modelStore.isContextLoading).toBe(false);
    expect(modelStore.loadingModel).toBeUndefined();
    expect(modelStore.modelLoadError).toBeNull();
  };

  it('refuses a draft whose header was read', async () => {
    const model = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      mtpQwen35_4B.source.file,
    );
    await readHeader(model, mtpQwen35_4B);

    await expect(modelStore.initContext(model)).resolves.toBeNull();

    expectRefused();
  });

  it('selecting a draft whose header was read starts no load', async () => {
    const model = hfRecord(
      'ggml-org',
      'Qwen3.8-Flash-Next-GGUF',
      mtpQwen38FlashNext.source.file,
    );
    await readHeader(model, mtpQwen38FlashNext);

    await modelStore.selectModel(model);

    expectRefused();
  });

  it('refuses the draft record persisted before the trunk was read, without reading it', async () => {
    const record = JSON.parse(JSON.stringify(persistedDraftRecord)) as Model;
    modelStore.models = [record];

    await expect(modelStore.initContext(record)).resolves.toBeNull();

    expectRefused();
    expect(loadLlamaModelInfo).not.toHaveBeenCalled();
    expect(RNFS.read).not.toHaveBeenCalled();
  });

  it('reads a draft header under a chat-like file name before refusing it, keeping the active model', async () => {
    serveFile(mtpQwen35_4B);
    const model = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      'Qwen3.5-4B-draft-Q4_0.gguf',
    );
    modelStore.models = [model];
    runInAction(() => {
      modelStore.context = activeContext as any;
      modelStore.activeModelId = 'chat-model';
    });

    await expect(modelStore.initContext(model)).resolves.toBeNull();

    expect(model.ggufMetadata?.has_trunk).toBe(false);
    expectRefused();
    expect(activeContext.release).not.toHaveBeenCalled();
    expect(modelStore.activeModelId).toBe('chat-model');
  });

  it('reads a chat header with embedded MTP layers at load time and loads it', async () => {
    serveFile(qwen35_08B);
    const model = hfRecord(
      'unsloth',
      'Qwen3.5-0.8B-MTP-GGUF',
      qwen35_08B.source.file,
    );
    modelStore.models = [model];

    await modelStore.initContext(model);

    expect(model.ggufMetadata?.has_trunk).toBe(true);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('a refused draft leaves a chat load already under way to finish', async () => {
    const chat = hfRecord(
      'unsloth',
      'Qwen3.5-0.8B-MTP-GGUF',
      qwen35_08B.source.file,
    );
    const draft = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      mtpQwen35_4B.source.file,
    );
    await readHeader(chat, qwen35_08B);
    await readHeader(draft, mtpQwen35_4B);
    modelStore.models = [chat, draft];
    let memoryChecked: (() => void) | undefined;
    (checkNow as jest.Mock).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          memoryChecked = () =>
            resolve({
              kind: 'checked',
              status: 'fits',
              needBytes: 0,
              fitBytes: 0,
              totalBytes: 0,
              rows: [],
            });
        }),
    );

    const chatLoad = modelStore.initContext(chat);
    while (!memoryChecked) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    await expect(modelStore.initContext(draft)).resolves.toBeNull();
    memoryChecked();
    await chatLoad;

    expect(initLlama).toHaveBeenCalledTimes(1);
    const [params] = (initLlama as jest.Mock).mock.calls[0];
    expect(params.model).toMatch(/Qwen3\.5-0\.8B-Q4_0\.gguf$/);
  });

  it('still pairs the draft with a width-matching target when loading the target', async () => {
    const draft = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      mtpQwen35_4B.source.file,
    );
    const target = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      qwen35_4B.source.file,
    );
    await readHeader(draft, mtpQwen35_4B);
    await readHeader(target, qwen35_4B);
    modelStore.models = [target, draft];
    modelStore.setSpeculativeEnabled(true);
    modelStore.setSelectedDraftModel(draft.id);

    try {
      expect(isDraftOnlyModel(draft)).toBe(true);

      await modelStore.initContext(target);

      expect(initLlama).toHaveBeenCalledTimes(1);
      const [params] = (initLlama as jest.Mock).mock.calls[0];
      expect(params.model).toMatch(/Qwen3\.5-4B-Q4_K_M\.gguf$/);
      expect(params.model_draft).toMatch(/mtp-Qwen3\.5-4B-Q4_0\.gguf$/);
    } finally {
      modelStore.setSpeculativeEnabled(false);
      modelStore.setSelectedDraftModel(undefined);
    }
  });
});

describe('a tensor-name read that fails (real headers)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    (RNFS.exists as jest.Mock).mockResolvedValue(true);
  });

  afterEach(() => {
    (console.warn as jest.Mock).mockRestore();
  });

  const failReads = {
    rejected: () =>
      (RNFS.read as jest.Mock).mockRejectedValue(new Error('EIO')),
    short: () => {
      const serve = (RNFS.read as jest.Mock).getMockImplementation()!;
      (RNFS.read as jest.Mock).mockImplementation(
        async (path: string, length: number, position: number) => {
          const base64 = await serve(path, length, position);
          return length === 24
            ? base64
            : Buffer.from(base64, 'base64').subarray(1).toString('base64');
        },
      );
    },
  };

  const readFailing = async (
    model: Model,
    header: HeaderFixture,
    failure: keyof typeof failReads,
  ) => {
    serveFile(header);
    failReads[failure]();
    modelStore.models = [model];
    await modelStore.fetchAndPersistGGUFMetadata(model);
  };

  it.each(['rejected', 'short'] as const)(
    'keeps an mtp- named draft draft-only when the read is %s',
    async failure => {
      const model = hfRecord(
        'ggml-org',
        'Qwen3.5-4B-GGUF',
        mtpQwen35_4B.source.file,
      );

      await readFailing(model, mtpQwen35_4B, failure);

      expect(model.ggufMetadata?.architecture).toBe('qwen35');
      expect(model.ggufMetadata?.has_trunk).toBeUndefined();
      expect(isDraftVerdictPending(model)).toBe(true);
      expect(isDraftOnlyModel(model)).toBe(true);
    },
  );

  it.each(['rejected', 'short'] as const)(
    'keeps a normally named chat model with MTP layers loadable when the read is %s',
    async failure => {
      const model = hfRecord(
        'unsloth',
        'Qwen3.5-0.8B-MTP-GGUF',
        qwen35_08B.source.file,
      );

      await readFailing(model, qwen35_08B, failure);

      expect(model.ggufMetadata?.has_trunk).toBeUndefined();
      expect(isDraftOnlyModel(model)).toBe(false);
    },
  );

  it.each(['rejected', 'short'] as const)(
    'leaves MTP off for a chat model with MTP layers when the read is %s',
    async failure => {
      const model = hfRecord(
        'unsloth',
        'Qwen3.5-0.8B-MTP-GGUF',
        qwen35_08B.source.file,
      );

      await readFailing(model, qwen35_08B, failure);

      expect(model.ggufMetadata?.nextn_predict_layers).toBe(1);
      expect(model.ggufMetadata?.has_nextn).toBeUndefined();
      expect(isMTPCapable(model)).toBe(false);
    },
  );

  it('selects records whose header has not answered for the launch read', async () => {
    const unread = JSON.parse(JSON.stringify(persistedDraftRecord)) as Model;
    // Stamped as the current parse, so only the draft verdict selects.
    unread.ggufMetadata!.metadataVersion = GGUF_METADATA_VERSION;
    const decided = {
      ...unread,
      id: 'decided',
      ggufMetadata: {...unread.ggufMetadata!, has_trunk: false},
    };
    const noMtp = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      qwen35_4B.source.file,
    );
    noMtp.ggufMetadata = {...decided.ggufMetadata, nextn_predict_layers: 0};
    const noHeader = hfRecord('unsloth', 'Qwen3.5-0.8B-MTP-GGUF', 'x.gguf');
    modelStore.models = [unread, decided, noMtp, noHeader];
    const fetchMetadata = modelStore.fetchAndPersistGGUFMetadata;
    const fetched: string[] = [];
    modelStore.fetchAndPersistGGUFMetadata = async (model: Model) => {
      fetched.push(model.id);
    };

    try {
      (modelStore as any).loadMissingGGUFMetadata();
      await new Promise(resolve => setTimeout(resolve, 0));
    } finally {
      modelStore.fetchAndPersistGGUFMetadata = fetchMetadata;
    }

    expect(fetched).toEqual([unread.id, noHeader.id]);
  });
});

describe('model lists with a downloaded draft-only GGUF (real headers)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (RNFS.exists as jest.Mock).mockResolvedValue(true);
  });

  it('leaves the draft out of the available models and keeps it on the Models screen', async () => {
    const draft = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      mtpQwen35_4B.source.file,
    );
    const chat = hfRecord(
      'unsloth',
      'Qwen3.5-0.8B-MTP-GGUF',
      qwen35_08B.source.file,
    );
    await readHeader(draft, mtpQwen35_4B);
    await readHeader(chat, qwen35_08B);
    modelStore.models = [draft, chat];

    expect(modelStore.availableModels.map(m => m.id)).toEqual([chat.id]);
    expect(modelStore.isModelAvailable(draft.id)).toBe(false);
    expect(modelStore.displayModels.map(m => m.id)).toEqual(
      expect.arrayContaining([draft.id, chat.id]),
    );
  });
});

describe('MTP capability once the header is read (real headers)', () => {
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
      modelStore.context = undefined;
      modelStore.activeModelId = undefined;
    });
  });

  it('a header that declares MTP layers its file lacks is not MTP-capable', async () => {
    const model = hfRecord('SimeronAI', 'Marlin-4B', marlin4B.source.file);

    await readHeader(model, marlin4B);

    expect(model.ggufMetadata).toMatchObject({
      nextn_predict_layers: 1,
      has_trunk: true,
      has_nextn: false,
    });
    expect(isMTPCapable(model)).toBe(false);
    expect(isDraftOnlyModel(model)).toBe(false);
  });

  it.each([
    ['SimeronAI', 'Marlin-4B', 'off', marlin4B, undefined],
    ['unsloth', 'Qwen3.5-0.8B-MTP-GGUF', 'embedded', qwen35_08B, 'draft-mtp'],
  ])(
    '%s/%s loads with speculative decoding on in %s mode',
    async (author, repo, mode, header, specType) => {
      const model = hfRecord(author, repo, header.source.file);
      await readHeader(model, header as HeaderFixture);
      modelStore.models = [model];
      modelStore.setSpeculativeEnabled(true);

      try {
        expect(
          resolveDraftCandidate(model, modelStore.models, {
            speculativeEnabled: true,
          }),
        ).toEqual({mode});

        await modelStore.initContext(model);

        expect(initLlama).toHaveBeenCalledTimes(1);
        const [params] = (initLlama as jest.Mock).mock.calls[0];
        expect(params.spec_type).toBe(specType);
        expect(params.model_draft).toBeUndefined();
      } finally {
        modelStore.setSpeculativeEnabled(false);
      }
    },
  );

  it('a Gemma 4 assistant draft still pairs with its target', async () => {
    const draft = hfRecord(
      'ggml-org',
      'gemma-4-E2B-it-GGUF',
      mtpGemma4E2B.source.file,
    );
    await readHeader(draft, mtpGemma4E2B);
    const target = hfRecord(
      'ggml-org',
      'gemma-4-E2B-it-GGUF',
      'gemma-4-E2B-it-Q4_0.gguf',
    );
    target.ggufMetadata = parseGGUFMetadata(
      capturedModelInfo('gemma-4-E2B-it-Q4_0'),
    );

    expect(draft.ggufMetadata?.has_nextn).toBe(true);
    expect(isMTPCapable(draft)).toBe(true);
    expect(isDraftOnlyModel(draft)).toBe(true);
    expect(
      resolveDraftCandidate(target, [target, draft], {
        speculativeEnabled: true,
        selectedDraftModelId: draft.id,
      }),
    ).toEqual({mode: 'paired', draftModel: draft});
  });
});

describe('records an older build read (real headers)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (RNFS.exists as jest.Mock).mockResolvedValue(true);
    (initLlama as jest.Mock).mockReset().mockResolvedValue({
      release: jest.fn().mockResolvedValue(undefined),
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    runInAction(() => {
      modelStore.wasAutoReleased = false;
      modelStore.lastAutoReleasedModelId = undefined;
      modelStore.context = undefined;
      modelStore.activeModelId = undefined;
    });
  });

  // GGUFMetadata as builds up to v1.16.1 persisted it: it ends at context_length.
  const asReadByV1161 = (record: Model): Model => {
    const ggufMetadata = {...record.ggufMetadata!};
    delete ggufMetadata.nextn_predict_layers;
    delete ggufMetadata.embedding_length_out;
    delete ggufMetadata.has_trunk;
    return {...record, ggufMetadata};
  };

  const asReadByV1240 = (record: Model): Model => {
    const ggufMetadata = {...record.ggufMetadata!};
    delete ggufMetadata.has_trunk;
    return {...record, ggufMetadata};
  };

  const readByOlderBuild = async (
    filename: string,
    header: HeaderFixture,
    olderBuild: (record: Model) => Model,
  ) => {
    const model = hfRecord('ggml-org', 'Qwen3.5-4B-GGUF', filename);
    await readHeader(model, header);
    const record = olderBuild(model);
    modelStore.models = [record];
    return modelStore.models[0];
  };

  const runLaunchBackfill = async () => {
    const read = modelStore.fetchAndPersistGGUFMetadata;
    const reads: Promise<void>[] = [];
    const selected: string[] = [];
    modelStore.fetchAndPersistGGUFMetadata = (model: Model) => {
      selected.push(model.id);
      const pending = read(model);
      reads.push(pending);
      return pending;
    };
    try {
      (modelStore as any).loadMissingGGUFMetadata();
      await Promise.all(reads);
    } finally {
      modelStore.fetchAndPersistGGUFMetadata = read;
    }
    return selected;
  };

  const expectNoLoad = async (record: Model) => {
    await expect(modelStore.initContext(record)).resolves.toBeNull();
    expect(initLlama).not.toHaveBeenCalled();
    expect(loadLlamaModelInfo).not.toHaveBeenCalled();
  };

  const expectLoads = async (record: Model) => {
    await modelStore.initContext(record);
    expect(initLlama).toHaveBeenCalledTimes(1);
  };

  it('persists nextn_predict_layers as 0, not absent, for a header without MTP layers', async () => {
    const model = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      qwen35_4B.source.file,
    );

    await readHeader(model, qwen35_4B);

    expect(model.ggufMetadata?.nextn_predict_layers).toBe(0);
  });

  it('refuses an mtp- draft that v1.16.1 read until one launch read settles it', async () => {
    serveFile(mtpQwen35_4B);
    const record = asReadByV1161(
      JSON.parse(JSON.stringify(persistedDraftRecord)) as Model,
    );
    expect(record.ggufMetadata).not.toHaveProperty('nextn_predict_layers');
    modelStore.models = [record];
    const stored = modelStore.models[0];
    jest.clearAllMocks();

    expect(isDraftVerdictPending(stored)).toBe(true);
    expect(isDraftOnlyModel(stored)).toBe(true);
    expect(modelStore.isModelAvailable(stored.id)).toBe(false);
    await expectNoLoad(stored);

    expect(await runLaunchBackfill()).toEqual([stored.id]);

    expect(stored.ggufMetadata?.nextn_predict_layers).toBe(1);
    expect(stored.ggufMetadata?.has_trunk).toBe(false);
    expect(isDraftVerdictPending(stored)).toBe(false);
    expect(isDraftOnlyModel(stored)).toBe(true);
  });

  it('holds an mtp- named chat model without MTP layers for one launch read, then loads it', async () => {
    const record = await readByOlderBuild(
      'mtp-Qwen3.5-4B-Q4_K_M.gguf',
      qwen35_4B,
      asReadByV1161,
    );
    jest.clearAllMocks();

    expect(isDraftVerdictPending(record)).toBe(true);
    expect(modelStore.availableModels).toEqual([]);
    await expectNoLoad(record);

    expect(await runLaunchBackfill()).toEqual([record.id]);

    expect(record.ggufMetadata?.nextn_predict_layers).toBe(0);
    expect(isDraftVerdictPending(record)).toBe(false);
    expect(isDraftOnlyModel(record)).toBe(false);
    expect(modelStore.availableModels.map(m => m.id)).toEqual([record.id]);
    expect(await runLaunchBackfill()).toEqual([]);
    await expectLoads(record);
  });

  it.each(['Qwen3.5-4B-Q4_K_M.gguf', 'Foo-Assistant-7B-Q4_0.gguf'])(
    'keeps a chat model without MTP layers that v1.16.1 read under %s loadable, with no read',
    async filename => {
      const record = await readByOlderBuild(filename, qwen35_4B, asReadByV1161);
      jest.clearAllMocks();

      expect(isDraftVerdictPending(record)).toBe(false);
      expect(isDraftOnlyModel(record)).toBe(false);
      expect(modelStore.availableModels.map(m => m.id)).toEqual([record.id]);
      expect(await runLaunchBackfill()).toEqual([]);
      await expectLoads(record);
    },
  );

  it('holds an assistant-named chat model with MTP layers that v1.24.0 read for one launch read, then loads it', async () => {
    const model = hfRecord(
      'unsloth',
      'Qwen3.5-0.8B-MTP-GGUF',
      'Qwen3.5-0.8B-assistant-Q4_0.gguf',
    );
    await readHeader(model, qwen35_08B);
    modelStore.models = [asReadByV1240(model)];
    const record = modelStore.models[0];
    expect(record.ggufMetadata?.nextn_predict_layers).toBe(1);
    jest.clearAllMocks();

    expect(isDraftVerdictPending(record)).toBe(true);
    expect(isDraftOnlyModel(record)).toBe(true);
    expect(modelStore.availableModels).toEqual([]);
    await expectNoLoad(record);

    runInAction(() => {
      modelStore.wasAutoReleased = true;
      modelStore.lastAutoReleasedModelId = record.id;
    });
    await modelStore.checkAndReloadAutoReleasedModel();
    expect(initLlama).not.toHaveBeenCalled();
    expect(modelStore.wasAutoReleased).toBe(false);
    expect(modelStore.lastAutoReleasedModelId).toBeUndefined();

    expect(await runLaunchBackfill()).toEqual([record.id]);

    expect(record.ggufMetadata?.has_trunk).toBe(true);
    expect(isDraftOnlyModel(record)).toBe(false);
    expect(modelStore.availableModels.map(m => m.id)).toEqual([record.id]);
    expect(await runLaunchBackfill()).toEqual([]);
    await expectLoads(record);
  });

  const asReadAtVersion6 = (record: Model): Model => {
    const ggufMetadata = {...record.ggufMetadata!, metadataVersion: 6};
    delete ggufMetadata.has_nextn;
    return {...record, ggufMetadata};
  };

  it.each([
    ['Marlin-4B-Q4_K_M', marlin4B, false],
    ['Qwen3.5-0.8B-Q4_0', qwen35_08B, true],
  ])(
    'reads the nextn tensors of %s, stored at metadata version 6, at launch',
    async (_source, header, capable) => {
      const record = await readByOlderBuild(
        header.source.file,
        header as HeaderFixture,
        asReadAtVersion6,
      );
      expect(record.ggufMetadata).toMatchObject({
        metadataVersion: 6,
        nextn_predict_layers: 1,
        has_trunk: true,
      });
      expect(isMTPCapable(record)).toBe(false);

      expect(await runLaunchBackfill()).toEqual([record.id]);

      expect(record.ggufMetadata?.metadataVersion).toBe(GGUF_METADATA_VERSION);
      expect(record.ggufMetadata?.has_nextn).toBe(capable);
      expect(isMTPCapable(record)).toBe(capable);
    },
  );

  it.each([
    ['Marlin-4B-Q4_K_M', marlin4B, undefined],
    ['Qwen3.5-0.8B-Q4_0', qwen35_08B, 'draft-mtp'],
  ])(
    'loads %s, stored at metadata version 6, before any launch read, reading its header once',
    async (_source, header, specType) => {
      const record = await readByOlderBuild(
        header.source.file,
        header as HeaderFixture,
        asReadAtVersion6,
      );
      jest.clearAllMocks();
      modelStore.setSpeculativeEnabled(true);

      try {
        await modelStore.initContext(record);

        expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
        expect(initLlama).toHaveBeenCalledTimes(1);
        const [params] = (initLlama as jest.Mock).mock.calls[0];
        expect(params.spec_type).toBe(specType);
      } finally {
        modelStore.setSpeculativeEnabled(false);
      }
    },
  );

  it('pairs a draft stored at metadata version 6 before any launch read', async () => {
    const target = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      qwen35_4B.source.file,
    );
    await readHeader(target, qwen35_4B);
    const draft = hfRecord(
      'ggml-org',
      'Qwen3.5-4B-GGUF',
      mtpQwen35_4B.source.file,
    );
    await readHeader(draft, mtpQwen35_4B);
    modelStore.models = [target, asReadAtVersion6(draft)];
    const storedDraft = modelStore.models[1];
    expect(isMTPCapable(storedDraft)).toBe(false);
    jest.clearAllMocks();
    modelStore.setSpeculativeEnabled(true);
    modelStore.setSelectedDraftModel(storedDraft.id);

    try {
      await modelStore.initContext(target);

      expect(loadLlamaModelInfo).toHaveBeenCalledTimes(1);
      expect(storedDraft.ggufMetadata?.has_nextn).toBe(true);
      expect(initLlama).toHaveBeenCalledTimes(1);
      const [params] = (initLlama as jest.Mock).mock.calls[0];
      expect(params.model_draft).toMatch(/mtp-Qwen3\.5-4B-Q4_0\.gguf$/);
    } finally {
      modelStore.setSpeculativeEnabled(false);
      modelStore.setSelectedDraftModel(undefined);
    }
  });
});
