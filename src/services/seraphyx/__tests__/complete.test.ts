import type {LlamaContext} from 'llama.rn';

import {LocalCompletionEngine} from '../../../api/completionEngines';
import {modelStore} from '../../../store';
import type {GenerationLease} from '../../../store/generationLease';
import {completeSeraphyx} from '../complete';

const store = modelStore as unknown as {
  engine: unknown;
  tryAcquireGeneration: jest.Mock;
};

describe('Seraphyx native completion', () => {
  let controller: AbortController;
  let engine: LocalCompletionEngine;
  let lease: GenerationLease;
  let completion: jest.Mock;
  let stopCompletion: jest.Mock;

  beforeEach(() => {
    controller = new AbortController();
    completion = jest.fn().mockResolvedValue({content: 'Hello'});
    stopCompletion = jest.fn().mockResolvedValue(undefined);
    engine = new LocalCompletionEngine({
      completion,
      stopCompletion,
    } as unknown as LlamaContext);
    const leaseController = new AbortController();
    lease = {
      engine,
      signal: leaseController.signal,
      abort: () => leaseController.abort(),
      end: jest.fn(),
    };
    store.engine = engine;
    store.tryAcquireGeneration = jest.fn().mockReturnValue(lease);
  });

  it('reuses the lease and releases it after a local response', async () => {
    await expect(
      completeSeraphyx('translate', 'Bonjour', [], controller.signal),
    ).resolves.toBe('Hello');
    expect(completion).toHaveBeenCalledTimes(1);
    expect(lease.end).toHaveBeenCalledTimes(1);
  });

  it('rejects remote engine without invoking generation', async () => {
    store.engine = {completion: jest.fn()};
    await expect(
      completeSeraphyx('chat', 'Hi', [], controller.signal),
    ).rejects.toThrow('Load a downloaded local model');
    expect(store.tryAcquireGeneration).not.toHaveBeenCalled();
  });

  it('rejects a remote leased engine even after the initial local check', async () => {
    const remoteCompletion = jest.fn();
    const remoteLease = {
      ...lease,
      engine: {completion: remoteCompletion, stopCompletion: jest.fn()},
    };
    store.tryAcquireGeneration.mockReturnValue(remoteLease);
    await expect(
      completeSeraphyx('chat', 'Hi', [], controller.signal),
    ).rejects.toThrow('Remote models');
    expect(remoteCompletion).not.toHaveBeenCalled();
    expect(lease.end).toHaveBeenCalledTimes(1);
  });

  it('releases the lease after engine failure', async () => {
    completion.mockRejectedValue(new Error('engine error'));
    await expect(
      completeSeraphyx('chat', 'Hi', [], controller.signal),
    ).rejects.toThrow('engine error');
    expect(lease.end).toHaveBeenCalledTimes(1);
  });

  it('stops the leased engine on cancellation and discards its reply', async () => {
    let finish!: (result: {content: string}) => void;
    completion.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const result = completeSeraphyx('chat', 'Hi', [], controller.signal);
    controller.abort();
    finish({content: 'late reply'});
    await expect(result).rejects.toThrow('Generation cancelled');
    expect(stopCompletion).toHaveBeenCalledTimes(1);
    expect(lease.end).toHaveBeenCalledTimes(1);
  });
});
