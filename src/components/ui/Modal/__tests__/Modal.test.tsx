import React from 'react';
import {BackHandler, Text} from 'react-native';

import {act, cleanup, render} from '../../../../../jest/test-utils';
import {Modal} from '../Modal';

describe('Modal', () => {
  it('renders a single ui-header when visible', () => {
    const {getAllByTestId} = render(
      <Modal isVisible title="Settings">
        <Text>body</Text>
      </Modal>,
    );
    const headers = getAllByTestId('ui-header');
    expect(headers).toHaveLength(1);
  });

  it('renders nothing when not visible', () => {
    const {queryByTestId} = render(
      <Modal title="Settings">
        <Text>body</Text>
      </Modal>,
    );
    expect(queryByTestId('ui-modal')).toBeNull();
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
        <Modal isVisible onDismiss={onDismiss} title="Settings">
          <Text>body</Text>
        </Modal>,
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
        <Modal title="Settings">
          <Text>body</Text>
        </Modal>,
      );

      expect(BackHandler.addEventListener).not.toHaveBeenCalled();
      expect(backHandlers).toHaveLength(0);
    });
  });
});
