import {observable, runInAction} from 'mobx';

export interface TightPrompt {
  /** Bytes the phone gave and the bytes the load adds; null when unmeasured. */
  reachedBytes: number | null;
  neededBytes: number | null;
  /** A shorter context the phone gave enough for, offered as Use N. */
  fittingContext: number | null;
}

export type TightAnswer = 'use' | 'continue' | 'cancel';

const open = observable.box<TightPrompt | null>(null, {deep: false});
let resolveOpen: ((choice: TightAnswer) => void) | null = null;

export const tightPrompt = (): TightPrompt | null => open.get();

export const answer = (choice: TightAnswer): void => {
  const resolve = resolveOpen;
  resolveOpen = null;
  runInAction(() => open.set(null));
  resolve?.(choice);
};

export const cancelOpen = (): void => answer('cancel');

export const askTight = (payload: TightPrompt): Promise<TightAnswer> => {
  cancelOpen();
  return new Promise(resolve => {
    resolveOpen = resolve;
    runInAction(() => open.set(payload));
  });
};
