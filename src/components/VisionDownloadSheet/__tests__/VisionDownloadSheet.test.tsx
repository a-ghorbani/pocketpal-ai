import React from 'react';

import {fireEvent, waitFor} from '@testing-library/react-native';

import {render} from '../../../../jest/test-utils';
import hfGemma3VisionRepos from '../../../../jest/fixtures/hfGemma3VisionRepos.json';

import {modelStore} from '../../../store';
import {hfAsModel} from '../../../utils';
import {processHFSearchResults} from '../../../utils/hf';
import type {HuggingFaceModel} from '../../../utils/types';

import {VisionDownloadSheet} from '../VisionDownloadSheet';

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

describe('VisionDownloadSheet', () => {
  const repo = 'unsloth/gemma-3-4b-it-GGUF';
  const [hfModel] = processHFSearchResults([
    hfGemma3VisionRepos[repo].model as unknown as HuggingFaceModel,
  ]);
  const modelFile = {
    ...hfModel.siblings.find(s => s.rfilename === 'gemma-3-4b-it-Q4_0.gguf')!,
    size: 1000,
  };
  const model = hfAsModel(hfModel, modelFile);

  const sheet = (isVisible: boolean) => (
    <VisionDownloadSheet
      isVisible={isVisible}
      onClose={jest.fn()}
      hfModel={hfModel}
      modelFile={modelFile}
      convertedModel={model}
    />
  );

  const setup = () => {
    const view = render(sheet(true));
    const options = () => view.getAllByTestId('select-projection-model-button');
    const highlighted = () =>
      options().find(o => o.props.accessibilityState.checked)!.props
        .accessibilityLabel;
    const chooseAnother = () =>
      fireEvent.press(
        options().find(o => !o.props.accessibilityState.checked)!,
      );
    const downloadedProjector = async () => {
      fireEvent.press(view.getByText('Download'));
      await waitFor(() =>
        expect(modelStore.downloadHFModel).toHaveBeenCalledTimes(1),
      );
      const [, , options_] = (modelStore.downloadHFModel as jest.Mock).mock
        .calls[0];
      return options_.projectionModelId ?? model.defaultProjectionModel;
    };
    return {...view, highlighted, chooseAnother, downloadedProjector};
  };

  beforeEach(() => {
    (modelStore.downloadHFModel as jest.Mock).mockClear();
  });

  it('downloads the choice made in the open sheet', async () => {
    const {highlighted, chooseAnother, downloadedProjector} = setup();
    const automatic = highlighted();
    chooseAnother();
    expect(highlighted()).not.toBe(automatic);

    expect(await downloadedProjector()).not.toBe(model.defaultProjectionModel);
  });

  it('drops a choice when the sheet is closed, so Download matches the highlight', async () => {
    const {rerender, highlighted, chooseAnother, downloadedProjector} = setup();
    const automatic = highlighted();
    chooseAnother();
    expect(highlighted()).not.toBe(automatic);

    rerender(sheet(false));
    rerender(sheet(true));
    expect(highlighted()).toBe(automatic);

    expect(await downloadedProjector()).toBe(model.defaultProjectionModel);
  });

  it('drops a choice made while Vision is off when Vision is turned back on', async () => {
    const {getByRole, highlighted, chooseAnother, downloadedProjector} =
      setup();
    const automatic = highlighted();
    fireEvent(getByRole('switch'), 'valueChange', false);
    chooseAnother();
    expect(highlighted()).not.toBe(automatic);

    fireEvent(getByRole('switch'), 'valueChange', true);
    expect(highlighted()).toBe(automatic);

    expect(await downloadedProjector()).toBe(model.defaultProjectionModel);
  });
});
