import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {
  useSafeAreaFrame,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import {render} from '../../../../jest/test-utils';
import {AdaptiveLayoutProvider} from '../../../hooks';
import {useDisplayRegions} from '../../../hooks/useDisplayRegions';
import {HeaderRail, useHeaderRailStyles} from '..';

jest.mock('../../../hooks/useDisplayRegions', () => ({
  useDisplayRegions: jest.fn(() => ({status: null, fold: null})),
}));

const Buttons = () => {
  const railStyles = useHeaderRailStyles();
  return (
    <View testID="buttons" style={railStyles?.container}>
      <Text>button</Text>
    </View>
  );
};

const renderRail = () =>
  render(
    <AdaptiveLayoutProvider>
      <HeaderRail>
        <Buttons />
      </HeaderRail>
    </AdaptiveLayoutProvider>,
  );

describe('HeaderRail', () => {
  afterEach(() => {
    (useSafeAreaInsets as jest.Mock).mockReturnValue({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
    (useSafeAreaFrame as jest.Mock).mockReturnValue({
      x: 0,
      y: 0,
      width: 390,
      height: 844,
    });
    (useDisplayRegions as jest.Mock).mockReturnValue({
      status: null,
      fold: null,
    });
  });

  it('leaves the buttons in the header row of a regular phone', () => {
    const {getByTestId} = renderRail();

    const rail = StyleSheet.flatten(getByTestId('header-rail').props.style);
    expect(rail.position).toBeUndefined();
    expect(getByTestId('buttons').props.style).toBeUndefined();
  });

  it('stands the buttons under the status items when they form a column', () => {
    (useSafeAreaFrame as jest.Mock).mockReturnValue({
      x: 0,
      y: 0,
      width: 466,
      height: 678,
    });
    (useSafeAreaInsets as jest.Mock).mockReturnValue({
      top: 0,
      right: 84,
      bottom: 34,
      left: 0,
    });
    (useDisplayRegions as jest.Mock).mockReturnValue({
      status: {x: 382, y: 0, width: 84, height: 174},
      fold: null,
    });

    const {getByTestId} = renderRail();

    const rail = StyleSheet.flatten(getByTestId('header-rail').props.style);
    expect(rail).toMatchObject({
      position: 'absolute',
      top: 174,
      right: 24,
    });
    expect(getByTestId('buttons').props.style).toMatchObject({
      flexDirection: 'column',
    });
  });
});
