import React from 'react';
import {Alert, Linking, Platform} from 'react-native';

import {render, fireEvent, waitFor} from '../../../../../jest/test-utils';

import {GetHelpLink} from '../GetHelpLink';

const openURL = () => jest.spyOn(Linking, 'openURL');

const pressAndReadMail = async (supportCodes: string[]) => {
  const spy = openURL().mockResolvedValue(undefined);
  const {getByTestId} = render(
    <GetHelpLink supportCodes={supportCodes} testID="get-help" />,
  );
  fireEvent.press(getByTestId('get-help'));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  const url = spy.mock.calls[0][0];
  const [address, query] = url.split('?');
  const params = Object.fromEntries(
    query.split('&').map(pair => {
      const [key, value] = pair.split('=');
      return [key, decodeURIComponent(value)];
    }),
  );
  return {address, subject: params.subject, body: params.body, keys: params};
};

describe('GetHelpLink', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    (Platform as any).OS = originalOS;
    jest.restoreAllMocks();
  });

  it('shows Get help', () => {
    const {getByTestId} = render(
      <GetHelpLink supportCodes={[]} testID="get-help" />,
    );
    expect(getByTestId('get-help')).toHaveTextContent('Get help');
  });

  it('opens an email to support with the support code, app version and platform', async () => {
    (Platform as any).OS = 'android';
    const mail = await pressAndReadMail(['SUP-7']);

    expect(mail.address).toBe('mailto:info@llm-ventures.com');
    expect(Object.keys(mail.keys)).toEqual(['subject', 'body']);
    expect(mail.subject).toBe('PocketPal purchase help');
    expect(mail.body).toBe(
      '\n\nSupport code: SUP-7\nApp version: 1.0.0 (1)\nPlatform: Android',
    );
  });

  it('names iOS as the platform on iOS', async () => {
    (Platform as any).OS = 'ios';
    const mail = await pressAndReadMail(['SUP-7']);
    expect(mail.body).toContain('Platform: iOS');
    expect(mail.body).not.toContain('Android');
  });

  it('lists every support code it is given', async () => {
    const mail = await pressAndReadMail(['SUP-1', 'SUP-2']);
    expect(mail.body).toContain('Support code: SUP-1\nSupport code: SUP-2\n');
  });

  it('sends only the app version and platform without a support code', async () => {
    (Platform as any).OS = 'android';
    const mail = await pressAndReadMail([]);
    expect(mail.body).toBe('\n\nApp version: 1.0.0 (1)\nPlatform: Android');
  });

  it('encodes the support code so it cannot add mail fields', async () => {
    const mail = await pressAndReadMail(['A&cc=x@y.z']);
    expect(Object.keys(mail.keys)).toEqual(['subject', 'body']);
    expect(mail.body).toContain('Support code: A&cc=x@y.z');
  });

  it('percent-encodes the subject and body', async () => {
    const spy = openURL().mockResolvedValue(undefined);
    const {getByTestId} = render(
      <GetHelpLink supportCodes={['SUP-7']} testID="get-help" />,
    );
    fireEvent.press(getByTestId('get-help'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy.mock.calls[0][0]).not.toMatch(/\s/);
  });

  it('shows the support address when no email app opens', async () => {
    openURL().mockRejectedValue(new Error('No Activity found'));
    const alert = jest.spyOn(Alert, 'alert');
    const {getByTestId} = render(
      <GetHelpLink supportCodes={['SUP-7']} testID="get-help" />,
    );

    fireEvent.press(getByTestId('get-help'));

    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        'Get help',
        "Couldn't open an email app. Write to us at info@llm-ventures.com.",
      ),
    );
  });
});
