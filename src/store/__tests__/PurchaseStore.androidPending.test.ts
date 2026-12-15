import {AppState, Platform} from 'react-native';
import {runInAction} from 'mobx';

import {
  PAL_ID,
  PRODUCT,
  createHarness,
  flush,
  hubPal,
  record,
  result,
  stopAll,
  tx,
} from './purchaseTestHarness';
import type {StoreTransaction} from '../../services/iap/StorePort';

jest.mock('../PalStore', () => ({
  palStore: {
    ready: Promise.resolve(),
    pals: [],
    userLibrary: [],
    cachedPalsHubPals: [],
  },
}));

type Harness = ReturnType<typeof createHarness>;

const originalOS = Platform.OS;
const setOS = (os: 'ios' | 'android') => {
  (Platform as any).OS = os;
};

const proof = {
  platform: 'android' as const,
  productId: PRODUCT,
  purchaseToken: 'token-1',
};

const pendingTx = (): StoreTransaction =>
  tx({
    transactionId: undefined,
    state: 'pending',
    unfinished: false,
    proof,
    handle: 'pending',
  });

const paidTx = (acknowledged: boolean): StoreTransaction =>
  tx({
    transactionId: 'GPA.1',
    state: 'purchased',
    unfinished: !acknowledged,
    proof,
    handle: 'paid',
  });

/** Play's side of one purchase: what a query lists, and the acknowledge. */
const playFor = (h: Harness) => {
  const play = {
    state: 'none' as 'none' | 'pending' | 'paid',
    acknowledged: false,
    listed(): StoreTransaction[] {
      if (play.state === 'pending') {
        return [pendingTx()];
      }
      return play.state === 'paid' ? [paidTx(play.acknowledged)] : [];
    },
    clearPayment() {
      play.state = 'paid';
    },
  };
  h.store.currentEntitlements.mockImplementation(async () => ({
    ok: true,
    transactions: play.listed(),
  }));
  h.store.finish.mockImplementation(async (finished: StoreTransaction) => {
    h.log.push(`finish:${finished.transactionId}`);
    if (finished.state === 'purchased') {
      play.acknowledged = true;
    }
  });
  h.store.purchase.mockImplementation(async () => {
    play.state = 'pending';
    h.store.emit(pendingTx());
    return {kind: 'pending'};
  });
  return play;
};

const harness = (records: ReturnType<typeof record>[] = []) => {
  const h = createHarness({records, observablePals: true});
  runInAction(() => {
    h.palStore.cachedPalsHubPals.push(hubPal());
  });
  const play = playFor(h);
  return {...h, play};
};

const captureForeground = () => {
  let onChange: ((state: string) => void) | undefined;
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, handler: any) => {
      onChange = handler;
      return {remove: jest.fn()} as any;
    });
  return (state: string) => onChange?.(state);
};

const until = async (done: () => boolean, tick: () => Promise<unknown>) => {
  for (let i = 0; i < 50 && !done(); i++) {
    await tick();
  }
};

const buyPending = async (h: Harness) => {
  await h.purchases.recover();
  await flush();
  expect(h.purchases.canBuy(hubPal())).toBe(true);
  await h.purchases.buy(hubPal());
  await flush();
};

describe('PurchaseStore: Android Pal bought with a pending payment', () => {
  beforeEach(() => {
    setOS('android');
  });

  afterEach(() => {
    stopAll();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  afterAll(() => {
    setOS(originalOS as 'ios' | 'android');
  });

  describe('while the payment is pending', () => {
    it('shows Pending, hides Buy, and never verifies or acknowledges', async () => {
      const h = harness();

      await buyPending(h);

      expect(h.purchases.flowFor(PAL_ID)).toBe('pending_payment');
      expect(h.purchases.canBuy(hubPal())).toBe(false);
      expect(h.storage.ledger()[PAL_ID]?.status).toBe('pending_payment');
      expect(h.api.verify).not.toHaveBeenCalled();
      expect(h.store.finish).not.toHaveBeenCalled();
    });

    it('keeps the pending record and Buy hidden across a recovery that still lists it', async () => {
      const h = harness();
      await buyPending(h);

      await h.purchases.recover();

      expect(h.purchases.flowFor(PAL_ID)).toBe('pending_payment');
      expect(h.purchases.canBuy(hubPal())).toBe(false);
    });

    it('rebuilds the pending record from the store after a reinstall, so Buy stays hidden', async () => {
      const h = harness();
      h.play.state = 'pending';

      await h.purchases.recover();
      await flush();

      expect(h.purchases.productFor(PRODUCT)).toBeDefined();
      expect(h.purchases.flowFor(PAL_ID)).toBe('pending_payment');
      expect(h.purchases.canBuy(hubPal())).toBe(false);
    });
  });

  describe('when the payment clears', () => {
    it('while the app is open: verifies, saves, acknowledges once, then installs', async () => {
      const h = harness();
      await buyPending(h);

      h.play.clearPayment();
      h.store.emit(paidTx(false));
      await flush();
      await h.purchases.drainQueue();

      expect(h.api.verify).toHaveBeenCalledWith('android', [proof]);
      expect(h.purchases.recordFor(PAL_ID)?.status).toBe('active');
      expect(h.purchases.flowFor(PAL_ID)).toBe('ready');
      expect(h.palStore.installOwnedPal).toHaveBeenCalledTimes(1);
      expect(h.store.finish).toHaveBeenCalledTimes(1);
      expect(h.log.indexOf('write:granted')).toBeLessThan(
        h.log.indexOf('finish:GPA.1'),
      );
      expect(h.play.acknowledged).toBe(true);
      expect(h.storage.ledger()[PAL_ID]?.status).toBe('active');
    });

    it('while the app was closed: the next launch verifies, acknowledges and installs it', async () => {
      const h = harness([record('pending_payment')]);
      h.play.state = 'paid';

      await h.purchases.start();
      await h.purchases.drainQueue();

      expect(h.purchases.recordFor(PAL_ID)?.status).toBe('active');
      expect(h.palStore.installOwnedPal).toHaveBeenCalledTimes(1);
      expect(h.store.finish).toHaveBeenCalledTimes(1);
      expect(h.play.acknowledged).toBe(true);
    });

    it('after the server already acknowledged it: installs without a second acknowledge', async () => {
      const h = harness([record('pending_payment')]);
      h.play.state = 'paid';
      h.play.acknowledged = true;

      await h.purchases.start();
      await h.purchases.drainQueue();

      expect(h.purchases.recordFor(PAL_ID)?.status).toBe('active');
      expect(h.palStore.installOwnedPal).toHaveBeenCalledTimes(1);
      expect(h.store.finish).not.toHaveBeenCalled();
    });

    it('while the user is in the bank app: the return to the app installs it', async () => {
      const foreground = captureForeground();
      const h = harness();
      await h.purchases.start();
      await flush();
      await h.purchases.buy(hubPal());
      await flush();
      expect(h.purchases.flowFor(PAL_ID)).toBe('pending_payment');

      foreground('background');
      h.play.clearPayment();
      foreground('active');
      await until(
        () => h.purchases.recordFor(PAL_ID)?.status === 'active',
        flush,
      );

      expect(h.purchases.recordFor(PAL_ID)?.status).toBe('active');
      expect(h.palStore.installOwnedPal).toHaveBeenCalledTimes(1);
      expect(h.store.finish).toHaveBeenCalledTimes(1);
      expect(h.play.acknowledged).toBe(true);
    });
  });

  describe('exits that do not end installed', () => {
    it('a verify that still reads pending stays Pending until the next foreground, then installs', async () => {
      jest.useFakeTimers({doNotFake: ['setImmediate', 'nextTick']});
      const foreground = captureForeground();
      const h = harness();
      await h.purchases.start();
      await jest.advanceTimersByTimeAsync(0);
      await h.purchases.buy(hubPal());
      h.api.verify.mockResolvedValueOnce([result('pending')]);

      h.play.clearPayment();
      h.store.emit(paidTx(false));
      await jest.advanceTimersByTimeAsync(10 * 60 * 1000);

      expect(h.purchases.flowFor(PAL_ID)).toBe('pending_payment');
      expect(h.api.verify).toHaveBeenCalledTimes(1);
      expect(h.store.finish).not.toHaveBeenCalled();

      foreground('active');
      await until(
        () => h.purchases.recordFor(PAL_ID)?.status === 'active',
        () => jest.advanceTimersByTimeAsync(0),
      );

      expect(h.purchases.recordFor(PAL_ID)?.status).toBe('active');
      expect(h.store.finish).toHaveBeenCalledTimes(1);
    });

    it('an unreachable server keeps it unlocking, unacknowledged, and retries', async () => {
      jest.useFakeTimers({doNotFake: ['setImmediate', 'nextTick']});
      const h = harness([record('pending_payment')]);
      h.play.clearPayment();
      h.api.verify.mockRejectedValueOnce(new Error('offline'));

      await h.purchases.processTransaction(paidTx(false), {});

      expect(h.purchases.flowFor(PAL_ID)).toBe('unlocking');
      expect(h.store.finish).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(2_000);
      await h.purchases.drainQueue();

      expect(h.purchases.recordFor(PAL_ID)?.status).toBe('active');
      expect(h.store.finish).toHaveBeenCalledTimes(1);
    });

    it('a failed install keeps the grant, acknowledged, and the next launch installs it', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      const h = harness([record('pending_payment')]);
      h.play.clearPayment();
      h.palStore.installOwnedPal.mockRejectedValue(new Error('db'));

      await h.purchases.processTransaction(paidTx(false), {});
      await h.purchases.drainQueue();

      expect(h.purchases.flowFor(PAL_ID)).toBe('granted');
      expect(h.purchases.isOwned(PAL_ID)).toBe(true);
      expect(h.play.acknowledged).toBe(true);

      h.palStore.installOwnedPal.mockReset();
      h.palStore.installOwnedPal.mockResolvedValue({
        localPal: {} as any,
        created: true,
      });
      await h.purchases.recover();

      expect(h.purchases.recordFor(PAL_ID)?.status).toBe('active');
      expect(h.store.finish).toHaveBeenCalledTimes(1);
    });

    it('a cancelled pending payment drops the record and brings Buy back', async () => {
      const h = harness();
      await buyPending(h);
      h.play.state = 'none';

      await h.purchases.recover();

      expect(h.purchases.recordFor(PAL_ID)).toBeUndefined();
      expect(h.purchases.canBuy(hubPal())).toBe(true);
      expect(h.store.finish).not.toHaveBeenCalled();
    });
  });
});
