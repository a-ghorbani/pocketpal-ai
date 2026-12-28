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

const unescape = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&amp;/g, '&');

const splitDocument = (doc: string) => {
  const [, before, head = '', page, after] = doc.match(
    /^([^]*? (?=srcdoc|data-head))(?:data-head="([^"]*)" )?(?:srcdoc|data-page)="([^"]*)("[^]*)$/,
  )!;
  return {before, page: unescape(head) + unescape(page), after};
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
    ['inRow', ''],
    ['fullscreen', 'allow-scripts allow-forms allow-modals'],
  ] as const)(
    'renders html previews in an isolated frame (%s)',
    (view, flags) => {
      const {javaScriptEnabled, source} = renderViews(html)[view];
      const {before} = splitDocument(source.html);

      expect(javaScriptEnabled).toBe(true);
      expect(before).toContain(
        `content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval'; img-src data:; font-src data:" />`,
      );
      expect(before).toContain('html, body { margin: 0; height: 100%; }');
      expect(before).toContain(
        'iframe { display: block; border: 0; width: 100%; height: 100%; }',
      );
      expect(before.endsWith(`<iframe sandbox="${flags}" `)).toBe(true);
    },
  );

  describe('page shown in the chat', () => {
    const element = (tag: string, props: Record<string, any> = {}) => ({
      tag,
      attributes: [] as {localName: string; value: string}[],
      removeAttributeNode(node: object) {
        this.attributes = this.attributes.filter(x => x !== node);
      },
      ...props,
    });
    type Element = ReturnType<typeof element>;

    const tree = (elements: Element[], outerHTML = '<html></html>') => {
      const find = (selector: string) =>
        elements
          .filter(e => selector.split(',').includes(e.tag))
          .map(e =>
            Object.assign(e, {
              remove: () => elements.splice(elements.indexOf(e), 1),
            }),
          );
      return {
        elements,
        documentElement: {outerHTML},
        querySelectorAll: find,
        querySelector: (selector: string) => find(selector)[0] ?? null,
      };
    };

    const appBase = () => element('base');

    const show = (model: string, ...parsed: (object | Error)[]) => {
      const doc: string = renderViews(model).inRow.source.html;
      const [, head, page, script] = doc.match(
        / data-head="([^"]*)" data-page="([^"]*)"><\/iframe>\s*<script>([^]*)<\/script>/,
      )!;
      const texts: string[] = [];
      const framed: string[] = [];
      const frame = {
        dataset: {head: unescape(head), page: unescape(page)},
        set srcdoc(text: string) {
          framed.push(text);
          expect(texts).toHaveLength(2);
        },
      };
      class Parser {
        parseFromString(text: string) {
          const result = parsed[texts.push(text) - 1];
          if (result instanceof Error) {
            throw result;
          }
          return result;
        }
      }
      let error: unknown;
      try {
        // eslint-disable-next-line no-new-func
        new Function('DOMParser', 'document', script)(
          parsed.length > 0 ? Parser : undefined,
          {querySelector: () => frame},
        );
      } catch (e) {
        error = e;
      }
      return {doc, frame, texts, framed, error};
    };

    it('is only attribute text until it has been checked', () => {
      const {doc} = show('<p>unique</p>');
      expect(doc).not.toMatch(/ srcdoc="/);
      expect(doc.split('unique')).toHaveLength(2);
      expect(doc).toContain(' data-page="<p>unique</p>"');
    });

    it('frames exactly the text it checked', () => {
      const model = '<p title="a">&amp;</p>';
      const {frame, texts, framed, error} = show(
        model,
        tree([], '<html>cleaned</html>'),
        tree([appBase()]),
      );
      expect(error).toBeUndefined();
      expect(texts).toEqual([
        `<!DOCTYPE html>${model}`,
        `<!DOCTYPE html>${frame.dataset.head}<html>cleaned</html>`,
      ]);
      expect(framed).toEqual([texts[1]]);
      expect(frame.dataset.head).toMatch(
        /^<base href="about:srcdoc" target="_top" \/>/,
      );
    });

    it('drops outside references and link addresses, also in templates', () => {
      const attributes = () => [
        {localName: 'href', value: 'https://example.com/'},
        {localName: 'target', value: '_blank'},
        {localName: 'ping', value: 'https://example.com/'},
        {localName: 'class', value: 'x'},
      ];
      const link = element('a', {href: 'x', attributes: attributes()});
      const area = element('area', {href: 'x', attributes: attributes()});
      const svgLink = element('a', {href: {}, attributes: attributes()});
      const svgHashLink = element('a', {
        href: {},
        attributes: [{localName: 'href', value: '#'}],
      });
      const inner = tree([element('link'), element('p')]);
      const outer = tree([element('p'), element('template', {content: inner})]);
      const page = tree([
        ...['link', 'base', 'iframe', 'frame', 'object', 'embed'].map(tag =>
          element(tag),
        ),
        element('[srcdoc]'),
        element('[attributeName$=href]'),
        element('template', {content: outer}),
        link,
        area,
        svgLink,
        svgHashLink,
      ]);
      const {framed} = show('<p>Hi</p>', page, tree([appBase()]));

      expect(framed).toHaveLength(1);
      expect(page.elements.map(e => e.tag)).toEqual([
        'template',
        'a',
        'area',
        'a',
        'a',
      ]);
      expect(inner.elements.map(e => e.tag)).toEqual(['p']);
      const htmlLink = [
        {localName: 'href', value: '#'},
        {localName: 'class', value: 'x'},
      ];
      expect(link.attributes).toEqual(htmlLink);
      expect(area.attributes).toEqual(htmlLink);
      expect(svgLink.attributes).toEqual([{localName: 'class', value: 'x'}]);
      expect(svgHashLink.attributes).toEqual([]);
    });

    it.each([
      ['a link element', () => [element('link')]],
      ['a second base', () => [element('base')]],
      [
        'a link address',
        () => [
          element('a', {
            href: 'x',
            attributes: [{localName: 'href', value: 'https://example.com/'}],
          }),
        ],
      ],
      [
        'a link element in a template',
        () => [element('template', {content: tree([element('link')])})],
      ],
    ])('stays empty when the check finds %s', (_, leftover) => {
      const {texts, framed} = show(
        '<p>Hi</p>',
        tree([]),
        tree([appBase(), ...leftover()]),
      );
      expect(texts).toHaveLength(2);
      expect(framed).toEqual([]);
    });

    it.each([
      ['there is no parser', () => []],
      ['parsing fails', () => [new Error('parse')]],
      ['the check cannot parse', () => [tree([]), new Error('parse')]],
      [
        'the page cannot be written back',
        () => [
          {
            ...tree([]),
            get documentElement(): object {
              throw new Error('serialise');
            },
          },
        ],
      ],
    ])('stays empty when %s', (_, parsed) => {
      const {framed, error} = show('<p>Hi</p>', ...parsed());
      expect(error).toBeDefined();
      expect(framed).toEqual([]);
    });
  });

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
