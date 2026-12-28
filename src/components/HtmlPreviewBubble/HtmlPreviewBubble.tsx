import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {Modal, ScrollView, Text, TouchableOpacity, View} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {WebView} from 'react-native-webview';
import {useIsFocused} from '@react-navigation/native';
import Clipboard from '@react-native-clipboard/clipboard';
import ReactNativeHapticFeedback from 'react-native-haptic-feedback';
import CodeHighlighter from 'react-native-code-highlighter';
import {atomOneDark} from 'react-syntax-highlighter/dist/esm/styles/hljs';

import {
  BrowserIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  ExpandIcon,
} from '../../assets/icons';
import {useTheme} from '../../hooks';
import {L10nContext} from '../../utils';

import {codeHighlighterPreOverride, createStyles} from './styles';

const hapticOptions = {
  enableVibrateFallback: true,
  ignoreAndroidSystemSettings: false,
};

interface HtmlPreviewBubbleProps {
  html: string;
  title?: string;
}

// 'unsafe-inline' and 'unsafe-eval' let interactive pages and games run.
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval'; img-src data:; font-src data:";

// The base makes `#x` mean this page, and keeps any other tapped link from
// replacing it. That also stops `#` and `javascript:` links, so the script
// sends the first to the page itself and runs the second.
const PAGE_HEAD = `<base href="about:srcdoc" target="_top" />
<script>
addEventListener('click', e => {
  const a = e.target.closest && e.target.closest('a,area');
  if (!a || e.defaultPrevented) return;
  const url = a.getAttribute('href') || a.getAttribute('xlink:href') || '';
  if (url[0] == '#') a.setAttribute('target', '_self');
  if (/^javascript:/i.test(url)) {
    e.preventDefault();
    setTimeout(unescape(url.slice(11)));
  }
});
</script>
<style data-preview-override>
  /* Override common desktop-first CSS that breaks in a small preview
     viewport. Models often set body { height: 100vh } + flex-centering,
     which pushes content off-screen when intrinsic content height exceeds
     the bubble height. Force body to grow with content instead. */
  html, body { height: auto !important; min-height: 100% !important; }
  /* Constrain content to the viewport width. Models often emit fixed
     pixel widths (e.g. 1024px containers, full-bleed images, wide
     tables) that would otherwise overflow horizontally inside the
     chat bubble — and horizontal scroll in a chat row reads as broken.
     Cap top-level children and common wide elements; let tables/pre
     scroll internally so their content is still reachable. */
  body > * { max-width: 100vw; box-sizing: border-box; }
  img, video, iframe, svg, canvas { max-width: 100%; height: auto; }
  table, pre, code { max-width: 100%; overflow-x: auto; }
</style>`;

const FRAGMENT_STYLES = `<style>
  html, body { margin: 0; padding: 12px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
  @media (prefers-color-scheme: dark) {
    html, body { background: #1c1c1e; color: #f5f5f7; }
    a { color: #4ea3ff; }
  }
</style>`;

// Runs in the outer document only: the page's own frame never gets scripts in
// the chat. The text that is checked is the text that is framed. Anything that
// throws, or is left after the second pass, leaves the frame empty. No `<link`
// may stand in that text, parsed or not.
const IN_ROW_CLEANER = `<script>{
const parse = text => new DOMParser().parseFromString(text, 'text/html');
const clean = root => {
  let found = 0;
  root.querySelectorAll('template').forEach(t => { found += clean(t.content); });
  root
    .querySelectorAll('link,base,iframe,frame,object,embed,[srcdoc],[attributeName$=href]')
    .forEach(e => { found++; e.remove(); });
  root.querySelectorAll('a,area').forEach(e => [...e.attributes].forEach(x => {
    const isHref = x.localName == 'href';
    if (/^(ping|target)$/.test(x.localName) || isHref && x.value[0] != '#') {
      found++;
      // SVG links ignore the base target, so they lose the address.
      isHref && typeof e.href == 'string' ? x.value = '#' : e.removeAttributeNode(x);
    }
  }));
  return found;
};
const doctype = '<!DOCTYPE html>', frame = document.querySelector('iframe');
const page = parse(doctype + frame.dataset.page);
clean(page);
const text = (doctype + frame.dataset.head + page.documentElement.outerHTML)
  .replace(/<link/gi, '&lt;link');
const check = parse(text);
const appBase = check.querySelector('base');
appBase.remove();
if (!clean(check)) frame.srcdoc = text;
}</script>`;

const escapeAttribute = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const pageHead = (html: string) =>
  /^\s*(<html|<!doctype\s[^]*<(html|head))[\s>]/i.test(html)
    ? PAGE_HEAD
    : PAGE_HEAD + FRAGMENT_STYLES;

/**
 * The app owns the outer document, CSP first. Model HTML goes, escaped, into an
 * attribute of a sandboxed frame that inherits the CSP. Never insert into model
 * markup by searching it: the model controls where a match lands.
 */
const wrapDocument = (body: string) => `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${CSP}" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  html, body { margin: 0; height: 100%; }
  iframe { display: block; border: 0; width: 100%; height: 100%; }
</style>
</head>
<body>
${body}
</body>
</html>`;

const wrapInRow = (html: string) =>
  wrapDocument(
    `<iframe sandbox="" data-head="${escapeAttribute(pageHead(html))}" data-page="${escapeAttribute(html)}"></iframe>\n${IN_ROW_CLEANER}`,
  );

// allow-forms only lets a page's submit handler run.
const wrapFullscreen = (html: string) =>
  wrapDocument(
    `<iframe sandbox="allow-scripts allow-forms allow-modals" srcdoc="${escapeAttribute(pageHead(html) + html)}"></iframe>`,
  );

const navigationProps = {
  // react-native-webview passes a URL outside this list to Linking.openURL, so
  // the list takes all; the sandbox and the handler refuse.
  originWhitelist: ['*'],
  onShouldStartLoadWithRequest: ({url}: {url: string}) =>
    url === 'about:blank' || url === 'about:srcdoc',
  // The iOS long-press preview loads the linked page.
  allowsLinkPreview: false,
};

export const HtmlPreviewBubble: React.FC<HtmlPreviewBubbleProps> = ({
  html,
  title,
}) => {
  const theme = useTheme();
  const l10n = useContext(L10nContext);
  const isFocused = useIsFocused();
  const [fullscreen, setFullscreen] = useState(false);
  const [showCode, setShowCode] = useState(false);

  // Auto-dismiss the JS-enabled fullscreen modal when the user navigates
  // away from the chat screen so model-generated JS cannot keep running
  // off-screen.
  useEffect(() => {
    if (!isFocused && fullscreen) {
      setFullscreen(false);
    }
  }, [isFocused, fullscreen]);

  const styles = useMemo(
    () =>
      createStyles({
        background: theme.colors.surface,
        border: theme.colors.outline,
        text: theme.colors.onSurface,
        headerBg: theme.colors.surfaceVariant,
        modalOverlay: theme.colors.background,
      }),
    [theme],
  );

  const inRowHtml = useMemo(() => wrapInRow(html), [html]);
  const fullscreenHtml = useMemo(() => wrapFullscreen(html), [html]);
  const displayTitle =
    title && title.length > 0 ? title : l10n.htmlPreview.defaultTitle;

  const copyHtml = useCallback(() => {
    ReactNativeHapticFeedback.trigger('impactLight', hapticOptions);
    Clipboard.setString(html);
  }, [html]);

  return (
    <View testID="html-preview-bubble">
      <View style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {displayTitle}
          </Text>
          <TouchableOpacity
            onPress={() => setShowCode(s => !s)}
            accessibilityRole="button"
            accessibilityLabel={
              showCode
                ? l10n.htmlPreview.showPreview
                : l10n.htmlPreview.showCode
            }
            testID="html-preview-toggle-code"
            hitSlop={8}
            style={styles.headerButton}>
            {showCode ? (
              <BrowserIcon
                stroke={theme.colors.onSurfaceVariant}
                width={18}
                height={18}
              />
            ) : (
              <CodeIcon
                stroke={theme.colors.onSurfaceVariant}
                width={18}
                height={18}
              />
            )}
          </TouchableOpacity>
          <TouchableOpacity
            onPress={copyHtml}
            accessibilityRole="button"
            accessibilityLabel={l10n.htmlPreview.copyHtml}
            testID="html-preview-copy"
            hitSlop={8}
            style={styles.headerButton}>
            <CopyIcon
              stroke={theme.colors.onSurfaceVariant}
              width={18}
              height={18}
            />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setFullscreen(true)}
            accessibilityRole="button"
            accessibilityLabel={l10n.htmlPreview.openFullscreen.replace(
              '{{title}}',
              displayTitle,
            )}
            testID="html-preview-bubble-collapsed"
            hitSlop={8}
            style={styles.headerButton}>
            <ExpandIcon
              stroke={theme.colors.onSurfaceVariant}
              width={18}
              height={18}
            />
          </TouchableOpacity>
        </View>
        {showCode ? (
          <ScrollView
            style={[styles.collapsedWebView, styles.codeSurface]}
            testID="html-preview-code">
            <CodeHighlighter
              hljsStyle={atomOneDark}
              language="html"
              textStyle={styles.codeText}
              scrollViewProps={{
                style: styles.codeInnerScroll,
                contentContainerStyle: styles.codeContent,
              }}
              customStyle={codeHighlighterPreOverride}>
              {html}
            </CodeHighlighter>
          </ScrollView>
        ) : (
          <WebView
            source={{html: inRowHtml, baseUrl: 'about:blank'}}
            // For IN_ROW_CLEANER only. The page's own scripts stay off, so they
            // cannot pin the CPU while the chat scrolls.
            javaScriptEnabled={true}
            {...navigationProps}
            scrollEnabled={true}
            style={styles.collapsedWebView}
            testID="html-preview-webview"
          />
        )}
      </View>

      <Modal
        visible={fullscreen}
        animationType="slide"
        onRequestClose={() => setFullscreen(false)}
        // iOS Modal's default is portrait-only, which would lock the
        // fullscreen view to portrait even when the parent app is
        // already rotated. Mirror Info.plist (Portrait + Landscape on
        // iPhone, plus portrait-upside-down on iPad).
        supportedOrientations={[
          'portrait',
          'portrait-upside-down',
          'landscape',
        ]}
        testID="html-preview-modal">
        {/* Re-provide SafeAreaProvider: Modal renders in a separate view
            hierarchy on iOS and does not inherit insets from the app-level
            provider, so the top safe area would otherwise collapse to 0 and
            hide the Close button behind the notch/status bar. */}
        <SafeAreaProvider>
          <SafeAreaView
            style={styles.modalRoot}
            edges={['top', 'bottom', 'left', 'right']}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {displayTitle}
              </Text>
              <TouchableOpacity
                onPress={() => setShowCode(s => !s)}
                accessibilityRole="button"
                accessibilityLabel={
                  showCode
                    ? l10n.htmlPreview.showPreview
                    : l10n.htmlPreview.showCode
                }
                testID="html-preview-modal-toggle-code"
                hitSlop={8}
                style={styles.modalHeaderButton}>
                {showCode ? (
                  <BrowserIcon
                    stroke={theme.colors.onSurface}
                    width={22}
                    height={22}
                  />
                ) : (
                  <CodeIcon
                    stroke={theme.colors.onSurface}
                    width={22}
                    height={22}
                  />
                )}
              </TouchableOpacity>
              <TouchableOpacity
                onPress={copyHtml}
                accessibilityRole="button"
                accessibilityLabel={l10n.htmlPreview.copyHtml}
                testID="html-preview-modal-copy"
                hitSlop={8}
                style={styles.modalHeaderButton}>
                <CopyIcon
                  stroke={theme.colors.onSurface}
                  width={22}
                  height={22}
                />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setFullscreen(false)}
                accessibilityRole="button"
                accessibilityLabel={l10n.htmlPreview.closePreview}
                testID="html-preview-modal-close"
                hitSlop={8}
                style={styles.modalHeaderButton}>
                <CloseIcon
                  stroke={theme.colors.onSurface}
                  width={22}
                  height={22}
                />
              </TouchableOpacity>
            </View>
            {showCode ? (
              <ScrollView
                style={[styles.modalWebView, styles.codeSurface]}
                testID="html-preview-modal-code">
                <CodeHighlighter
                  hljsStyle={atomOneDark}
                  language="html"
                  textStyle={styles.codeText}
                  scrollViewProps={{
                    style: styles.codeInnerScroll,
                    contentContainerStyle: styles.codeContent,
                  }}
                  customStyle={codeHighlighterPreOverride}>
                  {html}
                </CodeHighlighter>
              </ScrollView>
            ) : (
              <WebView
                source={{html: fullscreenHtml, baseUrl: 'about:blank'}}
                javaScriptEnabled={true}
                {...navigationProps}
                scrollEnabled={true}
                style={styles.modalWebView}
                testID="html-preview-modal-webview"
              />
            )}
          </SafeAreaView>
        </SafeAreaProvider>
      </Modal>
    </View>
  );
};
