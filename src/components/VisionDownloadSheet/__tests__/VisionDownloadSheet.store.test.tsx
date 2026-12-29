jest.unmock('../../../store');
import React from 'react';
import {Alert} from 'react-native';

import {runInAction} from 'mobx';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {act, fireEvent} from '@testing-library/react-native';

import {render} from '../../../../jest/test-utils';
import hfGemma3VisionRepos from '../../../../jest/fixtures/hfGemma3VisionRepos.json';

import {modelStore} from '../../../store';
import {downloadManager} from '../../../services/downloads';
import {ModelFileCard} from '../../../screens/ModelsScreen/HFModelSearch/DetailsView/ModelFileCard';
import {hfAsModel} from '../../../utils';
import {processHFSearchResults} from '../../../utils/hf';
import type {HuggingFaceModel, Model} from '../../../utils/types';

jest.mock('../../../services/downloads', () => ({
  DownloadCancelledError: class extends Error {},
  downloadManager: {
    isDownloading: jest.fn(() => false),
    startDownload: jest.fn().mockResolvedValue(undefined),
    cancelDownload: jest.fn().mockResolvedValue(undefined),
    setCallbacks: jest.fn(),
    syncWithActiveDownloads: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('../../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));
// The real bottom sheet modal unmounts its content when it closes; the global
// mock keeps it mounted.
jest.mock('../../Sheet', () => {
  const {View} = require('react-native');
  const Sheet = ({isVisible, children}: any) =>
    isVisible ? <View>{children}</View> : null;
  Sheet.ScrollView = View;
  Sheet.Actions = View;
  return {Sheet};
});

describe('VisionDownloadSheet over a model in the store', () => {
  const {model: repo, tree} = hfGemma3VisionRepos['unsloth/gemma-3-4b-it-GGUF'];
  const [searchResult] = processHFSearchResults([
    repo as unknown as HuggingFaceModel,
  ]);
  const hfModel: HuggingFaceModel = {
    ...searchResult,
    siblings: searchResult.siblings.map(file => ({
      ...file,
      size: tree.find(f => f.path === file.rfilename)?.size,
      canFitInStorage: true,
    })),
  };
  const modelFile = hfModel.siblings.find(
    s => s.rfilename === 'gemma-3-4b-it-Q4_0.gguf',
  )!;
  const id = `${hfModel.id}/${modelFile.rfilename}`;
  const otherFile = hfModel.siblings.find(
    s => s.rfilename === 'gemma-3-4b-it-Q8_0.gguf',
  )!;
  const projectors = hfModel.siblings
    .filter(s => s.rfilename.startsWith('mmproj'))
    .map(s => hfAsModel(hfModel, s));

  const record = () => modelStore.models.find(m => m.id === id)!;

  const openSheet = () => {
    const view = render(
      <ModelFileCard hfModel={hfModel} modelFile={modelFile} />,
    );
    fireEvent.press(view.getByText(/vision/i));

    const options = () => view.getAllByTestId('select-projection-model-button');
    const highlighted = () => {
      const label = options().find(o => o.props.accessibilityState.checked)
        ?.props.accessibilityLabel;
      return projectors.find(p => p.name === label)?.id;
    };
    const chooseAnother = () => {
      fireEvent.press(
        options().find(o => !o.props.accessibilityState.checked)!,
      );
      return highlighted();
    };
    const download = async () => {
      (downloadManager.startDownload as jest.Mock).mockClear();
      await act(async () => {
        fireEvent.press(view.getByText('Download'));
        await new Promise(resolve => setTimeout(resolve, 350));
      });
      return (downloadManager.startDownload as jest.Mock).mock.calls
        .map(([m]) => m.id)
        .filter(downloaded => downloaded !== id);
    };
    return {...view, highlighted, chooseAnother, download};
  };

  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation();
    (RNFS.exists as jest.Mock).mockResolvedValue(false);
    runInAction(() => {
      modelStore.models = [hfAsModel(hfModel, otherFile)];
    });
  });

  const bookmark = async () => {
    await modelStore.addHFModel(hfModel, modelFile);
  };
  const nothing = async () => {};
  const cancel = () => modelStore.cancelDownload(id);
  const finishAndDelete = async () => {
    runInAction(() => {
      record().isDownloaded = true;
    });
    await modelStore.deleteModel(record());
  };

  it.each([
    ['a model bookmarked first', bookmark, nothing],
    ['a new model', nothing, nothing],
    ['a new model whose download was cancelled', nothing, cancel],
    ['a new model downloaded, then deleted', nothing, finishAndDelete],
  ])(
    'highlights and downloads the earlier choice for %s',
    async (_name, before, after) => {
      await before();
      const first = openSheet();
      const chosen = first.chooseAnother();
      expect(await first.download()).toEqual([chosen]);
      await act(after);
      first.unmount();

      const again = openSheet();
      expect(again.highlighted()).toBe(chosen);
      expect(await again.download()).toEqual([chosen]);
    },
  );

  const bookmarkWithAnotherProjector = async () => {
    await bookmark();
    const automatic = record().defaultProjectionModel;
    const stored = projectors.find(p => p.id !== automatic)!;
    runInAction(() => {
      record().defaultProjectionModel = stored.id;
    });
    return stored;
  };

  it('highlights and keeps the stored projector with Vision off, and downloads none', async () => {
    const {id: stored} = await bookmarkWithAnotherProjector();

    const sheet = openSheet();
    fireEvent(sheet.getByRole('switch'), 'valueChange', false);

    expect(sheet.highlighted()).toBe(stored);
    expect(await sheet.download()).toEqual([]);
    expect(downloadManager.startDownload).toHaveBeenCalledTimes(1);
    expect(record().defaultProjectionModel).toBe(stored);
    expect(record().visionEnabled).toBe(false);
  });

  it('downloads nothing when the model and its stored projector are on disk', async () => {
    const stored = await bookmarkWithAnotherProjector();
    (RNFS.exists as jest.Mock).mockImplementation(async (path: string) =>
      [modelFile.rfilename, stored.filename!].some(f => path.endsWith(f)),
    );
    await modelStore.refreshDownloadStatuses();
    expect(record().isDownloaded).toBe(true);

    const sheet = openSheet();
    expect(sheet.highlighted()).toBe(stored.id);
    await sheet.download();

    expect(downloadManager.startDownload).not.toHaveBeenCalled();
    expect(record().defaultProjectionModel).toBe(stored.id);
  });

  it('falls back to the stored projector when Vision is toggled', async () => {
    const {id: stored} = await bookmarkWithAnotherProjector();

    const sheet = openSheet();
    expect(sheet.chooseAnother()).not.toBe(stored);
    fireEvent(sheet.getByRole('switch'), 'valueChange', false);
    fireEvent(sheet.getByRole('switch'), 'valueChange', true);

    expect(sheet.highlighted()).toBe(stored);
    expect(await sheet.download()).toEqual([stored]);
  });

  it.each([true, false])(
    'keeps a downloaded projector that left the repo (Vision on: %s)',
    async vision => {
      await bookmark();
      const kept = {
        ...projectors[0],
        id: `${hfModel.id}/mmproj-removed.gguf`,
        filename: 'mmproj-removed.gguf',
      };
      runInAction(() => {
        modelStore.models.push(kept);
        record().defaultProjectionModel = kept.id;
      });
      (RNFS.exists as jest.Mock).mockImplementation(async (path: string) =>
        [modelFile.rfilename, kept.filename].some(f => path.endsWith(f)),
      );
      await modelStore.refreshDownloadStatuses();

      const sheet = openSheet();
      fireEvent(sheet.getByRole('switch'), 'valueChange', vision);
      await sheet.download();

      expect(downloadManager.startDownload).not.toHaveBeenCalled();
      expect(record().defaultProjectionModel).toBe(kept.id);
    },
  );

  it('downloads the highlighted projector when the stored one left the repo', async () => {
    await bookmark();
    const removed = {...projectors[0], id: `${hfModel.id}/mmproj-removed.gguf`};
    runInAction(() => {
      modelStore.models.push(removed);
      record().defaultProjectionModel = removed.id;
    });

    const sheet = openSheet();
    const highlighted = sheet.highlighted();
    expect(highlighted).toBeDefined();
    expect(await sheet.download()).toEqual([highlighted]);
  });

  const textOnly = {
    supportsMultimodal: false,
    modelType: undefined,
    defaultProjectionModel: undefined,
    compatibleProjectionModels: undefined,
  };
  it.each([
    ['has no projector', {defaultProjectionModel: undefined}],
    ['is text-only', textOnly],
    ...projectors.map(p => [
      `is text-only with ${p.filename} stored`,
      {...textOnly, defaultProjectionModel: p.id},
    ]),
  ] as [string, Partial<Model>][])(
    'downloads the highlighted projector when the record %s',
    async (_name, fields) => {
      await bookmark();
      runInAction(() => {
        Object.assign(record(), fields);
      });

      const sheet = openSheet();
      const highlighted = sheet.highlighted();
      expect(highlighted).toBeDefined();
      expect(await sheet.download()).toEqual([highlighted]);
      expect(record().supportsMultimodal).toBe(true);
    },
  );
});
