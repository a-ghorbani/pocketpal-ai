import {
  modelContextMax,
  positionTableCap,
  positionTableRows,
  shortestPositionTable,
} from '../positionTable';
import {createModel} from '../../../jest/fixtures/models';
import type {GGUFMetadata, Model} from '../types';

const withRows = (pos_embd_rows?: number): Model =>
  createModel({
    ggufMetadata: {pos_embd_rows} as GGUFMetadata,
  }) as Model;

describe('positionTableRows', () => {
  it('reads n_ctx_train from [n_embd, n_ctx_train]', () => {
    expect(positionTableRows({type: 0, dims: [768, 1024]})).toBe(1024);
  });

  it.each([
    ['one dim', [1024]],
    ['three dims', [768, 1024, 1]],
    ['a zero dim', [768, 0]],
    ['a fraction', [768, 1024.5]],
    ['a dim past 2^53', [768, 2 ** 53 + 2]],
  ])('rejects %s', (_case, dims) => {
    expect(positionTableRows({type: 0, dims})).toBeUndefined();
  });
});

describe('positionTableCap', () => {
  it.each([
    [1024, 1024],
    [2048, 2048],
    [8192, 8192],
    [1000, 768],
    [511, 256],
    [256, 256],
    [255, 255],
    [100, 100],
  ])('caps a %i-row table at %i', (rows, cap) => {
    expect(positionTableCap(rows)).toBe(cap);
  });

  it('has no cap without a table', () => {
    expect(positionTableCap(undefined)).toBeUndefined();
  });
});

describe('shortestPositionTable', () => {
  it('takes the shortest table among the models', () => {
    expect(shortestPositionTable([withRows(2048), withRows(1024)])).toBe(1024);
  });

  it('ignores models without a table or without metadata', () => {
    expect(
      shortestPositionTable([
        undefined,
        withRows(undefined),
        createModel({ggufMetadata: undefined}) as Model,
        withRows(1024),
      ]),
    ).toBe(1024);
  });

  it('is absent when no model has a table', () => {
    expect(shortestPositionTable([undefined, withRows(undefined)])).toBe(
      undefined,
    );
  });
});

describe('modelContextMax', () => {
  const model = (ggufMetadata?: Partial<GGUFMetadata>) =>
    createModel({ggufMetadata: ggufMetadata as GGUFMetadata}) as Model;

  it.each([
    ['the trained context of a RoPE model', {context_length: 32768}, 32768],
    [
      'the table cap below the trained context',
      {context_length: 1024, pos_embd_rows: 1000},
      768,
    ],
    [
      'the trained context below the table',
      {context_length: 1024, pos_embd_rows: 2048},
      1024,
    ],
    ['the ladder top without metadata', undefined, 131072],
  ])('is %s', (_case, metadata, max) => {
    expect(modelContextMax(model(metadata))).toBe(max);
  });
});
