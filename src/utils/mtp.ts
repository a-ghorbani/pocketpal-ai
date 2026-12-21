import {readGGUFHeaderForMTP} from './ggufHeader';
import {GGUFMetadata} from './types';

export const isMTPCapable = (model: {ggufMetadata?: GGUFMetadata}): boolean =>
  (model.ggufMetadata?.nextn_predict_layers ?? 0) > 0;

// Converters disagree on the separator (`gemma4-assistant`, `gemma4_assistant`)
// and some older ones tag the draft `*_mtp`, so match on the suffix word.
export const isDraftOnlyArch = (architecture?: string): boolean =>
  /[-_](assistant|mtp)$/.test((architecture ?? '').toLowerCase());

const basename = (filename?: string): string =>
  (filename ?? '').toLowerCase().split('/').pop() ?? '';

const hasDraftPrefix = (filename?: string): boolean =>
  basename(filename).startsWith('mtp-');

// Naming-convention signal for when the header cannot answer yet:
// ggml-org publishes drafts as `mtp-<target>`; converters use an `assistant`
// token. Token match only — "openassistant-…" is a chat model, not a draft.
export const isDraftOnlyFilename = (filename?: string): boolean =>
  hasDraftPrefix(filename) ||
  /(^|[-_.])assistant([-_.]|$)/.test(basename(filename));

type DraftCheckable = {ggufMetadata?: GGUFMetadata; filename?: string};

/**
 * A draft-only artifact speculates for a target but cannot be a chat model.
 * MTP-only drafts keep the target's architecture and `nextn_predict_layers`;
 * llama.cpp then treats the missing trunk (`blk.0.*`) as optional and the
 * load crashes at context init instead of failing.
 *
 * Undefined while the header cannot answer: not read yet, an MTP header whose
 * trunk is unread, or a `mtp-` file read by a build that did not store
 * `nextn_predict_layers`.
 */
const headerDraftVerdict = ({
  ggufMetadata: meta,
  filename,
}: DraftCheckable): boolean | undefined => {
  if (!meta?.architecture) {
    return undefined;
  }
  if (isDraftOnlyArch(meta.architecture)) {
    return true;
  }
  const nextn = meta.nextn_predict_layers;
  if (nextn === undefined) {
    return hasDraftPrefix(filename) ? undefined : false;
  }
  if (nextn <= 0) {
    return false;
  }
  if (meta.n_layers <= nextn) {
    return true;
  }
  return meta.has_trunk === undefined ? undefined : !meta.has_trunk;
};

export const isDraftVerdictPending = (model: DraftCheckable): boolean =>
  headerDraftVerdict(model) === undefined;

// A filename never overrides what the header proves.
export const isDraftOnlyModel = (model: DraftCheckable): boolean =>
  headerDraftVerdict(model) ?? isDraftOnlyFilename(model.filename);

export const isUnsafeToLoad = (model: DraftCheckable): boolean =>
  isDraftOnlyModel(model) ||
  (isMTPCapable(model) && isDraftVerdictPending(model));

// Width the native paired assert compares: n_embd_out(draft) == n_embd(target).
export const nEmbdOut = (meta?: GGUFMetadata): number | undefined =>
  meta?.embedding_length_out ?? meta?.n_embd;

/**
 * `unknown` means the probe could not run — no network, or a runtime the GGUF
 * reader cannot execute on. It is deliberately not folded into `not-capable`:
 * a probe that is broken everywhere must stay distinguishable from a genuine
 * negative, which reads identically at every call site.
 */
export type MTPRemoteCapability = 'capable' | 'not-capable' | 'unknown';

// A probe still costs a few range requests and a header walk, so a reopened
// details sheet must not pay it twice. `unknown` is not cached: it marks a
// probe that could not run, and a retry may succeed.
const probeCache = new Map<string, MTPRemoteCapability>();
const PROBE_CACHE_MAX = 64;

// Range-fetches the GGUF header. Some converters omit the KV but still write
// `nextn.*` tensors, hence the tensor-name fallback inside the reader.
export const probeRemoteMTPCapability = async (
  ggufUrl: string,
): Promise<MTPRemoteCapability> => {
  const cached = probeCache.get(ggufUrl);
  if (cached) {
    return cached;
  }
  try {
    const {nextnPredictLayers, hasNextnTensor} =
      await readGGUFHeaderForMTP(ggufUrl);
    const result: MTPRemoteCapability =
      nextnPredictLayers > 0 || hasNextnTensor ? 'capable' : 'not-capable';
    if (probeCache.size >= PROBE_CACHE_MAX) {
      probeCache.delete(probeCache.keys().next().value as string);
    }
    probeCache.set(ggufUrl, result);
    return result;
  } catch (error) {
    console.warn('[mtp] remote capability probe could not run:', error);
    return 'unknown';
  }
};
