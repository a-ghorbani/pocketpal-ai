import React from 'react';
import {BackHandler, Text} from 'react-native';

import {act, cleanup, render} from '../../../../../jest/test-utils';
import {Sheet} from '../Sheet';

describe('Sheet', () => {
  it('renders a single ui-header in the tree', () => {
    const {getAllByTestId} = render(
      <Sheet isVisible title="Pick a model" subtitle="Loaded models only">
        <Text>body</Text>
        <Sheet.Actions
          primary={{label: 'Apply', onPress: () => {}}}
          secondary={{label: 'Cancel', onPress: () => {}}}
        />
      </Sheet>,
      {withBottomSheetProvider: true, withSafeArea: true},
    );
    const headers = getAllByTestId('ui-header');
    expect(headers).toHaveLength(1);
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

    it('dismisses through onDismiss on back', () => {
      const onDismiss = jest.fn();
      render(
        <Sheet isVisible onDismiss={onDismiss} title="Pick a model">
          <Text>body</Text>
        </Sheet>,
        {withBottomSheetProvider: true, withSafeArea: true},
      );

      expect(backHandlers).toHaveLength(1);

      let handled = false;
      act(() => {
        handled = pressBack();
      });

      expect(handled).toBe(true);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('owns no back handler while hidden', () => {
      render(
        <Sheet title="Pick a model">
          <Text>body</Text>
        </Sheet>,
        {withBottomSheetProvider: true, withSafeArea: true},
      );

      expect(BackHandler.addEventListener).not.toHaveBeenCalled();
      expect(backHandlers).toHaveLength(0);
    });
  });
});
