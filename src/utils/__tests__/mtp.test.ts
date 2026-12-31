import {
  isMTPCapable,
  probeRemoteMTPCapability,
  nEmbdOut,
  isDraftOnlyArch,
  isDraftOnlyFilename,
  isDraftOnlyModel,
  isDraftVerdictPending,
} from '../mtp';
import {GGUFMetadata} from '../types';
import {
  FixtureType,
  GGUFFixture,
  mtpProbeFixture,
  rangeFetchFor,
} from './ggufFixture';
// Derived read-only from real GGUF files; sources are named in
// src/store/__tests__/ModelStore.draftOnlyHeader.test.ts.
import marlin4B from '../../../jest/fixtures/ggufHeaders/Marlin-4B-Q4_K_M.json';
import mtpGemma4E2B from '../../../jest/fixtures/ggufHeaders/mtp-gemma-4-E2B-it-Q8_0.json';
import qwen35_08B from '../../../jest/fixtures/ggufHeaders/Qwen3.5-0.8B-Q4_0.json';

const meta = (over: Partial<GGUFMetadata> = {}): GGUFMetadata => ({
  architecture: 'qwen3',
  n_layers: 28,
  n_embd: 1024,
  n_head: 16,
  n_head_kv: 8,
  n_vocab: 151936,
  n_embd_head_k: 64,
  n_embd_head_v: 64,
  ...over,
});

// The probe caches definitive results per URL, so every test uses its own.
let urlSeq = 0;
const nextUrl = () => `http://x/m${++urlSeq}.gguf`;
let URL = '';

describe('mtp utils', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    URL = nextUrl();
  });

  describe('isMTPCapable (header KV and nextn tensors)', () => {
    it('is true when nextn_predict_layers > 0 and a nextn tensor exists', () => {
      expect(
        isMTPCapable({
          ggufMetadata: meta({nextn_predict_layers: 1, has_nextn: true}),
        }),
      ).toBe(true);
    });

    it('is false when the header declares nextn layers but no nextn tensor exists', () => {
      expect(
        isMTPCapable({
          ggufMetadata: meta({nextn_predict_layers: 1, has_nextn: false}),
        }),
      ).toBe(false);
    });

    it('is false when the tensor names were not read', () => {
      expect(
        isMTPCapable({ggufMetadata: meta({nextn_predict_layers: 1})}),
      ).toBe(false);
    });

    it('is false when nextn_predict_layers is 0', () => {
      expect(
        isMTPCapable({ggufMetadata: meta({nextn_predict_layers: 0})}),
      ).toBe(false);
    });

    it('is false when the KV is absent (safe default / KV-only caveat)', () => {
      expect(isMTPCapable({ggufMetadata: meta()})).toBe(false);
    });

    it('is false when there is no ggufMetadata at all', () => {
      expect(isMTPCapable({})).toBe(false);
    });
  });

  describe('nEmbdOut (paired width helper)', () => {
    it('prefers embedding_length_out when present', () => {
      expect(nEmbdOut(meta({embedding_length_out: 2048}))).toBe(2048);
    });

    it('falls back to n_embd when embedding_length_out is unset', () => {
      expect(nEmbdOut(meta())).toBe(1024);
    });

    it('is undefined when no metadata is available', () => {
      expect(nEmbdOut(undefined)).toBeUndefined();
    });
  });

  describe('probeRemoteMTPCapability (header fetch)', () => {
    const mtpFixture = () =>
      new GGUFFixture()
        .kv('general.architecture', {type: FixtureType.STRING, value: 'qwen35'})
        .kv('qwen35.nextn_predict_layers', {
          type: FixtureType.UINT32,
          value: 2,
        })
        .tensor('blk.0.attn_q.weight')
        .tensor('blk.24.nextn.eh_proj.weight');

    const serveFixture = (fixture: GGUFFixture) => {
      const impl = rangeFetchFor(fixture.build());
      (globalThis.fetch as jest.Mock).mockImplementation(impl);
      return impl;
    };

    const nativeFetch = globalThis.fetch;
    beforeEach(() => {
      globalThis.fetch = jest.fn() as unknown as typeof fetch;
    });
    afterEach(() => {
      globalThis.fetch = nativeFetch;
    });

    it('is capable on a positive nextn_predict_layers KV with nextn tensors', async () => {
      serveFixture(mtpFixture());
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('capable');
    });

    it('is not-capable on a positive nextn_predict_layers KV without nextn tensors', async () => {
      serveFixture(
        new GGUFFixture()
          .kv('general.architecture', {
            type: FixtureType.STRING,
            value: 'qwen35',
          })
          .kv('qwen35.nextn_predict_layers', {
            type: FixtureType.UINT32,
            value: 1,
          })
          .tensor('blk.0.attn_q.weight'),
      );
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('not-capable');
    });

    it.each([
      ['Marlin-4B-Q4_K_M', 'not-capable', marlin4B],
      ['Qwen3.5-0.8B-Q4_0', 'capable', qwen35_08B],
      ['mtp-gemma-4-E2B-it-Q8_0', 'capable', mtpGemma4E2B],
    ])(
      'probes %s, from its real KV and tensor names, as %s',
      async (_source, capability, header) => {
        serveFixture(mtpProbeFixture(header));
        await expect(probeRemoteMTPCapability(URL)).resolves.toBe(capability);
      },
    );

    it('is not-capable on nextn tensors without the nextn_predict_layers KV', async () => {
      serveFixture(
        new GGUFFixture()
          .kv('general.architecture', {
            type: FixtureType.STRING,
            value: 'qwen35',
          })
          .tensor('blk.0.attn_q.weight')
          .tensor('blk.0.nextn.embed_tokens.weight'),
      );
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('not-capable');
    });

    it('is not-capable when neither the KV nor nextn tensors are present', async () => {
      serveFixture(
        new GGUFFixture()
          .kv('general.architecture', {
            type: FixtureType.STRING,
            value: 'qwen35',
          })
          .tensor('blk.0.attn_q.weight'),
      );
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('not-capable');
    });

    it('is unknown, not not-capable, when the fetch rejects', async () => {
      (globalThis.fetch as jest.Mock).mockRejectedValue(new Error('network'));
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('unknown');
    });

    it('is unknown on a payload that is not GGUF at all', async () => {
      (globalThis.fetch as jest.Mock).mockImplementation(
        rangeFetchFor(new TextEncoder().encode('<html>rate limited</html>')),
      );
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('unknown');
    });

    it('parses a given header once and serves repeat probes from cache', async () => {
      const impl = serveFixture(mtpFixture());
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('capable');
      const callsAfterFirst = impl.mock.calls.length;
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('capable');
      expect(impl.mock.calls.length).toBe(callsAfterFirst);
    });

    it('does not cache unknown, so a failed probe can retry', async () => {
      (globalThis.fetch as jest.Mock).mockRejectedValueOnce(
        new Error('network'),
      );
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('unknown');
      serveFixture(mtpFixture());
      await expect(probeRemoteMTPCapability(URL)).resolves.toBe('capable');
    });
  });
});

describe('draft-only detection', () => {
  const dmeta = (architecture: string, nextn?: number) =>
    ({architecture, nextn_predict_layers: nextn}) as any;

  it('treats an assistant-arch file as draft-only', () => {
    expect(isDraftOnlyArch('gemma4-assistant')).toBe(true);
    expect(isDraftOnlyModel({ggufMetadata: dmeta('gemma4-assistant', 4)})).toBe(
      true,
    );
  });

  it('does NOT treat an embedded-MTP model as draft-only', () => {
    // Qwen3.5-0.8B-MTP: nextn > 0 but a normal arch, and it loads and
    // generates on device — gating it would break a shipped mode.
    const ggufMetadata = meta({
      architecture: 'qwen35',
      n_layers: 25,
      nextn_predict_layers: 1,
      has_trunk: true,
      has_nextn: true,
    });
    expect(isDraftOnlyArch('qwen35')).toBe(false);
    expect(isDraftOnlyModel({ggufMetadata})).toBe(false);
    expect(isMTPCapable({ggufMetadata})).toBe(true);
  });

  it('leaves a plain target alone', () => {
    expect(isDraftOnlyArch('gemma4')).toBe(false);
    expect(isDraftOnlyModel({ggufMetadata: dmeta('gemma4')})).toBe(false);
  });

  it('falls back to the filename before the header is available', () => {
    expect(isDraftOnlyFilename('mtp-gemma-4-E2B-it-Q8_0.gguf')).toBe(true);
    expect(isDraftOnlyFilename('gemma-4-E2B-it-Q4_0.gguf')).toBe(false);
    expect(isDraftOnlyFilename('Qwen3.5-0.8B-Q4_0.gguf')).toBe(false);
    expect(isDraftOnlyModel({filename: 'mtp-gemma-4-E2B-it-Q8_0.gguf'})).toBe(
      true,
    );
  });

  it('accepts the separator and suffix spellings converters actually ship', () => {
    // Seen in the wild: ggml-org uses `-assistant`, AtomicChat `_assistant`,
    // Radamanthys11 the older `_mtp`.
    expect(isDraftOnlyArch('gemma4-assistant')).toBe(true);
    expect(isDraftOnlyArch('gemma4_assistant')).toBe(true);
    expect(isDraftOnlyArch('gemma4_mtp')).toBe(true);
    // A target whose name merely contains the word must not match.
    expect(isDraftOnlyArch('assistant-gemma4')).toBe(false);
  });

  it('requires a delimited assistant token in the filename', () => {
    // "assistant" as a substring of a longer word is a chat model, not a
    // draft (openassistant-*, and every mmproj/target that mentions it).
    expect(
      isDraftOnlyFilename('openassistant-llama2-13b-orca-8k-3319.Q4_K_M.gguf'),
    ).toBe(false);
    expect(isDraftOnlyFilename('gemma4-assistant-Q8_0.gguf')).toBe(true);
    expect(isDraftOnlyFilename('gemma4_assistant.Q8_0.gguf')).toBe(true);
  });

  it('lets a valid chat architecture override a draft-looking filename', () => {
    // The header is authoritative: once metadata exists, a name that merely
    // contains a draft token must not disable Load or strip vision.
    expect(
      isDraftOnlyModel({
        ggufMetadata: dmeta('llama'),
        filename: 'openassistant-llama2-13b-orca-8k-3319.Q4_K_M.gguf',
      }),
    ).toBe(false);
    expect(
      isDraftOnlyModel({
        ggufMetadata: dmeta('gemma4', 0),
        filename: 'mtp-gemma-4-E2B-it-Q8_0.gguf',
      }),
    ).toBe(false);
  });

  it('classifies by header when present, by filename only when absent', () => {
    expect(
      isDraftOnlyModel({
        ggufMetadata: dmeta('gemma4-assistant', 4),
        filename: 'oddly-named.gguf',
      }),
    ).toBe(true);
    expect(
      isDraftOnlyModel({
        ggufMetadata: dmeta('qwen35', 1),
        filename: 'Qwen3.5-0.8B-Q4_0.gguf',
      }),
    ).toBe(false);
    // No metadata yet (pre-download): naming convention decides.
    expect(isDraftOnlyModel({filename: 'gemma4-assistant-Q8_0.gguf'})).toBe(
      true,
    );
  });
});

describe('draft-only detection for MTP headers', () => {
  const mtpMeta = (over: Partial<GGUFMetadata> = {}) =>
    meta({
      architecture: 'qwen35',
      n_layers: 33,
      nextn_predict_layers: 1,
      ...over,
    });

  it.each(['mtp-Qwen3.5-4B-Q4_0.gguf', 'Qwen3.5-4B-draft-Q4_0.gguf'])(
    'treats an MTP header without trunk tensors as draft-only (%s)',
    filename => {
      const model = {ggufMetadata: mtpMeta({has_trunk: false}), filename};
      expect(isDraftOnlyModel(model)).toBe(true);
      expect(isDraftVerdictPending(model)).toBe(false);
    },
  );

  it('keeps an MTP header with trunk tensors loadable under an mtp- name', () => {
    const model = {
      ggufMetadata: mtpMeta({has_trunk: true}),
      filename: 'mtp-Qwen3.5-0.8B-Q4_0.gguf',
    };
    expect(isDraftOnlyModel(model)).toBe(false);
    expect(isDraftVerdictPending(model)).toBe(false);
  });

  it.each([
    ['mtp-Qwen3.5-4B-Q4_0.gguf', true],
    ['Qwen3.5-0.8B-Q4_0.gguf', false],
  ])(
    'lets the filename decide while the trunk is unread (%s)',
    (filename, expected) => {
      const model = {ggufMetadata: mtpMeta(), filename};
      expect(isDraftOnlyModel(model)).toBe(expected);
      expect(isDraftVerdictPending(model)).toBe(true);
    },
  );

  it.each([1, 2])(
    'treats a file made only of its %i NextN layer(s) as draft-only without a read',
    nextn => {
      const model = {
        ggufMetadata: mtpMeta({
          n_layers: nextn,
          nextn_predict_layers: nextn,
          has_trunk: true,
        }),
        filename: 'Qwen3.5-4B-Q4_0.gguf',
      };
      expect(isDraftOnlyModel(model)).toBe(true);
      expect(isDraftVerdictPending(model)).toBe(false);
    },
  );

  it('is pending without a header, and decided for headers that need no read', () => {
    expect(isDraftVerdictPending({filename: 'model.gguf'})).toBe(true);
    expect(isDraftVerdictPending({ggufMetadata: meta()})).toBe(false);
    expect(
      isDraftVerdictPending({
        ggufMetadata: meta({
          architecture: 'gemma4-assistant',
          nextn_predict_layers: 4,
        }),
      }),
    ).toBe(false);
  });

  it.each([
    ['mtp-Qwen3.5-4B-Q4_0.gguf', true, true],
    ['sub/mtp-Qwen3.5-4B-Q4_0.gguf', true, true],
    ['mtp-dir/Qwen3.5-4B-Q4_0.gguf', false, false],
    ['Qwen3.5-4B-Q4_0.gguf', false, false],
    ['Foo-Assistant-7B-Q4_0.gguf', false, false],
  ])(
    'judges a header stored without nextn_predict_layers by the mtp- prefix of %s',
    (filename, draftOnly, pending) => {
      const model = {ggufMetadata: meta({architecture: 'qwen35'}), filename};
      expect(isDraftOnlyModel(model)).toBe(draftOnly);
      expect(isDraftVerdictPending(model)).toBe(pending);
    },
  );

  it('reads the filename rule on the basename of a path', () => {
    expect(isDraftOnlyFilename('sub/mtp-gemma-4-E2B-it-Q8_0.gguf')).toBe(true);
    expect(isDraftOnlyFilename('sub/gemma4-assistant-Q8_0.gguf')).toBe(true);
    expect(isDraftOnlyFilename('mtp-dir/gemma-4-E2B-it-Q4_0.gguf')).toBe(false);
  });
});
