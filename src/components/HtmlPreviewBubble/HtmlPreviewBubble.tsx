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

// JS is enabled only in the fullscreen modal (user-activated); the in-row
// preview keeps `javaScriptEnabled={false}` so chat history scrolling
// cannot pin CPU or drain battery on model-generated `while(true)` /
// `setInterval` loops. Strict CSP (default-src 'none') blocks network
// exfiltration regardless. `'unsafe-inline'` + `'unsafe-eval'` on
// script-src are needed in the fullscreen path so model-generated games
// can use eval-like patterns (Function, setTimeout(string)).
const CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval'; img-src data:; font-src data:";

const HEAD_INJECTION = `<meta http-equiv="Content-Security-Policy" content="${CSP}" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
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

/**
 * Renders model-supplied HTML inside an isolated WebView. Security envelope:
 *  - originWhitelist + onShouldStartLoadWithRequest pin navigation to about:blank
 *  - CSP default-src 'none' blocks all external resource loads
 *  - no onMessage / injectedJavaScript → no native bridge surface
 *  - in-row preview has `javaScriptEnabled={false}` so scrolling chat
 *    history cannot trigger model-generated JS; only the fullscreen modal
 *    (opened on explicit user tap) mounts a JS-enabled WebView, and that
 *    modal auto-closes when the chat screen loses focus.
 * Residual risk: while the fullscreen modal is open, model-generated JS
 * can still pin CPU / drain battery via infinite loops, but cannot
 * exfiltrate data over the network or escape the WebView origin.
 *
 * Handles two shapes the model can emit:
 *   1. Full document (<!doctype ...><html>...) — inject CSP + viewport into
 *      the existing <head>; do NOT re-wrap (nested <html>/<body> tags get
 *      mangled by the HTML parser and drop the model's <style> block).
 *   2. Fragment — wrap in a minimal document with our default styles.
 */
const isAsciiWhitespace = (ch: string): boolean =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

/**
 * Advances past ASCII whitespace and closed HTML comments (`<!-- ... -->`).
 * Stops before any unclosed `<!--` so injection never lands inside a comment.
 */
function skipPrologWhitespaceAndComments(input: string, start: number): number {
  let i = start;
  while (i < input.length) {
    if (isAsciiWhitespace(input[i])) {
      i++;
      continue;
    }
    if (input.startsWith('<!--', i)) {
      const closeIdx = input.indexOf('-->', i + 4);
      if (closeIdx === -1) {
        return i;
      }
      i = closeIdx + 3;
      continue;
    }
    break;
  }
  return i;
}

/**
 * Matches a leading HTML5 `<!DOCTYPE ...>` declaration starting at `start`
 * and returns the index immediately after its closing `>`, or -1.
 */
function matchDoctypeEnd(input: string, start: number): number {
  if (input.slice(start, start + 9).toLowerCase() !== '<!doctype') {
    return -1;
  }
  const after = input[start + 9];
  if (after === undefined || (!isAsciiWhitespace(after) && after !== '>')) {
    return -1;
  }
  const closeIdx = input.indexOf('>', start + 9);
  return closeIdx === -1 ? -1 : closeIdx + 1;
}

/**
 * Matches an opening tag `<tagName ...>` at `start` (requiring a strict tag
 * name boundary so `<header>` never matches `head`), scanning past quoted
 * attribute values to its closing `>`. Returns the index after `>`, or -1.
 */
function matchOpeningTagEnd(
  input: string,
  start: number,
  tagName: string,
): number {
  const prefix = `<${tagName}`;
  if (input.slice(start, start + prefix.length).toLowerCase() !== prefix) {
    return -1;
  }
  const boundary = input[start + prefix.length];
  if (
    boundary === undefined ||
    (!isAsciiWhitespace(boundary) && boundary !== '>' && boundary !== '/')
  ) {
    return -1;
  }
  let i = start + prefix.length;
  let quote: string | null = null;
  while (i < input.length) {
    const ch = input[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i + 1;
    }
    i++;
  }
  return -1;
}

export function wrapDocument(html: string): string {
  const trimmed = html.trim();
  let pos = skipPrologWhitespaceAndComments(trimmed, 0);
  const doctypeEnd = matchDoctypeEnd(trimmed, pos);
  if (doctypeEnd !== -1) {
    pos = skipPrologWhitespaceAndComments(trimmed, doctypeEnd);
  }

  const htmlEnd = matchOpeningTagEnd(trimmed, pos, 'html');
  if (htmlEnd !== -1) {
    const afterHtml = skipPrologWhitespaceAndComments(trimmed, htmlEnd);
    const headEnd = matchOpeningTagEnd(trimmed, afterHtml, 'head');
    if (headEnd !== -1) {
      return `${trimmed.slice(0, headEnd)}\n${HEAD_INJECTION}${trimmed.slice(headEnd)}`;
    }
    // Full document without an immediate real <head> (or with a comment/body/
    // <header> right after <html>): insert our own <head> directly after <html>
    // so the CSP meta tag is guaranteed to be parsed in <head> before any model
    // markup or comment.
    return `${trimmed.slice(0, htmlEnd)}\n<head>\n${HEAD_INJECTION}\n</head>${trimmed.slice(htmlEnd)}`;
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
${HEAD_INJECTION}
${FRAGMENT_STYLES}
</head>
<body>
${trimmed}
</body>
</html>`;
}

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
  // off-screen. The collapsed in-row preview is already JS-disabled.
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

  const wrappedHtml = useMemo(() => wrapDocument(html), [html]);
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
            source={{html: wrappedHtml, baseUrl: 'about:blank'}}
            // JS off in the in-row preview — see file-level doc. Layout +
            // CSS still render; interactive content waits for fullscreen.
            javaScriptEnabled={false}
            originWhitelist={['about:blank']}
            onShouldStartLoadWithRequest={req => req.url === 'about:blank'}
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
                source={{html: wrappedHtml, baseUrl: 'about:blank'}}
                javaScriptEnabled={true}
                originWhitelist={['about:blank']}
                onShouldStartLoadWithRequest={req => req.url === 'about:blank'}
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
