import {CONTEXT_LADDER} from './bannerVariantResolver';
import type {GGUFTensorDescriptor} from './ggufHeader';
import type {Model} from './types';

// llama.cpp pads n_ctx up to a multiple of this, so a cap must be one too.
const N_CTX_PAD = 256;

/** The rows of a learned position table `[n_embd, n_ctx_train]`. */
export const positionTableRows = ({
  dims,
}: GGUFTensorDescriptor): number | undefined =>
  dims.length === 2 && dims.every(dim => Number.isSafeInteger(dim) && dim > 0)
    ? dims[1]
    : undefined;

/** The largest n_ctx whose padded size still fits a position table. */
export const positionTableCap = (
  rows: number | undefined,
): number | undefined => {
  if (rows === undefined) {
    return undefined;
  }
  return rows >= N_CTX_PAD ? rows - (rows % N_CTX_PAD) : rows;
};

/** The shortest position table among the models, if any has one. */
export const shortestPositionTable = (
  models: readonly (Model | undefined)[],
): number | undefined => {
  const rows = models
    .map(model => model?.ggufMetadata?.pos_embd_rows)
    .filter((value): value is number => value !== undefined);
  return rows.length > 0 ? Math.min(...rows) : undefined;
};

/**
 * The largest n_ctx a load of this model keeps: its trained context, or the
 * ladder top when unknown, and never past its position table.
 */
export const modelContextMax = (model: Model): number =>
  Math.min(
    model.ggufMetadata?.context_length ??
      CONTEXT_LADDER[CONTEXT_LADDER.length - 1],
    positionTableCap(model.ggufMetadata?.pos_embd_rows) ?? Infinity,
  );
