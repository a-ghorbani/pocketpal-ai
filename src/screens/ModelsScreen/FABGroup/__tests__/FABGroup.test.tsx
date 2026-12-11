import React from 'react';
import {BackHandler} from 'react-native';

import {act, cleanup, fireEvent, render} from '../../../../../jest/test-utils';
import {FABGroup} from '../FABGroup';

// FAB.Group from react-native-paper renders all action items in the tree but
// marks them as hidden (accessibilityElementsHidden) when closed.
// Use {includeHiddenElements: true} to query them, following the existing
// ModelsScreen.test.tsx pattern.

describe('FABGroup', () => {
  const mockOnAddHFModel = jest.fn();
  const mockOnAddLocalModel = jest.fn();
  const mockOnAddRemoteModel = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders the FAB group', () => {
    const {getByTestId} = render(
      <FABGroup
        onAddHFModel={mockOnAddHFModel}
        onAddLocalModel={mockOnAddLocalModel}
        onAddRemoteModel={mockOnAddRemoteModel}
      />,
      {withNavigation: true},
    );

    expect(getByTestId('fab-group')).toBeTruthy();
  });

  it('renders all three action buttons (HF, local, remote)', () => {
    const {getByTestId} = render(
      <FABGroup
        onAddHFModel={mockOnAddHFModel}
        onAddLocalModel={mockOnAddLocalModel}
        onAddRemoteModel={mockOnAddRemoteModel}
      />,
      {withNavigation: true},
    );

    // FAB actions are rendered but hidden when FAB is closed; query with
    // includeHiddenElements following the existing ModelsScreen test pattern
    expect(getByTestId('hf-fab', {includeHiddenElements: true})).toBeTruthy();
    expect(
      getByTestId('local-fab', {includeHiddenElements: true}),
    ).toBeTruthy();
    expect(
      getByTestId('remote-fab', {includeHiddenElements: true}),
    ).toBeTruthy();
  });

  it('renders accessibility labels for all actions', () => {
    const {getByLabelText} = render(
      <FABGroup
        onAddHFModel={mockOnAddHFModel}
        onAddLocalModel={mockOnAddLocalModel}
        onAddRemoteModel={mockOnAddRemoteModel}
      />,
      {withNavigation: true},
    );

    // Accessibility labels for screen readers
    expect(
      getByLabelText('Add from Hugging Face', {includeHiddenElements: true}),
    ).toBeTruthy();
    expect(
      getByLabelText('Add Local Model', {includeHiddenElements: true}),
    ).toBeTruthy();
    expect(
      getByLabelText('Add Remote Model', {includeHiddenElements: true}),
    ).toBeTruthy();
  });

  describe('Android back', () => {
    type Handler = Parameters<typeof BackHandler.addEventListener>[1];
    let backHandlers: Handler[] = [];

    const pressBack = (): boolean => {
      for (const handler of [...backHandlers].reverse()) {
        if (handler({type: 'hardwareBackPress', timeStamp: 0})) {
          return true;
        }
      }
      return false;
    };

    beforeEach(() => {
      backHandlers = [];
      jest
        .spyOn(BackHandler, 'addEventListener')
        .mockImplementation((_event, handler) => {
          backHandlers.push(handler);
          return {
            remove: () => {
              backHandlers = backHandlers.filter(h => h !== handler);
            },
          };
        });
    });

    afterEach(() => {
      cleanup();
      jest.restoreAllMocks();
    });

    const renderFabGroup = () =>
      render(
        <FABGroup
          onAddHFModel={mockOnAddHFModel}
          onAddLocalModel={mockOnAddLocalModel}
          onAddRemoteModel={mockOnAddRemoteModel}
        />,
      );

    it('owns no back handler while the speed dial is closed', () => {
      renderFabGroup();

      expect(BackHandler.addEventListener).not.toHaveBeenCalled();
      expect(backHandlers).toHaveLength(0);
    });

    it('closes the open speed dial on back', () => {
      const {getByTestId} = renderFabGroup();

      expect(getByTestId('fab-group').props.accessibilityLabel).toBe(
        'Open menu',
      );

      fireEvent.press(getByTestId('fab-group'));
      expect(getByTestId('fab-group').props.accessibilityLabel).toBe(
        'Close menu',
      );
      expect(backHandlers).toHaveLength(1);

      let handled = false;
      act(() => {
        handled = pressBack();
      });

      expect(handled).toBe(true);
      expect(getByTestId('fab-group').props.accessibilityLabel).toBe(
        'Open menu',
      );
    });
  });
});
