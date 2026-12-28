import type {GGUFTensorDescriptor} from './ggufHeader';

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
