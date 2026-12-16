import React from 'react';
import {BackHandler, StyleSheet} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import {act, fireEvent, render} from '../../../../jest/test-utils';
import {l10n, t} from '../../../locales';
import {askTight, cancelOpen} from '../../../services/memory';
import type {TightAnswer, TightPrompt} from '../../../services/memory';

import {moveScreenReaderFocus} from '../../../utils/screenReaderFocus';

import {MemorySheetHost} from '../MemorySheetHost';

jest.mock('../../../utils/screenReaderFocus', () => ({
  moveScreenReaderFocus: jest.fn(),
}));

jest.mock('../../Sheet', () => {
  const {Text, TouchableOpacity, View} = require('react-native');
  const Sheet: any = ({
    children,
    isVisible,
    title,
    onClose,
    snapPoints,
    displayFullHeight,
    onChange,
  }: any) =>
    isVisible ? (
      <View
        testID="sheet"
        snapPoints={snapPoints}
        displayFullHeight={displayFullHeight}
        onChange={onChange}>
        <Text>{title}</Text>
        <TouchableOpacity testID="sheet-dismiss" onPress={onClose} />
        {children}
      </View>
    ) : null;
  Sheet.ScrollView = ({children, testID}: any) => (
    <View testID={testID}>{children}</View>
  );
  Sheet.Actions = jest.requireActual('../../Sheet/Actions').Actions;
  return {Sheet};
});

const strings = l10n.en.memory.tightSheet;
const GB = 1e9;

const ask = (prompt: TightPrompt) => {
  let result: Promise<TightAnswer> | undefined;
  act(() => {
    result = askTight(prompt);
  });
  return result!;
};

describe('MemorySheetHost', () => {
  afterEach(() => act(() => cancelOpen()));

  it('renders nothing until a load asks', () => {
    const {queryByTestId} = render(<MemorySheetHost />);

    expect(queryByTestId('memory-tight-sheet')).toBeNull();
  });

  it('shows the figures and the shorter context, and Use answers use', async () => {
    const {getByTestId, getByText} = render(<MemorySheetHost />);
    const answered = ask({
      reachedBytes: 3.6 * GB,
      neededBytes: 6.8 * GB,
      fittingContext: 2048,
    });

    expect(getByText(strings.title)).toBeTruthy();
    expect(getByTestId('memory-tight-body')).toHaveTextContent(
      t(strings.figures, {reached: '3.6 GB', needed: '6.8 GB'}),
    );
    expect(getByTestId('memory-tight-use-context')).toHaveTextContent(
      t(strings.useContext, {size: '2K'}),
    );
    fireEvent.press(getByTestId('memory-tight-use-context'));

    await expect(answered).resolves.toBe('use');
  });

  it('without figures shows the general warning and no shorter context', async () => {
    const {getByTestId, queryByTestId} = render(<MemorySheetHost />);
    const answered = ask({
      reachedBytes: null,
      neededBytes: null,
      fittingContext: null,
    });

    expect(getByTestId('memory-tight-body')).toHaveTextContent(
      l10n.en.memory.alerts.memoryWarningMessage,
    );
    expect(queryByTestId('memory-tight-use-context')).toBeNull();
    expect(getByTestId('memory-tight-continue')).toHaveTextContent(
      l10n.en.voiceMode.continueAnywayCta,
    );
    fireEvent.press(getByTestId('memory-tight-continue'));

    await expect(answered).resolves.toBe('continue');
  });

  it.each([
    ['Cancel', 'memory-tight-cancel'],
    ['a dismiss', 'sheet-dismiss'],
  ])('answers cancel on %s and closes', async (_case, testID) => {
    const {getByTestId, queryByTestId} = render(<MemorySheetHost />);
    const answered = ask({
      reachedBytes: 2 * GB,
      neededBytes: 3 * GB,
      fittingContext: null,
    });

    fireEvent.press(getByTestId(testID));

    await expect(answered).resolves.toBe('cancel');
    expect(queryByTestId('memory-tight-sheet')).toBeNull();
  });

  it('answers Android back as Cancel ahead of navigation, and leaves back alone once closed', async () => {
    type Handler = Parameters<typeof BackHandler.addEventListener>[1];
    const handlers: Handler[] = [];
    const addListener = jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, handler) => {
        handlers.push(handler);
        return {
          remove: () => handlers.splice(handlers.indexOf(handler), 1),
        };
      });
    const navigationBack = jest.fn(() => true);
    BackHandler.addEventListener('hardwareBackPress', navigationBack);
    const pressBack = () =>
      [...handlers]
        .reverse()
        .some(handler => handler({type: 'hardwareBackPress', timeStamp: 0}));

    try {
      const {queryByTestId} = render(<MemorySheetHost />);
      const answered = ask({
        reachedBytes: null,
        neededBytes: null,
        fittingContext: null,
      });

      let handled = false;
      act(() => {
        handled = pressBack();
      });

      expect(handled).toBe(true);
      await expect(answered).resolves.toBe('cancel');
      expect(navigationBack).not.toHaveBeenCalled();
      expect(queryByTestId('memory-tight-sheet')).toBeNull();
      expect(handlers).toEqual([navigationBack]);
    } finally {
      addListener.mockRestore();
    }
  });

  it('a new question cancels the open one', async () => {
    render(<MemorySheetHost />);
    const first = ask({
      reachedBytes: null,
      neededBytes: null,
      fittingContext: null,
    });
    const second = ask({
      reachedBytes: null,
      neededBytes: null,
      fittingContext: null,
    });

    await expect(first).resolves.toBe('cancel');
    act(() => cancelOpen());
    await expect(second).resolves.toBe('cancel');
  });

  it('keeps every choice above the system navigation bar', () => {
    const navigationBar = 48;
    (useSafeAreaInsets as jest.Mock).mockReturnValue({
      top: 0,
      right: 0,
      bottom: navigationBar,
      left: 0,
    });
    const {getByTestId} = render(<MemorySheetHost />);
    ask({reachedBytes: 3.6 * GB, neededBytes: 6.8 * GB, fittingContext: 2048});

    const bottomPadding = (testID: string) => {
      let node: any = getByTestId(testID).parent;
      while (node) {
        const padding = StyleSheet.flatten(node.props?.style)?.paddingBottom;
        if (typeof padding === 'number' && padding >= navigationBar) {
          return padding;
        }
        node = node.parent;
      }
      return 0;
    };

    for (const choice of [
      'memory-tight-use-context',
      'memory-tight-continue',
      'memory-tight-cancel',
    ]) {
      expect(bottomPadding(choice)).toBeGreaterThanOrEqual(navigationBar);
    }
  });

  it('moves screen reader focus to the figures once the sheet has opened', () => {
    const {getByTestId} = render(<MemorySheetHost />);
    ask({reachedBytes: 3.6 * GB, neededBytes: 6.8 * GB, fittingContext: null});
    expect(moveScreenReaderFocus).not.toHaveBeenCalled();

    act(() => getByTestId('sheet').props.onChange(0));

    expect(moveScreenReaderFocus).toHaveBeenCalledTimes(1);
    expect(moveScreenReaderFocus).toHaveBeenCalledWith(
      expect.objectContaining({
        props: expect.objectContaining({testID: 'memory-tight-body'}),
      }),
    );
  });

  it('opens at full height, sized like the sheets that rotate in place', () => {
    const {getByTestId} = render(<MemorySheetHost />);
    ask({reachedBytes: 3.6 * GB, neededBytes: 6.8 * GB, fittingContext: 2048});

    const sheet = getByTestId('sheet').props;
    expect(sheet.displayFullHeight).toBe(true);
    expect(sheet.snapPoints).toBeUndefined();
  });
});
