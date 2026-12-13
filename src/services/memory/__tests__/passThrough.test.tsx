import React from 'react';
import {renderHook} from '@testing-library/react-hooks';
import {runInAction} from 'mobx';

import {render} from '../../../../jest/test-utils';
import {createModel, modelsList} from '../../../../jest/fixtures/models';
import {MemoryRequirement} from '../../../components/MemoryRequirement';
import {resolveModelOffer} from '../../../components/PalsHub/PalModelStep/modelOffer';
import {useMemoryCheck} from '../../../hooks/useMemoryCheck';
import {modelStore} from '../../../store';
import type {Pal} from '../../../types/pal';
import * as estimator from '../../../utils/memoryEstimator';
import type {Model} from '../../../utils/types';
import {checkNow, need, proposeChat} from '..';

jest.unmock('../../../hooks/useMemoryCheck');

// Fields the estimator may read that this module does not know about must
// reach it untouched: the whole settings object and the stored metadata.
const EXTRA_SETTING = {future_setting: 'on'};
const EXTRA_METADATA = {future_bytes: 123};

const target = createModel({
  id: 'target',
  size: 1e9,
  isDownloaded: true,
  ggufMetadata: {n_embd: 1024, ...EXTRA_METADATA},
}) as Model;

describe('estimate inputs pass through unchanged', () => {
  const originalParams = modelStore.contextInitParams;
  let requirement: jest.SpyInstance;

  const lastSettings = () => requirement.mock.calls.at(-1)?.[2];
  const lastModel = () => requirement.mock.calls.at(-1)?.[0];

  beforeEach(() => {
    (checkNow as jest.Mock).mockImplementation(
      jest.requireActual('..').checkNow,
    );
    requirement = jest.spyOn(estimator, 'getModelMemoryRequirement');
    runInAction(() => {
      modelStore.models = [target];
      modelStore.contextInitParams = {
        ...originalParams,
        ...EXTRA_SETTING,
      } as typeof originalParams;
    });
  });

  afterEach(() => {
    requirement.mockRestore();
    runInAction(() => {
      modelStore.models = modelsList;
      modelStore.contextInitParams = originalParams;
    });
  });

  const expectPassedThrough = (nCtx?: number) => {
    expect(lastSettings()).toEqual({
      ...modelStore.memoryEstimateSettings,
      ...(nCtx !== undefined && {n_ctx: nCtx}),
    });
    expect(lastSettings()).toMatchObject(EXTRA_SETTING);
    expect(lastModel().ggufMetadata).toEqual(target.ggufMetadata);
  };

  it('at a chosen context size, n_ctx alone changes', () => {
    need({chat: proposeChat(target, {nCtx: 16384})});
    expectPassedThrough(16384);
  });

  it('in the model badge', async () => {
    const {waitForNextUpdate} = renderHook(() => useMemoryCheck(target));
    try {
      await waitForNextUpdate();
    } catch {
      // Ignoring timeout
    }
    expectPassedThrough();
  });

  it('in the memory figure', () => {
    render(<MemoryRequirement model={target} />);
    expectPassedThrough();
  });

  it('in the Pal model offer fit test', async () => {
    const offered = {...target, isDownloaded: false};
    runInAction(() => {
      modelStore.models = [offered];
    });

    await resolveModelOffer({
      type: 'local',
      id: 'pal',
      defaultModel: offered,
    } as unknown as Pal);

    expectPassedThrough();
  });
});
