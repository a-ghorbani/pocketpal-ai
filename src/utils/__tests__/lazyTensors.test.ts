import {LAZY_TENSORS} from '../lazyTensors';
import {GGUF_METADATA_VERSION} from '../memoryEstimator';

const PINNED = {
  metadataVersion: 5,
  lazyTensors: {
    gemma4: ['per_layer_token_embd.weight'],
    qwen4exp: ['per_layer_token_embd.weight'],
    deepseek41: ['per_layer_token_embd.weight'],
    hy_v4_flash: ['per_layer_token_embd.weight'],
    clef2: ['per_layer_token_embd.weight'],
  },
};

describe('LAZY_TENSORS', () => {
  it('changes only together with GGUF_METADATA_VERSION', () => {
    const current = {
      metadataVersion: GGUF_METADATA_VERSION,
      lazyTensors: LAZY_TENSORS,
    };
    try {
      expect(current).toEqual(PINNED);
    } catch (error) {
      throw new Error(
        'LAZY_TENSORS is pinned with GGUF_METADATA_VERSION. After changing the table, bump ' +
          'GGUF_METADATA_VERSION so stored lazy_bytes are re-read, then update PINNED here to ' +
          `the new table and version.\n\n${(error as Error).message}`,
      );
    }
  });
});
