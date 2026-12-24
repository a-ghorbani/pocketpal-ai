import React from 'react';
import {BackHandler, Text} from 'react-native';

import {act, cleanup, render} from '../../../../../jest/test-utils';
import {themeFixtures} from '../../../../../jest/fixtures/theme';
import {Dialog} from '../Dialog';
import {createStyles} from '../styles';

const fillsParent = {
  position: 'absolute',
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
};

describe('Dialog', () => {
  it('renders a single ui-header when visible', () => {
    const {getAllByTestId} = render(
      <Dialog isVisible title="Confirm">
        <Text>body</Text>
      </Dialog>,
    );
    const headers = getAllByTestId('ui-header');
    expect(headers).toHaveLength(1);
  });

  it('renders nothing when not visible', () => {
    const {queryByTestId} = render(
      <Dialog title="Confirm">
        <Text>body</Text>
      </Dialog>,
    );
    expect(queryByTestId('ui-dialog')).toBeNull();
  });

  it('spans the screen with the scrim and the centring wrapper', () => {
    const styles = createStyles(themeFixtures.lightTheme);
    expect(styles.scrim).toMatchObject(fillsParent);
    expect(styles.centerWrapper).toMatchObject(fillsParent);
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
        <Dialog isVisible onDismiss={onDismiss} title="Confirm">
          <Text>body</Text>
        </Dialog>,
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
        <Dialog title="Confirm">
          <Text>body</Text>
        </Dialog>,
      );

      expect(BackHandler.addEventListener).not.toHaveBeenCalled();
      expect(backHandlers).toHaveLength(0);
    });
  });
});
