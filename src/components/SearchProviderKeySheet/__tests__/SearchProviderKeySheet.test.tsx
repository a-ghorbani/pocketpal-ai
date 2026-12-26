import React from 'react';
import {fireEvent, render, waitFor} from '../../../../jest/test-utils';
import {L10nContext} from '../../../utils';
import {l10n} from '../../../locales';

import {SearchProviderKeySheet} from '../SearchProviderKeySheet';
import {searchProviderStore} from '../../../store';

// Render the Sheet body inline so the key TextInput is reachable.
jest.mock('../../Sheet/Sheet', () => {
  const {View} = require('react-native');
  const MockSheet = ({children, isVisible, title}: any) => {
    if (!isVisible) {
      return null;
    }
    return (
      <View testID="sheet">
        <View testID="sheet-title">{title}</View>
        {children}
      </View>
    );
  };
  MockSheet.ScrollView = ({children}: any) => <View>{children}</View>;
  MockSheet.Actions = ({children}: any) => <View>{children}</View>;
  return {Sheet: MockSheet};
});

jest.mock('../../../store', () => ({
  searchProviderStore: {
    getKey: jest.fn(),
    hasKey: jest.fn().mockReturnValue(true),
    setKey: jest.fn().mockResolvedValue(true),
    clearKey: jest.fn().mockResolvedValue(true),
  },
}));

const getKeyMock = searchProviderStore.getKey as jest.Mock;

type ProviderId = 'tavily' | 'brave' | 'linkup';

const sheet = (
  providerId: ProviderId,
  {isVisible = true, onDismiss = jest.fn()} = {},
) => (
  <L10nContext.Provider value={l10n.en}>
    <SearchProviderKeySheet
      isVisible={isVisible}
      providerId={providerId}
      providerLabel={providerId}
      onDismiss={onDismiss}
    />
  </L10nContext.Provider>
);

const renderSheet = (providerId: ProviderId, onDismiss = jest.fn()) =>
  render(sheet(providerId, {onDismiss}));

describe('SearchProviderKeySheet', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows the active provider key and never the prior provider key after a switch', () => {
    getKeyMock.mockImplementation((id: string) =>
      id === 'tavily' ? 'TAVILY-KEY' : 'BRAVE-KEY',
    );

    const {getByTestId, rerender} = renderSheet('tavily');
    expect(getByTestId('search-provider-key-input').props.value).toBe(
      'TAVILY-KEY',
    );

    // Switch provider on the persistently-mounted sheet.
    rerender(sheet('brave'));

    // Controlled input reflects Brave's key, not the stale Tavily one.
    expect(getByTestId('search-provider-key-input').props.value).toBe(
      'BRAVE-KEY',
    );
  });

  it('masks, saves and clears a Linkup key', async () => {
    getKeyMock.mockReturnValue('');
    const onDismiss = jest.fn();
    const {getByTestId} = renderSheet('linkup', onDismiss);
    const input = getByTestId('search-provider-key-input');
    expect(input.props.secureTextEntry).toBe(true);

    fireEvent.changeText(input, ' lk-key ');
    fireEvent.press(getByTestId('search-provider-key-save-button'));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    expect(searchProviderStore.setKey).toHaveBeenCalledWith('linkup', 'lk-key');

    fireEvent.press(getByTestId('search-provider-key-clear-button'));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(2));
    expect(searchProviderStore.clearKey).toHaveBeenCalledWith('linkup');
  });

  describe('masking a revealed key again', () => {
    const {showKeyAccessibilityLabel, hideKeyAccessibilityLabel} =
      l10n.en.settings.internetSearch;

    const renderRevealed = () => {
      getKeyMock.mockImplementation((id: string) => `${id}-key`);
      const view = renderSheet('linkup');
      const expectKey = (value: string, masked: boolean) => {
        expect(view.getByTestId('search-provider-key-input').props).toEqual(
          expect.objectContaining({value, secureTextEntry: masked}),
        );
        expect(
          view.getByLabelText(
            masked ? showKeyAccessibilityLabel : hideKeyAccessibilityLabel,
          ),
        ).toBeTruthy();
      };
      expectKey('linkup-key', true);
      fireEvent.press(view.getByLabelText(showKeyAccessibilityLabel));
      expectKey('linkup-key', false);
      return {...view, expectKey};
    };

    it('happens when the sheet is closed and reopened', () => {
      const {rerender, queryByTestId, expectKey} = renderRevealed();

      rerender(sheet('linkup', {isVisible: false}));
      expect(queryByTestId('search-provider-key-input')).toBeNull();
      rerender(sheet('linkup'));

      expectKey('linkup-key', true);
    });

    it('happens when the provider changes while the sheet is open', () => {
      const {rerender, expectKey} = renderRevealed();

      rerender(sheet('brave'));
      expectKey('brave-key', true);
      rerender(sheet('linkup'));
      expectKey('linkup-key', true);
    });

    it('happens when the provider changes while the sheet is closed', () => {
      const {rerender, expectKey} = renderRevealed();

      rerender(sheet('linkup', {isVisible: false}));
      rerender(sheet('brave', {isVisible: false}));
      rerender(sheet('brave'));

      expectKey('brave-key', true);
    });
  });
});
