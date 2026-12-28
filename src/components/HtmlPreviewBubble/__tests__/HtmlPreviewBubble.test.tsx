import React from 'react';
import Clipboard from '@react-native-clipboard/clipboard';

import {fireEvent, render} from '../../../../jest/test-utils';
import {HtmlPreviewBubble} from '../HtmlPreviewBubble';

const renderViews = (html: string) => {
  const {getByTestId, unmount} = render(<HtmlPreviewBubble html={html} />, {
    withNavigation: true,
  });
  fireEvent.press(getByTestId('html-preview-bubble-collapsed'));
  const views = {
    inRow: getByTestId('html-preview-webview').props,
    fullscreen: getByTestId('html-preview-modal-webview').props,
  };
  unmount();
  return views;
};

const splitDocument = (doc: string) => {
  const [, before, page, after] = doc.match(
    /^([\s\S]*? srcdoc=")([^"]*)("[\s\S]*)$/,
  )!;
  return {
    before,
    page: page.replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
    after,
  };
};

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

  it.each([
    ['a fragment', '<p>Hi</p>'],
    ['no head', '<!doctype html><html><body><header>Hi</header></body></html>'],
    [
      'a commented-out head',
      '<!doctype html><html><!-- <head></head> --><head></head><body></body></html>',
    ],
    [
      'content before head',
      '<!doctype html><html><p>Hi</p><head></head><body></body></html>',
    ],
    ['quotes and tags', '<p title="a">"></iframe><p>Hi</p>'],
    ['entities', '<p>&quot;&amp;quot;&lt;</p>'],
  ])('keeps a page with %s inside the frame, after the CSP', (_, model) => {
    const views = renderViews(model);
    const reference = renderViews(html);

    for (const view of ['inRow', 'fullscreen'] as const) {
      const {before, page, after} = splitDocument(views[view].source.html);
      const expected = splitDocument(reference[view].source.html);

      expect(before).toBe(expected.before);
      expect(after).toBe(expected.after);
      expect(before).toMatch(
        /^<!DOCTYPE html>\s*<html>\s*<head>\s*<meta charset="utf-8" \/>\s*<meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
      );
      expect(page.startsWith('<base target="_top" />')).toBe(true);
      expect(page.endsWith(model)).toBe(true);
    }
  });

  it.each([
    ['<p>Hi</p>', true],
    ['<header>Hi</header>', true],
    ['<!doctype html><body><p>Hi</p></body>', true],
    ['<!DOCTYPE html>\n<title>Hi</title><p>Hi</p>', true],
    ['\n<!DOCTYPE html>\n<html></html>', false],
    ['<!doctype html><head></head><p>Hi</p>', false],
    ['<html lang="en"></html>', false],
  ])('gives %j the default text styles: %s', (model, styled) => {
    const {page} = splitDocument(renderViews(model).inRow.source.html);
    expect(page.includes('font-family')).toBe(styled);
  });

  it.each([
    ['inRow', false, ''],
    ['fullscreen', true, 'allow-scripts allow-forms allow-modals'],
  ] as const)(
    'renders html previews in an isolated frame (%s)',
    (view, scripts, flags) => {
      const {javaScriptEnabled, source} = renderViews(html)[view];
      const {before} = splitDocument(source.html);

      expect(javaScriptEnabled).toBe(scripts);
      expect(before).toContain(
        `content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval'; img-src data:; font-src data:" />`,
      );
      expect(before).toContain('html, body { margin: 0; height: 100%; }');
      expect(before).toContain(
        'iframe { display: block; border: 0; width: 100%; height: 100%; }',
      );
      expect(before.endsWith(`<iframe sandbox="${flags}" srcdoc="`)).toBe(true);
    },
  );

  it.each(['inRow', 'fullscreen'] as const)(
    'loads only the preview itself, and opens no other address (%s)',
    view => {
      const props = renderViews(html)[view];
      const allows = (url: string) => props.onShouldStartLoadWithRequest({url});

      expect(props.originWhitelist).toEqual(['*']);
      expect(props.allowsLinkPreview).toBe(false);
      expect(props.source.baseUrl).toBe('about:blank');
      expect(allows('about:blank')).toBe(true);
      expect(allows('about:srcdoc')).toBe(true);
      for (const url of [
        'https://example.com/',
        'about:blank?x',
        'about:srcdoc/x',
        'data:text/html,x',
        'tel:123',
      ]) {
        expect(allows(url)).toBe(false);
      }
    },
  );

  describe('section links in a page', () => {
    const follow = (href: string, targets = {}, defaultPrevented = false) => {
      const {page} = splitDocument(renderViews(html).fullscreen.source.html);
      const script = page.match(/<script>([^]*?)<\/script>/)![1];
      const {ids = {}, names = {}} = targets as Record<string, any>;
      const location = {hash: ''};
      const scrollTo = jest.fn();
      const preventDefault = jest.fn();
      let click: (event: object) => void = () => {};
      // eslint-disable-next-line no-new-func
      new Function(
        'addEventListener',
        'document',
        'location',
        'scrollTo',
        script,
      )(
        (_: string, listener: typeof click) => (click = listener),
        {
          getElementById: (id: string) => ids[id] ?? null,
          getElementsByName: (name: string) => names[name] ?? [],
        },
        location,
        scrollTo,
      );
      const link = {
        getAttribute: (name: string) => (name === 'href' ? href : null),
      };
      click({
        defaultPrevented,
        preventDefault,
        target: {closest: () => (href.startsWith('#') ? link : null)},
      });
      return {hash: location.hash, scrollTo, preventDefault};
    };

    it.each([
      ['an id', '#a', 'ids', 'a'],
      ['an encoded id', '#a%20b', 'ids', 'a b'],
      ['an id with a bare percent sign', '#50%', 'ids', '50%'],
      ['a name', '#n', 'names', 'n'],
    ])('sets the hash and scrolls to %s', (_, href, kind, key) => {
      const element = {scrollIntoView: jest.fn()};
      const {hash} = follow(href, {
        [kind]: {[key]: kind === 'names' ? [element] : element},
      });
      expect(hash).toBe(href);
      expect(element.scrollIntoView).toHaveBeenCalledTimes(1);
    });

    it('sets the hash without scrolling when the page has no such section', () => {
      const {hash, scrollTo} = follow('#/two');
      expect(hash).toBe('#/two');
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it.each(['#', '#top'])('scrolls to the top for %s', href => {
      expect(follow(href).scrollTo).toHaveBeenCalledWith(0, 0);
    });

    it('leaves other links and handled clicks alone', () => {
      expect(
        follow('https://example.com/').preventDefault,
      ).not.toHaveBeenCalled();
      expect(follow('#a', {}, true).hash).toBe('');
    });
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
