import React from 'react';
import {Platform} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';

import {fireEvent, render} from '../../../../jest/test-utils';
import {HtmlPreviewBubble} from '../HtmlPreviewBubble';

let platform: {restore: () => void} | undefined;
afterEach(() => platform?.restore());

// The platform stays set, so that a handler called later still sees it.
const renderViews = (html: string, os: 'android' | 'ios' = 'android') => {
  platform = jest.replaceProperty(Platform, 'OS', os);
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
    ['replacement patterns', "<p>$& $` $' $1</p>"],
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
      expect(before).toContain(
        '<meta name="viewport" content="width=device-width, initial-scale=1" />',
      );
      expect(
        page.startsWith('<base href="about:srcdoc" target="_top" />'),
      ).toBe(true);
      expect(page).toContain('<style data-preview-override>');
      expect(page.endsWith(model)).toBe(true);
    }
  });

  it.each([
    ['<p>Hi</p>', true],
    ['<header>Hi</header>', true],
    ['<!doctype html><body><p>Hi</p></body>', true],
    ['<!doctype html><header>Hi</header>', true],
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

  it('shows a page in iOS fullscreen without a frame, after the CSP', () => {
    const start = renderViews('', 'ios').fullscreen;
    expect(start.javaScriptEnabled).toBe(true);
    expect(start.source.html).toMatch(
      /^<!DOCTYPE html>\s*<html>\s*<head>\s*<meta charset="utf-8" \/>\s*<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval'; img-src data:; font-src data:; form-action 'none'" \/>/,
    );
    expect(start.source.html).toContain('<style data-preview-override>');
    expect(start.source.html).toContain('font-family');
    expect(start.source.html).not.toMatch(/<iframe|<base|<script/);

    for (const page of [
      '<header>Hi</header>',
      '--></style></title></script></head></html><meta http-equiv="Content-Security-Policy" content="default-src *">',
      '<p title="a">&amp;$& $` $\' $1</p>',
    ]) {
      expect(renderViews(page, 'ios').fullscreen.source.html).toBe(
        start.source.html + page,
      );
    }
    const fullPage = '<!doctype html><html><head></head></html>';
    const doc = renderViews(fullPage, 'ios').fullscreen.source.html;
    expect(doc.endsWith(`</style>${fullPage}`)).toBe(true);
    expect(doc).not.toContain('font-family');
  });

  const draw = '<script>document.body.append("Hi")</script>';
  it.each([
    ['a script', draw, true],
    ['a style, then a script', `<style>p{}</style>${draw}`, true],
    ['a title, then a script', `<title>Hi</title>${draw}`, true],
    ['content, then a script', `<p>Hi</p>${draw}`, true],
    ['a body tag', `<body class="a">${draw}</body>`, true],
    ['a comment', `<!-- <html><head> -->${draw}`, true],
    ['only a doctype', `<!doctype html><title>Hi</title>${draw}`, true],
    ['an unclosed tag', '<div title="a', true],
    ['an unclosed style', '<style>p{}', true],
    [
      'a full document',
      `<!doctype html><html><head></head><body>${draw}</body></html>`,
      false,
    ],
    [
      'a document without a doctype',
      `<html><body>${draw}</body></html>`,
      false,
    ],
    ['a document without html', `<!doctype html><head></head>${draw}`, false],
  ])(
    'puts the CSP first, and only a fragment in the body: %s',
    (_, model, fragment) => {
      for (const os of ['android', 'ios'] as const) {
        const views = renderViews(model, os);
        for (const view of ['inRow', 'fullscreen'] as const) {
          const doc: string = views[view].source.html;
          const {before, page} =
            view === 'fullscreen' && os === 'ios'
              ? {before: '', page: doc}
              : splitDocument(doc);
          expect(page.endsWith(model)).toBe(true);
          const start = before + page.slice(0, -model.length);

          expect(start).toMatch(
            /^<!DOCTYPE html>\s*<html>\s*<head>\s*<meta charset="utf-8" \/>\s*<meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
          );
          expect(start.endsWith('</style></head><body>')).toBe(fragment);
          expect(start.endsWith('</style>')).toBe(!fragment);
        }
      }
    },
  );

  it('keeps the frame everywhere but in iOS fullscreen', () => {
    const android = renderViews(html, 'android');
    const ios = renderViews(html, 'ios');
    expect(ios.inRow.source).toEqual(android.inRow.source);
    expect(android.inRow.source.html).toContain('<iframe sandbox="" ');
    expect(android.fullscreen.source.html).toContain(
      '<iframe sandbox="allow-scripts allow-forms allow-modals" ',
    );
    expect(ios.fullscreen.source.html).not.toContain('<iframe');
  });

  it.each([
    ['inRow', 'android'],
    ['inRow', 'ios'],
    ['fullscreen', 'android'],
    ['fullscreen', 'ios'],
  ] as const)(
    'loads only the preview itself, and opens no other address (%s, %s)',
    (view, os) => {
      const props = renderViews(html, os)[view];
      const answers = (url: string) =>
        [
          {navigationType: 'click', isTopFrame: false},
          {navigationType: 'other', isTopFrame: true},
        ].map(request =>
          props.onShouldStartLoadWithRequest({
            url,
            mainDocumentURL: url,
            ...request,
          }),
        );

      expect(props.originWhitelist).toEqual(['*']);
      expect(props.allowsLinkPreview).toBe(false);
      expect(props.source.baseUrl).toBe('about:blank');
      expect(props.onMessage).toBeUndefined();
      expect(props.injectedJavaScript).toBeUndefined();
      expect(props.injectedJavaScriptBeforeContentLoaded).toBeUndefined();
      expect(answers('about:blank')).toEqual([true, true]);
      expect(answers('about:srcdoc')).toEqual([true, true]);
      for (const url of [
        'https://example.com/',
        'http://example.com/',
        'HTTPS://EXAMPLE.COM/',
        ' https://example.com/',
        'https://example.com/about:blank',
        'https://example.com/#about:blank',
        '//example.com/',
        'about:blank?x',
        'about:blank#x',
        'about:blank/x',
        'about:blank ',
        '\nabout:blank',
        'ABOUT:BLANK',
        'about:srcdoc?x',
        'about:srcdoc#x',
        'about:srcdoc/x',
        'data:text/html,x',
        'blob:null/x',
        'file:///x',
        // eslint-disable-next-line no-script-url
        'javascript:x',
        'intent://x#Intent;end',
        'pocketpal://x',
        'mailto:x@example.com',
        'tel:123',
        '',
      ]) {
        expect(answers(url)).toEqual([false, false]);
      }
    },
  );

  /* eslint-disable no-script-url */
  describe('links in a page', () => {
    const tap = (
      attributes: Record<string, string>,
      {tag = 'a', defaultPrevented = false} = {},
    ) => {
      const {page} = splitDocument(renderViews(html).fullscreen.source.html);
      const script = page.match(/<script>([^]*?)<\/script>/)![1];
      const listeners: Record<string, (event: object) => void> = {};
      const later: string[] = [];
      // eslint-disable-next-line no-new-func
      new Function('addEventListener', 'setTimeout', script)(
        (type: string, listener: (event: object) => void) => {
          listeners[type] = listener;
        },
        (code: string) => later.push(code),
      );
      const link = {
        getAttribute: (name: string) => attributes[name] ?? null,
        setAttribute: (name: string, value: string) => {
          attributes[name] = value;
        },
      };
      const preventDefault = jest.fn();
      listeners.click?.({
        defaultPrevented,
        preventDefault,
        target: {
          closest: (selector: string) =>
            selector.split(',').includes(tag) ? link : null,
        },
      });
      return {
        target: attributes.target,
        cancelled: preventDefault.mock.calls.length > 0,
        later,
      };
    };

    it.each([
      ['#a', {href: '#a'}, 'a'],
      ['#', {href: '#'}, 'a'],
      ['an SVG #a', {'xlink:href': '#a'}, 'a'],
      ['an image map #a', {href: '#a'}, 'area'],
    ])('stay in the page for %s', (_, attributes, tag) => {
      expect(tap({...attributes}, {tag})).toEqual({
        target: '_self',
        cancelled: false,
        later: [],
      });
    });

    it.each([
      ['javascript:go()', 'go()'],
      ['JavaScript:go()', 'go()'],
      ['javascript:var%20x=7%4', 'var x=7%4'],
    ])('run %s once, after the click', (href, code) => {
      expect(tap({href})).toEqual({
        target: undefined,
        cancelled: true,
        later: [code],
      });
    });

    it.each([
      ['a web link', {href: 'https://example.com/#a'}, false],
      ['a link without an address', {}, false],
      ['a # link the page handled', {href: '#a'}, true],
      ['a script link the page cancelled', {href: 'javascript:go()'}, true],
    ])('leave %s alone', (_, attributes, defaultPrevented) => {
      expect(tap({...attributes}, {defaultPrevented})).toEqual({
        target: undefined,
        cancelled: false,
        later: [],
      });
    });

    it('ignore a tap outside a link', () => {
      expect(tap({href: '#a'}, {tag: 'p'}).target).toBeUndefined();
    });
  });
  /* eslint-enable no-script-url */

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
