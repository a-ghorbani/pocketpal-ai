import {Reaction, getDependencyTree, runInAction} from 'mobx';
import type {IDependencyTree} from 'mobx';

import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {Model} from '../../../utils/types';
import {budgetFor} from '../budget';
import {memoryDeps} from '../deps';
import {pairedDraft, residentNow} from '../residentSet';

const names = (tree: IDependencyTree): string[] => [
  tree.name,
  ...(tree.dependencies ?? []).flatMap(names),
];

const observedBy = (fn: () => unknown): string[] => {
  const reaction = new Reaction('observer', () => {});
  reaction.track(fn);
  const observed = (getDependencyTree(reaction).dependencies ?? []).flatMap(
    names,
  );
  reaction.dispose();
  return observed;
};

const target = createModel({
  id: 'target',
  isDownloaded: true,
  defaultDraftModel: 'draft',
  ggufMetadata: {n_embd: 1024} as Model['ggufMetadata'],
}) as Model;
const draft = createModel({
  id: 'draft',
  isDownloaded: true,
  ggufMetadata: {
    n_embd: 1024,
    nextn_predict_layers: 1,
    has_nextn: true,
  } as Model['ggufMetadata'],
}) as Model;

describe('memoryDeps', () => {
  const original = {
    models: modelStore.models,
    contextInitParams: modelStore.contextInitParams,
  };

  beforeEach(() => {
    runInAction(() => {
      modelStore.models = [target, draft];
      modelStore.contextInitParams = {
        ...original.contextInitParams,
        speculativeEnabled: true,
      };
    });
  });

  afterEach(() => {
    runInAction(() => {
      modelStore.models = original.models;
      modelStore.contextInitParams = original.contextInitParams;
    });
  });

  it('observes every store value the budget and the resident set read', () => {
    const model = modelStore.models[0];
    const read = observedBy(() => {
      const total = {state: 'read', bytes: 8e9} as const;
      budgetFor('load', total);
      budgetFor('badge', total);
      budgetFor('context', total);
      residentNow();
      pairedDraft(model);
    });

    expect(read).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/largestSuccessfulLoad$/),
        expect.stringMatching(/activeEngineId$/),
      ]),
    );
    expect(observedBy(() => memoryDeps(model))).toEqual(
      expect.arrayContaining(read),
    );
  });

  it('keeps one length with or without a model', () => {
    expect(memoryDeps()).toHaveLength(memoryDeps(target).length);
  });
});
