import React from 'react';
import {renderHook} from '@testing-library/react-hooks';
import {runInAction} from 'mobx';
import {observer} from 'mobx-react';
import {Text} from 'react-native';

import {act, render, waitFor} from '../../../../jest/test-utils';
import {createModel, modelsList} from '../../../../jest/fixtures/models';
import {ChatView} from '../../../components/ChatView';
import {IncreaseContextSheet} from '../../../components/IncreaseContextSheet';
import {resolveModelOffer} from '../../../components/PalsHub/PalModelStep/modelOffer';
import {useMemoryCheck} from '../../../hooks/useMemoryCheck';
import {L10nContext} from '../../../utils';
import {l10n} from '../../../locales';
import {modelStore} from '../../../store';
import {memoryStore, osBuildId} from '../../../store/MemoryStore';
import type {Pal} from '../../../types/pal';
import type {Model} from '../../../utils/types';
import * as estimator from '../../../utils/memoryEstimator';
import {checkNow} from '..';
import {capacity, refuseNeed} from '../budget';
import {zone} from '../policy';

jest.unmock('../../../hooks/useMemoryCheck');

jest.mock('../budget', () => {
  const actual = jest.requireActual('../budget');
  return {
    ...actual,
    capacity: jest.fn(actual.capacity),
    refuseNeed: jest.fn(actual.refuseNeed),
  };
});
jest.mock('../policy', () => {
  const actual = jest.requireActual('../policy');
  return {...actual, zone: jest.fn(actual.zone)};
});

jest.mock('../../../components/ChatView/BannerRow', () => {
  const {Text: MockText} = require('react-native');
  return {
    BannerRow: ({canIncrease}: {canIncrease: boolean}) => (
      <MockText testID="can-increase">{String(canIncrease)}</MockText>
    ),
  };
});

jest.mock('../../../components/Sheet', () => {
  const {View} = require('react-native');
  const Sheet: any = ({children, isVisible}: any) =>
    isVisible ? <View>{children}</View> : null;
  Sheet.ScrollView = ({children}: any) => <View>{children}</View>;
  Sheet.Actions = ({children}: any) => <View>{children}</View>;
  return {Sheet};
});

type Verdict = 'fits' | 'wont_fit';

const swap: Record<string, (verdict: Verdict) => void> = {
  budget: verdict =>
    verdict === 'fits'
      ? (capacity as jest.Mock).mockReturnValue(Infinity)
      : (refuseNeed as jest.Mock).mockReturnValue(Infinity),
  policy: verdict => (zone as jest.Mock).mockReturnValue(verdict),
};

const model = createModel({
  id: 'seam-model',
  size: 1e9,
  ggufMetadata: {context_length: 32768},
}) as Model;

const canIncreaseContext = () => {
  runInAction(() => {
    modelStore.models = [model];
    modelStore.activeModelId = model.id;
    (modelStore as any).activeContextSettings = {n_ctx: 4096};
  });
  const {getByTestId} = render(
    <ChatView messages={[]} onSendPress={jest.fn()} user={{id: 'u'}} />,
    {withNavigation: true, withBottomSheetProvider: true},
  );
  return getByTestId('can-increase').props.children === 'true';
};

const sheetHasFittingStop = () => {
  const {queryByTestId} = render(
    <L10nContext.Provider value={l10n.en}>
      <IncreaseContextSheet
        isVisible
        model={model}
        currentNCtx={4096}
        onClose={jest.fn()}
        onReloadStart={jest.fn()}
        onReloadResult={jest.fn()}
        onReloadOvertaken={jest.fn()}
        onNewChat={jest.fn()}
      />
    </L10nContext.Provider>,
  );
  return queryByTestId('increase-context-no-fit') === null;
};

const badgeStatus = async () => {
  const {result, waitForNextUpdate} = renderHook(() => useMemoryCheck(model));
  try {
    await waitForNextUpdate();
  } catch {
    // Ignoring timeout
  }
  return result.current.fitStatus;
};

const offerKind = async () => {
  runInAction(() => {
    modelStore.models = [model];
  });
  return (
    await resolveModelOffer({
      type: 'local',
      id: 'pal',
      defaultModel: model,
    } as unknown as Pal)
  ).kind;
};

describe('the fit decision lives behind budget and policy', () => {
  beforeEach(() => {
    (checkNow as jest.Mock).mockImplementation(
      jest.requireActual('..').checkNow,
    );
  });

  afterEach(() => {
    const budget = jest.requireActual('../budget');
    const policy = jest.requireActual('../policy');
    (capacity as jest.Mock).mockImplementation(budget.capacity);
    (refuseNeed as jest.Mock).mockImplementation(budget.refuseNeed);
    (zone as jest.Mock).mockImplementation(policy.zone);
    runInAction(() => {
      modelStore.models = modelsList;
      modelStore.activeModelId = undefined;
      (modelStore as any).activeContextSettings = undefined;
    });
  });

  it.each([
    ['budget', 'fits'],
    ['budget', 'wont_fit'],
    ['policy', 'fits'],
    ['policy', 'wont_fit'],
  ] as const)(
    'swapping the %s alone to %s moves every model surface',
    async (file, verdict) => {
      swap[file](verdict);
      const fits = verdict === 'fits';

      expect(await badgeStatus()).toBe(verdict);
      expect(await offerKind()).toBe(fits ? 'download' : 'none');
      await waitFor(() => expect(sheetHasFittingStop()).toBe(fits));
      expect(canIncreaseContext()).toBe(fits);
    },
  );

  it('re-checks every mounted surface when the probe log moves', async () => {
    jest.spyOn(estimator, 'getModelMemoryRequirement').mockReturnValue(2e9);
    const calibrate = (bytes: number) =>
      runInAction(() => {
        memoryStore.probeLog = {buildId: osBuildId(), stops: [bytes]};
      });
    const Badge = observer(() => (
      <Text testID="badge">{useMemoryCheck(model).fitStatus}</Text>
    ));
    calibrate(3e9);
    runInAction(() => {
      modelStore.models = [model];
      modelStore.activeModelId = model.id;
      (modelStore as any).activeContextSettings = {n_ctx: 4096};
    });

    try {
      const badge = render(<Badge />);
      const sheet = render(
        <L10nContext.Provider value={l10n.en}>
          <IncreaseContextSheet
            isVisible
            model={model}
            currentNCtx={4096}
            onClose={jest.fn()}
            onReloadStart={jest.fn()}
            onReloadResult={jest.fn()}
            onReloadOvertaken={jest.fn()}
            onNewChat={jest.fn()}
          />
        </L10nContext.Provider>,
      );
      const chat = render(
        <ChatView messages={[]} onSendPress={jest.fn()} user={{id: 'u'}} />,
        {withNavigation: true, withBottomSheetProvider: true},
      );
      await waitFor(() =>
        expect(badge.getByTestId('badge').props.children).toBe('fits'),
      );
      expect(sheet.queryByTestId('increase-context-no-fit')).toBeNull();
      expect(chat.getByTestId('can-increase').props.children).toBe('true');

      await act(async () => calibrate(1e9));

      await waitFor(() =>
        expect(badge.getByTestId('badge').props.children).not.toBe('fits'),
      );
      expect(sheet.getByTestId('increase-context-no-fit')).toBeTruthy();
      expect(chat.getByTestId('can-increase').props.children).toBe('false');
    } finally {
      runInAction(() => {
        memoryStore.probeLog = undefined;
      });
    }
  });
});
