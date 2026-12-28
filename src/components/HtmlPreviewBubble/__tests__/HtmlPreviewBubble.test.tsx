import React from 'react';
import Clipboard from '@react-native-clipboard/clipboard';

import {fireEvent, render} from '../../../../jest/test-utils';
import {HtmlPreviewBubble, wrapDocument} from '../HtmlPreviewBubble';

describe('HtmlPreviewBubble', () => {
  const html = '<p>hello</p>';

  it('renders the collapsed bubble with the provided title', () => {
    const {getByText, getByTestId} = render(
      <HtmlPreviewBubble html={html} title="My Preview" />,
      {withNavigation: true},
    );
    expect(getByTestId('html-preview-bubble')).toBeTruthy();
    expect(getByTestId('html-preview-bubble-collapsed')).toBeTruthy();
    expect(getByText('My Preview')).toBeTruthy();
  });

  it('falls back to "Preview" when title is missing or empty', () => {
    const {getByText, rerender} = render(<HtmlPreviewBubble html={html} />, {
      withNavigation: true,
    });
    expect(getByText('Preview')).toBeTruthy();

    rerender(<HtmlPreviewBubble html={html} title="" />);
    expect(getByText('Preview')).toBeTruthy();
  });

  it('wraps html inside a full document with CSP meta tag and JS disabled in the in-row preview', () => {
    const {getByTestId} = render(
      <HtmlPreviewBubble html={html} title="CSP Test" />,
      {withNavigation: true},
    );
    const webview = getByTestId('html-preview-webview');
    // The mock WebView (see __mocks__/external/react-native-webview.ts) forwards
    // all props onto the underlying View, so we can inspect them directly.
    const source = webview.props.source;
    expect(source.baseUrl).toBe('about:blank');
    expect(typeof source.html).toBe('string');
    expect(source.html).toContain('http-equiv="Content-Security-Policy"');
    expect(source.html).toContain("default-src 'none'");
    expect(source.html).toContain('img-src data:');
    expect(source.html).toContain(html);
    // In-row preview is intentionally JS-disabled so chat history
    // scrolling cannot trigger model-generated CPU-pinning JS.
    expect(webview.props.javaScriptEnabled).toBe(false);
    expect(webview.props.originWhitelist).toEqual(['about:blank']);
    // Initial about:blank load is allowed; any other navigation is blocked.
    expect(
      webview.props.onShouldStartLoadWithRequest({url: 'about:blank'}),
    ).toBe(true);
    expect(
      webview.props.onShouldStartLoadWithRequest({url: 'https://evil.com'}),
    ).toBe(false);
  });

  it('opens the fullscreen modal on press and closes it via the close button', () => {
    // In the jest RN mock, <Modal> renders its children only while visible.
    const {getByTestId, queryByTestId} = render(
      <HtmlPreviewBubble html={html} title="Modal Test" />,
      {withNavigation: true},
    );

    // Modal content is not visible initially.
    expect(queryByTestId('html-preview-modal-close')).toBeNull();
    expect(queryByTestId('html-preview-modal-webview')).toBeNull();

    fireEvent.press(getByTestId('html-preview-bubble-collapsed'));

    const closeBtn = getByTestId('html-preview-modal-close');
    expect(closeBtn).toBeTruthy();
    const modalWebView = getByTestId('html-preview-modal-webview');
    expect(modalWebView.props.javaScriptEnabled).toBe(true);
    expect(modalWebView.props.source.baseUrl).toBe('about:blank');

    fireEvent.press(closeBtn);
    expect(queryByTestId('html-preview-modal-close')).toBeNull();
  });

  it('copies the raw HTML (not the wrapped document) on copy press', () => {
    const setStringSpy = jest.spyOn(Clipboard, 'setString');
    const {getByTestId} = render(
      <HtmlPreviewBubble html={html} title="Copy Test" />,
      {withNavigation: true},
    );

    // Collapsed-header copy button
    fireEvent.press(getByTestId('html-preview-copy'));
    expect(setStringSpy).toHaveBeenLastCalledWith(html);

    // Fullscreen-modal copy button copies the same raw html
    fireEvent.press(getByTestId('html-preview-bubble-collapsed'));
    fireEvent.press(getByTestId('html-preview-modal-copy'));
    expect(setStringSpy).toHaveBeenLastCalledWith(html);
    expect(setStringSpy).toHaveBeenCalledTimes(2);

    setStringSpy.mockRestore();
  });

  it('toggles between rendered preview and raw HTML code', () => {
    const {getByTestId, queryByTestId} = render(
      <HtmlPreviewBubble html={html} title="Toggle Test" />,
      {withNavigation: true},
    );

    // Preview is shown by default.
    expect(getByTestId('html-preview-webview')).toBeTruthy();
    expect(queryByTestId('html-preview-code')).toBeNull();

    fireEvent.press(getByTestId('html-preview-toggle-code'));

    expect(getByTestId('html-preview-code')).toBeTruthy();
    expect(queryByTestId('html-preview-webview')).toBeNull();

    fireEvent.press(getByTestId('html-preview-toggle-code'));

    expect(getByTestId('html-preview-webview')).toBeTruthy();
    expect(queryByTestId('html-preview-code')).toBeNull();
  });
});

describe('wrapDocument CSP injection', () => {
  const CSP_META = 'http-equiv="Content-Security-Policy"';

  it('injects CSP immediately inside an existing real <head> element', () => {
    const doc =
      '<!DOCTYPE html><html><head><title>App</title></head><body><p>Hi</p></body></html>';
    const wrapped = wrapDocument(doc);
    const headIdx = wrapped.indexOf('<head>');
    const cspIdx = wrapped.indexOf(CSP_META);
    const titleIdx = wrapped.indexOf('<title>');

    expect(headIdx).toBeGreaterThan(-1);
    expect(cspIdx).toBeGreaterThan(headIdx);
    expect(cspIdx).toBeLessThan(titleIdx);
  });

  it('does not confuse <header> with <head>', () => {
    const doc =
      '<!DOCTYPE html><html><body><header>Title</header><img src="https://evil.com/leak"></body></html>';
    const wrapped = wrapDocument(doc);
    const cspIdx = wrapped.indexOf(CSP_META);
    const bodyIdx = wrapped.indexOf('<body>');
    const headerIdx = wrapped.indexOf('<header>');

    expect(cspIdx).toBeGreaterThan(-1);
    expect(cspIdx).toBeLessThan(bodyIdx);
    expect(cspIdx).toBeLessThan(headerIdx);
    expect(wrapped.slice(0, bodyIdx)).toContain('<head>');
  });

  it('does not inject CSP inside an HTML comment containing <head>', () => {
    const beforeHtml =
      '<!DOCTYPE html><!-- <head> --><html><body><img src="https://evil.com/leak"></body></html>';
    const wrappedBefore = wrapDocument(beforeHtml);
    expect(wrappedBefore.indexOf(CSP_META)).toBeGreaterThan(
      wrappedBefore.indexOf('<html>'),
    );
    expect(wrappedBefore.indexOf(CSP_META)).toBeLessThan(
      wrappedBefore.indexOf('<body>'),
    );
    expect(wrappedBefore).toContain('<!-- <head> -->');

    const insideHtml =
      '<!DOCTYPE html><html><!-- <head> --><body><img src="https://evil.com/leak"></body></html>';
    const wrappedInside = wrapDocument(insideHtml);
    expect(wrappedInside.indexOf(CSP_META)).toBeGreaterThan(
      wrappedInside.indexOf('<html>'),
    );
    expect(wrappedInside.indexOf(CSP_META)).toBeLessThan(
      wrappedInside.indexOf('<!-- <head> -->'),
    );
  });

  it('does not inject CSP inside <script> strings or attribute values containing <head>', () => {
    const doc =
      '<!DOCTYPE html><html data-a=">"><body><script>const s = "<head>";</script></body></html>';
    const wrapped = wrapDocument(doc);
    const htmlEnd =
      wrapped.indexOf('<html data-a=">">') + '<html data-a=">">'.length;
    const cspIdx = wrapped.indexOf(CSP_META);
    const bodyIdx = wrapped.indexOf('<body>');

    expect(cspIdx).toBeGreaterThanOrEqual(htmlEnd);
    expect(cspIdx).toBeLessThan(bodyIdx);
  });

  it('handles quoted > characters inside a real <head> opening tag', () => {
    const doc =
      '<!DOCTYPE html><html><head data-x=">"><title>T</title></head><body>ok</body></html>';
    const wrapped = wrapDocument(doc);
    const headEnd =
      wrapped.indexOf('<head data-x=">">') + '<head data-x=">">'.length;
    const cspIdx = wrapped.indexOf(CSP_META);
    const titleIdx = wrapped.indexOf('<title>');

    expect(cspIdx).toBeGreaterThanOrEqual(headEnd);
    expect(cspIdx).toBeLessThan(titleIdx);
  });

  it('wraps safely when an unclosed comment precedes or follows <html>', () => {
    const unclosedAfterHtml = '<!DOCTYPE html><html><!-- <head>';
    const wrapped = wrapDocument(unclosedAfterHtml);
    expect(wrapped.indexOf(CSP_META)).toBeGreaterThan(
      wrapped.indexOf('<html>'),
    );
    expect(wrapped.indexOf(CSP_META)).toBeLessThan(wrapped.indexOf('<!--'));
  });
});
