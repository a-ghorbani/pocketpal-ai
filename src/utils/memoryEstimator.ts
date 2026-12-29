import {Platform} from 'react-native';
import {
  Model,
  GGUFMetadata,
  ContextInitParams,
  CacheType,
  ModelType,
} from './types';
import {FlashAttnType, defaultFlashAttnType} from './flashAttnCompatibility';
import type {GGUFEmbeddingTensors, GGUFTensorSpan} from './ggufHeader';
import {LOAD_LAZY_MODE, lazyTensorNames} from './lazyTensors';
import type {Tier} from '../services/deviceRules/types';

export const GGUF_METADATA_VERSION = 4;

// llama.cpp refuses a GGUF with more layers than this at load.
const MAX_LAYERS = 512;
const MAX_PER_LAYER_VALUE = 2 ** 20;
const MAX_EMBEDDING = 2 ** 20;
const MAX_VOCAB = 2 ** 24;
const KV_CELL_PADDING = 256;
const F32_BYTES = 4;

// Process memory above llama.cpp's buffers at load: measured 170-451 B per
// vocabulary token across 12 GGUFs, the same at every context size.
const NON_BUFFER_BYTES_PER_VOCAB_TOKEN = 384;
export const PRE_PROBE_FIT_MARGIN = 1.05;
const PROJECTOR_AND_DRAFT_OVERHEAD = 1.1;
const Q8_0_BYTES_PER_WEIGHT = 34 / 32;
const MAX_SAFE_BYTES = 2 ** 53;
const RUNTIME_OVERHEAD_WITHOUT_METADATA = 1.2;

// Layer layouts llama.cpp hard-codes per architecture when the GGUF omits them.
const DEFAULT_SWA_PERIOD: Record<string, number> = {
  gemma2: 2,
  gemma3: 6,
  gemma3n: 5,
};
// ggml_type ids a GGUF may carry (`ggml.h`).
const KNOWN_GGML_TYPES = new Set([
  0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  23, 24, 25, 26, 27, 28, 29, 30, 34, 35, 39, 40, 41, 42, 43,
]);

// Types the ARM CPU backend repacks (`repack.cpp`, NEON with dotprod or
// i8mm), with their block layout and the row multiple the repack needs.
const ARM_REPACKED_TYPES: Record<
  number,
  {blockWeights: number; blockBytes: number; rowMultiple: number}
> = {
  2: {blockWeights: 32, blockBytes: 18, rowMultiple: 4}, // Q4_0
  8: {blockWeights: 32, blockBytes: 34, rowMultiple: 4}, // Q8_0
  12: {blockWeights: 256, blockBytes: 144, rowMultiple: 8}, // Q4_K
  13: {blockWeights: 256, blockBytes: 176, rowMultiple: 8}, // Q5_K
  14: {blockWeights: 256, blockBytes: 210, rowMultiple: 8}, // Q6_K
  20: {blockWeights: 32, blockBytes: 18, rowMultiple: 4}, // IQ4_NL
  39: {blockWeights: 32, blockBytes: 17, rowMultiple: 4}, // MXFP4
  41: {blockWeights: 128, blockBytes: 18, rowMultiple: 4}, // Q1_0
};

const DEFAULT_FULL_ATTENTION_INTERVAL: Record<string, number> = {
  qwen35: 4,
  qwen35moe: 4,
  qwen3next: 4,
};

// Architectures llama.cpp runs `num_loops` times over their blocks, each pass
// with its own KV cache.
const LOOPED_ARCHITECTURES = new Set(['nanbeige']);

type GGUFInfo = Record<string, unknown>;

function toNumber(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

const positive = (value: number | undefined) =>
  value !== undefined && value > 0 ? value : undefined;

const nonNegative = (value: number | undefined) =>
  value !== undefined && value >= 0 ? value : undefined;

const positiveInteger = (value: number | undefined) =>
  value !== undefined && Number.isInteger(value) && value > 0
    ? value
    : undefined;

const nonNegativeInteger = (value: number | undefined) =>
  value !== undefined && Number.isInteger(value) && value >= 0
    ? value
    : undefined;

const isLayerValue = (value: number | undefined): value is number =>
  value !== undefined && value >= 0 && value <= MAX_PER_LAYER_VALUE;

const isArrayText = (value: unknown) =>
  typeof value === 'string' && value.trim().startsWith('[');

/**
 * A per-layer GGUF value: `"[a, b, ...]"` with exactly one entry per layer, or
 * a scalar that applies to every layer. Anything else is undefined.
 */
function toPerLayer(value: unknown, layers: number): number[] | undefined {
  if (isArrayText(value)) {
    const text = (value as string).trim();
    if (!text.endsWith(']')) {
      return undefined;
    }
    const entries = text
      .slice(1, -1)
      .split(',')
      .map(entry => entry.trim())
      .map(entry =>
        entry === 'true' ? 1 : entry === 'false' ? 0 : toNumber(entry),
      );
    return entries.length === layers && entries.every(isLayerValue)
      ? entries
      : undefined;
  }
  const scalar = toNumber(value);
  return isLayerValue(scalar) ? new Array(layers).fill(scalar) : undefined;
}

const isValidPerLayer = (values: unknown, layers: number) =>
  Array.isArray(values) &&
  values.length === layers &&
  values.every(v => typeof v === 'number' && isLayerValue(v));

/**
 * GGUF metadata as llama.rn's `loadLlamaModelInfo` returns it (every value a
 * string, arrays as text, tokenizer arrays as `<key>.length`).
 */
export function parseGGUFMetadata(info: GGUFInfo): GGUFMetadata | undefined {
  const declaredArchitecture = info['general.architecture'];
  const architecture =
    typeof declaredArchitecture === 'string' && declaredArchitecture
      ? declaredArchitecture
      : 'llama';
  const raw = (field: string) => info[`${architecture}.${field}`];
  const num = (field: string) => toNumber(raw(field));

  const n_layers = num('block_count');
  const n_embd = positive(num('embedding_length'));
  if (
    n_layers === undefined ||
    !Number.isInteger(n_layers) ||
    n_layers <= 0 ||
    n_layers > MAX_LAYERS ||
    n_embd === undefined
  ) {
    return undefined;
  }

  const heads = toPerLayer(raw('attention.head_count'), n_layers);
  const n_head = heads ? Math.max(...heads) : 0;
  if (!heads || n_head <= 0) {
    return undefined;
  }

  const headCountKv = raw('attention.head_count_kv');
  const kvHeads =
    headCountKv === undefined || headCountKv === null
      ? [n_head]
      : toPerLayer(headCountKv, n_layers);
  const n_head_kv = kvHeads ? Math.max(...kvHeads) : 0;
  const n_head_kv_layers =
    kvHeads && isArrayText(headCountKv) ? kvHeads : undefined;

  const feedForward = toPerLayer(raw('feed_forward_length'), n_layers);
  const headDim = Math.floor(n_embd / (heads[0] || n_head));

  const swaPattern = raw('attention.sliding_window_pattern');
  const sharedKvLayers = positiveInteger(num('attention.shared_kv_layers'));
  const numLoops = LOOPED_ARCHITECTURES.has(architecture)
    ? positiveInteger(num('num_loops'))
    : undefined;
  if (numLoops !== undefined && n_layers * numLoops > MAX_LAYERS) {
    return undefined;
  }

  return {
    metadataVersion: GGUF_METADATA_VERSION,
    architecture,
    n_layers,
    n_embd,
    n_head,
    n_head_kv,
    n_head_kv_layers,
    n_vocab:
      positive(num('vocab_size')) ??
      positive(toNumber(info['tokenizer.ggml.tokens.length'])) ??
      0,
    n_embd_head_k: positive(num('attention.key_length')) ?? headDim,
    n_embd_head_v: positive(num('attention.value_length')) ?? headDim,
    n_embd_head_k_swa: positive(num('attention.key_length_swa')),
    n_embd_head_v_swa: positive(num('attention.value_length_swa')),
    sliding_window: nonNegative(num('attention.sliding_window')),
    sliding_window_pattern: isArrayText(swaPattern)
      ? toPerLayer(swaPattern, n_layers)
      : nonNegativeInteger(toNumber(swaPattern)),
    recurrent_layers: toPerLayer(raw('attention.recurrent_layers'), n_layers),
    full_attention_interval: positiveInteger(num('full_attention_interval')),
    shared_kv_layers:
      sharedKvLayers !== undefined && sharedKvLayers < n_layers
        ? sharedKvLayers
        : undefined,
    shortconv_l_cache: positiveInteger(num('shortconv.l_cache')),
    ssm_conv_kernel: positiveInteger(num('ssm.conv_kernel')),
    ssm_state_size: positiveInteger(num('ssm.state_size')),
    ssm_group_count: positiveInteger(num('ssm.group_count')),
    ssm_inner_size: positiveInteger(num('ssm.inner_size')),
    n_ff: feedForward ? positive(Math.max(...feedForward)) : undefined,
    context_length: nonNegative(num('context_length')),
    nextn_predict_layers: nonNegative(num('nextn_predict_layers')) ?? 0,
    embedding_length_out: nonNegative(num('embedding_length_out')),
    num_loops: numLoops,
  };
}

/**
 * Whether a downloaded model's stored metadata is missing or predates the
 * current parse, so its header should be read again.
 */
export function needsGGUFMetadata(model: Model): boolean {
  return (
    model.isDownloaded &&
    model.modelType !== ModelType.PROJECTION &&
    (!model.ggufMetadata ||
      (model.ggufMetadata.metadataVersion ?? 1) < GGUF_METADATA_VERSION)
  );
}

/**
 * Bytes of the second `token_embd` copy llama.cpp keeps on an Android CPU
 * load: a GGUF without `output.weight` reuses the embedding as the output
 * matrix, and the CPU backend repacks that use into its own buffer. 0 when
 * nothing is repacked; undefined when the descriptor cannot be trusted.
 */
export function tiedEmbeddingBytes(
  tensors: GGUFEmbeddingTensors,
  modelSize: number,
): number | undefined {
  const embedding = tensors.tokenEmbd;
  if (
    !embedding ||
    !KNOWN_GGML_TYPES.has(embedding.type) ||
    embedding.dims.length < 1 ||
    embedding.dims.length > 4 ||
    !embedding.dims.every(
      dim => Number.isInteger(dim) && dim > 0 && dim <= MAX_SAFE_BYTES,
    ) ||
    embedding.dims.reduce((product, dim) => product * dim, 1) > MAX_SAFE_BYTES
  ) {
    return undefined;
  }
  const layout = ARM_REPACKED_TYPES[embedding.type];
  if (tensors.hasOutput || !layout) {
    return 0;
  }
  const [rowWeights, ...rest] = embedding.dims;
  if (rowWeights % layout.blockWeights !== 0) {
    return undefined;
  }
  const rows = rest.reduce((product, dim) => product * dim, 1);
  const bytes = (rowWeights / layout.blockWeights) * layout.blockBytes * rows;
  if (bytes > MAX_SAFE_BYTES || bytes > modelSize) {
    return undefined;
  }
  return (rest[0] ?? 1) % layout.rowMultiple === 0 ? bytes : 0;
}

/**
 * Bytes of the tensors the architecture reads lazily, which a load maps from
 * the file instead of holding resident. Undefined for an architecture that
 * marks none, or when a span cannot be trusted.
 */
export function lazyTensorBytes(
  architecture: string,
  spans: Record<string, GGUFTensorSpan[]>,
  modelSize: number,
  dataOffset: number,
): number | undefined {
  const names = lazyTensorNames(architecture);
  if (!names) {
    return undefined;
  }
  const dataBytes = modelSize - dataOffset;
  let total = 0;
  for (const name of names) {
    const entries = spans[name] ?? [];
    if (entries.length > 1) {
      return undefined;
    }
    if (entries.length === 1) {
      const {offset, nextOffset} = entries[0];
      const bytes = (nextOffset ?? dataBytes) - offset;
      if (!(bytes > 0) || bytes > dataBytes) {
        return undefined;
      }
      total += bytes;
    }
  }
  return total <= dataBytes ? total : undefined;
}

function residentWeightBytes(model: Model, metadata: GGUFMetadata): number {
  const lazy = metadata.lazy_bytes;
  const subtracts =
    LOAD_LAZY_MODE === 'on' &&
    lazyTensorNames(metadata.architecture) !== undefined &&
    typeof lazy === 'number' &&
    Number.isFinite(lazy) &&
    lazy >= 0 &&
    lazy <= model.size;
  return subtracts ? model.size - lazy : model.size;
}

/** The weights row a load holds resident; the file size without metadata. */
export function resolvedWeightBytes(model: Model): number {
  return model.ggufMetadata
    ? residentWeightBytes(model, model.ggufMetadata)
    : model.size;
}

// Guards against corrupted metadata persisted by older app versions.
function isValidGGUFMetadata(metadata: GGUFMetadata): boolean {
  const requiredFields = [
    metadata.n_layers,
    metadata.n_embd,
    metadata.n_head,
    metadata.n_head_kv,
    metadata.n_vocab,
    metadata.n_embd_head_k,
    metadata.n_embd_head_v,
  ];

  return (
    requiredFields.every(
      value => typeof value === 'number' && Number.isFinite(value) && value > 0,
    ) &&
    Number.isInteger(metadata.n_layers) &&
    metadata.n_layers <= MAX_LAYERS &&
    metadata.n_embd <= MAX_EMBEDDING &&
    metadata.n_vocab <= MAX_VOCAB &&
    [
      metadata.n_head,
      metadata.n_head_kv,
      metadata.n_embd_head_k,
      metadata.n_embd_head_v,
    ].every(value => value <= MAX_PER_LAYER_VALUE) &&
    (metadata.n_head_kv_layers === undefined ||
      isValidPerLayer(metadata.n_head_kv_layers, metadata.n_layers)) &&
    (metadata.num_loops === undefined ||
      (positiveInteger(metadata.num_loops) !== undefined &&
        metadata.n_layers * metadata.num_loops <= MAX_LAYERS))
  );
}

// Sizes mirror llama.cpp's cache types.
export function getKVCacheTypeBytes(cacheType: string): number {
  const typeMap: Record<string, number> = {
    f32: 4.0,
    f16: 2.0,
    bf16: 2.0,
    q8_0: 1.0625, // 34/32
    q4_0: 0.5625, // 18/32
    q4_1: 0.625, // 20/32
    q5_0: 0.6875, // 22/32
    q5_1: 0.75, // 24/32
  };
  return typeMap[cacheType.toLowerCase()] || 2.0; // Default to f16
}

type LayerKind = 'global' | 'swa' | 'recurrent' | 'none';

interface LayerPlan {
  kinds: LayerKind[];
  headsKv: number[];
}

const perLayerOrUndefined = (values: unknown, layers: number) =>
  isValidPerLayer(values, layers) ? (values as number[]) : undefined;

function recurrentLayerTest(
  metadata: GGUFMetadata,
  headsKv: number[],
): (il: number) => boolean {
  const recurrent = perLayerOrUndefined(
    metadata.recurrent_layers,
    metadata.n_layers,
  );
  if (recurrent) {
    return il => recurrent[il] > 0;
  }
  const interval =
    positiveInteger(metadata.full_attention_interval) ??
    DEFAULT_FULL_ATTENTION_INTERVAL[metadata.architecture];
  if (interval) {
    return il => (il + 1) % interval !== 0;
  }
  return il => headsKv[il] === 0;
}

function swaLayerTest(metadata: GGUFMetadata): (il: number) => boolean {
  if (!(Number(metadata.sliding_window) > 0)) {
    return () => false;
  }
  const pattern = perLayerOrUndefined(
    metadata.sliding_window_pattern,
    metadata.n_layers,
  );
  if (pattern) {
    return il => pattern[il] > 0;
  }
  const period =
    nonNegativeInteger(
      typeof metadata.sliding_window_pattern === 'number'
        ? metadata.sliding_window_pattern
        : undefined,
    ) ?? DEFAULT_SWA_PERIOD[metadata.architecture];
  if (period === undefined) {
    return () => false;
  }
  return il => period === 0 || il % period < period - 1;
}

function planLayers(metadata: GGUFMetadata): LayerPlan {
  const nextn = Number(metadata.nextn_predict_layers) || 0;
  const layers =
    nextn > 0 && nextn < metadata.n_layers
      ? metadata.n_layers - nextn
      : metadata.n_layers;
  const headsKv = Array.from(
    {length: layers},
    (_, il) => metadata.n_head_kv_layers?.[il] ?? metadata.n_head_kv,
  );
  const isRecurrent = recurrentLayerTest(metadata, headsKv);
  const isSwa = swaLayerTest(metadata);
  const shared = positiveInteger(metadata.shared_kv_layers);
  const firstSharedLayer =
    shared !== undefined && shared < metadata.n_layers
      ? metadata.n_layers - shared
      : metadata.n_layers;
  const kinds = headsKv.map<LayerKind>((heads, il) => {
    if (isRecurrent(il)) {
      return 'recurrent';
    }
    if (heads === 0 || il >= firstSharedLayer) {
      return 'none';
    }
    return isSwa(il) ? 'swa' : 'global';
  });
  const loops = positiveInteger(metadata.num_loops) ?? 1;
  return {
    kinds: Array.from({length: loops}, () => kinds).flat(),
    headsKv: Array.from({length: loops}, () => headsKv).flat(),
  };
}

const padCells = (cells: number) =>
  Math.ceil(cells / KV_CELL_PADDING) * KV_CELL_PADDING;

const effectiveUbatch = (settings: ContextInitParams) =>
  Math.min(settings.n_ubatch, settings.n_batch, settings.n_ctx);

function kvCells(
  metadata: GGUFMetadata,
  settings: ContextInitParams,
): Record<'global' | 'swa', number> {
  const global = padCells(settings.n_ctx);
  const window = Number(metadata.sliding_window) || 0;
  return {
    global,
    swa: Math.min(global, padCells(window + effectiveUbatch(settings))),
  };
}

function kvBytes(
  metadata: GGUFMetadata,
  settings: ContextInitParams,
  typeK: string,
  typeV: string,
): number {
  const {kinds, headsKv} = planLayers(metadata);
  const cells = kvCells(metadata, settings);
  const bytesK = getKVCacheTypeBytes(typeK);
  const bytesV = getKVCacheTypeBytes(typeV);
  const bytesPerHead = {
    global: metadata.n_embd_head_k * bytesK + metadata.n_embd_head_v * bytesV,
    swa:
      (Number(metadata.n_embd_head_k_swa) || metadata.n_embd_head_k) * bytesK +
      (Number(metadata.n_embd_head_v_swa) || metadata.n_embd_head_v) * bytesV,
  };
  return kinds.reduce(
    (sum, kind, il) =>
      kind === 'global' || kind === 'swa'
        ? sum + cells[kind] * headsKv[il] * bytesPerHead[kind]
        : sum,
    0,
  );
}

function recurrentStateBytes(metadata: GGUFMetadata): number {
  const recurrentLayers = planLayers(metadata).kinds.filter(
    kind => kind === 'recurrent',
  ).length;
  const lCache = positiveInteger(metadata.shortconv_l_cache);
  const shortConv = lCache ? metadata.n_embd * (lCache - 1) : 0;
  const dConv = positiveInteger(metadata.ssm_conv_kernel);
  const dState = positiveInteger(metadata.ssm_state_size);
  const dInner = positiveInteger(metadata.ssm_inner_size);
  const nGroup = positiveInteger(metadata.ssm_group_count) ?? 1;
  const ssm =
    dConv && dState && dInner
      ? (dConv - 1) * (dInner + 2 * nGroup * dState) + dState * dInner
      : 0;
  return recurrentLayers * (shortConv + ssm) * F32_BYTES;
}

function computeBytes(
  metadata: GGUFMetadata,
  settings: ContextInitParams,
  countsAttentionMatrix: boolean,
): number {
  const ubatch = effectiveUbatch(settings);
  const {kinds} = planLayers(metadata);
  const cells = kvCells(metadata, settings);
  const hasGlobal = kinds.includes('global');
  const hasSwa = kinds.includes('swa');
  const largestCells = hasGlobal ? cells.global : hasSwa ? cells.swa : 0;
  const attentionMatrix = countsAttentionMatrix
    ? largestCells * metadata.n_head * ubatch * F32_BYTES
    : 0;
  const maskCells =
    hasGlobal || hasSwa ? cells.global + (hasSwa ? cells.swa : 0) : 0;
  const mask = maskCells * ubatch * (countsAttentionMatrix ? 4 : 2);
  const feedForward = Number(metadata.n_ff) || 4 * metadata.n_embd;
  const graph = (2 * feedForward + 2 * metadata.n_embd) * ubatch * F32_BYTES;
  // The CPU backend only pages in what the graph writes, and chat writes one
  // logits row per ubatch. Metal keeps its whole reserved buffer resident.
  if (Platform.OS === 'ios') {
    const logits = metadata.n_vocab * ubatch * F32_BYTES;
    return Math.max(logits, attentionMatrix) + mask + graph;
  }
  return attentionMatrix + mask + graph + metadata.n_vocab * F32_BYTES;
}

function tiedCopyBytes(
  model: Model,
  metadata: GGUFMetadata,
  settings: ContextInitParams,
): number {
  if (Platform.OS === 'ios' || settings.no_extra_bufts) {
    return 0;
  }
  const scanned = metadata.tied_embd_bytes;
  if (
    typeof scanned === 'number' &&
    Number.isFinite(scanned) &&
    scanned >= 0 &&
    scanned <= model.size
  ) {
    return scanned;
  }
  return Math.min(
    metadata.n_vocab * metadata.n_embd * Q8_0_BYTES_PER_WEIGHT,
    model.size,
  );
}

function resolveFlashAttn(
  settings: ContextInitParams,
  hasPairedDraft: boolean,
): FlashAttnType {
  return (
    settings.flash_attn_type ??
    defaultFlashAttnType(hasPairedDraft ? 'paired' : 'off')
  );
}

// Without flash attention llama.cpp materialises the full attention matrix in
// the compute buffer. `auto` is counted where it may resolve off.
const countsAttentionMatrix = (flashAttn: FlashAttnType) =>
  flashAttn === 'off' || (flashAttn === 'auto' && Platform.OS !== 'ios');

export function stateCacheBudgetMb(tier: Tier | null): number {
  return tier === null || tier === 'low' ? 64 : 160;
}

export type MemoryEstimateSettings = ContextInitParams & {
  state_cache_budget_mb: number;
};

function ggufNeed(
  model: Model,
  metadata: GGUFMetadata,
  settings: MemoryEstimateSettings,
  projectionModel: Model | undefined,
  draftModel: Model | undefined,
): number {
  const flashAttn = resolveFlashAttn(settings, draftModel !== undefined);
  const buffers =
    residentWeightBytes(model, metadata) +
    tiedCopyBytes(model, metadata, settings) +
    kvBytes(
      metadata,
      settings,
      settings.cache_type_k || CacheType.F16,
      settings.cache_type_v || CacheType.F16,
    ) +
    recurrentStateBytes(metadata) +
    computeBytes(metadata, settings, countsAttentionMatrix(flashAttn));
  const headroom = metadata.n_vocab * NON_BUFFER_BYTES_PER_VOCAB_TOKEN;

  // A paired draft runs with its own KV cache, sized by the target's n_ctx —
  // there is no separate draft n_ctx.
  const draftKv =
    draftModel?.ggufMetadata && isValidGGUFMetadata(draftModel.ggufMetadata)
      ? kvBytes(
          draftModel.ggufMetadata,
          settings,
          settings.spec_draft_cache_type_k || CacheType.F16,
          flashAttn === 'off'
            ? CacheType.F16
            : settings.spec_draft_cache_type_v || CacheType.F16,
        )
      : 0;

  const checkpointBytes =
    Number(metadata.sliding_window) > 0
      ? settings.state_cache_budget_mb * 1024 * 1024
      : 0;

  return (
    buffers +
    headroom +
    (projectionModel?.size || 0) * PROJECTOR_AND_DRAFT_OVERHEAD +
    ((draftModel?.size || 0) + draftKv) * PROJECTOR_AND_DRAFT_OVERHEAD +
    checkpointBytes
  );
}

export function getModelMemoryRequirement(
  model: Model,
  projectionModel?: Model,
  contextSettings?: MemoryEstimateSettings,
  draftModel?: Model,
): number {
  if (
    model.ggufMetadata &&
    contextSettings &&
    isValidGGUFMetadata(model.ggufMetadata)
  ) {
    const need = ggufNeed(
      model,
      model.ggufMetadata,
      contextSettings,
      projectionModel,
      draftModel,
    );
    if (
      Number.isFinite(need) &&
      need >= residentWeightBytes(model, model.ggufMetadata)
    ) {
      return need * PRE_PROBE_FIT_MARGIN;
    }
  }

  const totalSize =
    model.size + (projectionModel?.size || 0) + (draftModel?.size || 0);
  return totalSize * RUNTIME_OVERHEAD_WITHOUT_METADATA;
}
