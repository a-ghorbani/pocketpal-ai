import {makePersistable} from 'mobx-persist-store';

import {MemoryStore, osBuildId} from '../MemoryStore';

const GB = 1e9;

describe('MemoryStore', () => {
  it('a failed hydration resolves, logs and leaves the prior', async () => {
    (makePersistable as jest.Mock).mockRejectedValueOnce(new Error('storage'));
    const warn = jest.spyOn(console, 'warn').mockImplementation();

    const store = new MemoryStore();

    await expect(store.hydrated).resolves.toBeUndefined();
    expect(store.probeLog).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      '[MemoryStore] hydration failed:',
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it('records a stop only after hydration', async () => {
    let hydrate!: () => void;
    (makePersistable as jest.Mock).mockReturnValueOnce(
      new Promise<void>(resolve => {
        hydrate = resolve;
      }),
    );
    const store = new MemoryStore();

    const recording = store.recordStop(2 * GB);
    expect(store.probeLog).toBeUndefined();
    hydrate();
    await recording;

    expect(store.probeLog).toEqual({buildId: osBuildId(), stops: [2 * GB]});
  });

  it('starts a fresh log over a malformed stored one', async () => {
    const store = new MemoryStore();
    await store.hydrated;
    store.probeLog = {buildId: osBuildId(), stops: {} as any};

    await store.recordStop(2 * GB);

    expect(store.probeLog).toEqual({buildId: osBuildId(), stops: [2 * GB]});
  });
});
