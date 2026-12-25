import type {ContextParams} from 'llama.rn';

export type LazyMode = NonNullable<ContextParams['lazy_mode']>;

export const LOAD_LAZY_MODE: LazyMode = 'on';

// Mirrors the (architecture, tensor) pairs the vendored llama.cpp creates with
// TENSOR_READ_LAZY; scripts/__tests__/llamarn-lazy-tensors.test.ts fails when they differ.
// Changing it requires a GGUF_METADATA_VERSION bump, so stored lazy_bytes are re-read.
export const LAZY_TENSORS: Readonly<Record<string, readonly string[]>> = {
  gemma4: ['per_layer_token_embd.weight'],
  qwen4exp: ['per_layer_token_embd.weight'],
  deepseek41: ['per_layer_token_embd.weight'],
  hy_v4_flash: ['per_layer_token_embd.weight'],
  clef2: ['per_layer_token_embd.weight'],
};

export const lazyTensorNames = (
  architecture: string,
): readonly string[] | undefined =>
  Object.prototype.hasOwnProperty.call(LAZY_TENSORS, architecture)
    ? LAZY_TENSORS[architecture]
    : undefined;
