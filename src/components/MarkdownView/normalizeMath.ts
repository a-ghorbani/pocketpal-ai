import {closesFence, Fence, openingFence} from './codeFence';

// One pass, first alternative wins: code spans and escapes are copied as is.
const TOKENS =
  /(`+)(?!`)[\s\S]*?[^`]\1(?!`)|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\\[\s\S]|\$/g;

const oneLine = (tex: string): string => tex.trim().replace(/\s*\n\s*/g, ' ');

/** Column where a block belongs so it stays inside the list item it is in. */
const contentIndent = (line: string): string => {
  const marker = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/.exec(line);
  return ' '.repeat(marker ? marker[0].length : 0);
};

/**
 * End of the `$...$` span opened at `start`, or -1 when the dollar is only a
 * character. Follows Pandoc: no space inside either dollar and no digit after
 * the closing one, so "$5 or $10" and "$5-$10" stay prices.
 */
const inlineMathEnd = (text: string, start: number): number => {
  if (!/\S/.test(text[start + 1] ?? '')) {
    return -1;
  }
  for (let i = start + 1; i < text.length && text[i] !== '\n'; i++) {
    if (text[i] === '\\') {
      i++;
    } else if (text[i] === '$') {
      const closes = /\S/.test(text[i - 1]) && !/\d/.test(text[i + 1] ?? '');
      return closes && i > start + 1 ? i + 1 : -1;
    }
  }
  return -1;
};

const normalizeProse = (text: string): string => {
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  TOKENS.lastIndex = 0;
  while ((match = TOKENS.exec(text))) {
    const [token, , bracket, paren, dollars] = match;
    const start = match.index;
    let end = start + token.length;
    let replacement = token;
    const display = bracket ?? dollars;

    if (display?.trim()) {
      const lineStart = text.lastIndexOf('\n', start - 1) + 1;
      const lineEnd = text.indexOf('\n', end);
      const before = text.slice(lineStart, start);
      const after = text.slice(end, lineEnd === -1 ? undefined : lineEnd);
      if (before.trimStart().startsWith('|')) {
        // A table cell cannot hold a block.
        replacement = `$${oneLine(display)}$`;
      } else {
        const indent = contentIndent(before);
        const alone = !before.slice(indent.length).trim();
        replacement =
          (alone ? '' : `\n\n${indent}`) +
          `$$${oneLine(display)}$$` +
          (after.trim() ? `\n\n${indent}` : '');
        if (after.trim()) {
          end += after.length - after.trimStart().length;
        }
      }
    } else if (paren?.trim()) {
      replacement = `$${oneLine(paren)}$`;
    } else if (token === '$') {
      const mathEnd = inlineMathEnd(text, start);
      if (mathEnd === -1) {
        replacement = '\\$';
      } else {
        end = mathEnd;
        replacement = text.slice(start, end);
      }
    }

    out += text.slice(last, start) + replacement;
    last = end;
    TOKENS.lastIndex = end;
  }
  return out + text.slice(last);
};

/**
 * Rewrites the math delimiters models use into the ones the renderer parses:
 * `\(x\)` to `$x$`, and `\[x\]` or `$$x$$` to `$$x$$` on a line of its own.
 * Dollars that do not delimit math are escaped. Code is left alone.
 */
export const normalizeMath = (text: string): string => {
  if (!/\$|\\[[(]/.test(text)) {
    return text;
  }
  const chunks: string[] = [];
  let prose: string[] = [];
  let fence: Fence | undefined;
  const flush = () => {
    if (prose.length) {
      chunks.push(normalizeProse(prose.join('\n')));
      prose = [];
    }
  };
  for (const line of text.split('\n')) {
    if (fence) {
      chunks.push(line);
      if (closesFence(line, fence)) {
        fence = undefined;
      }
      continue;
    }
    fence = openingFence(line);
    if (fence) {
      flush();
      chunks.push(line);
    } else {
      prose.push(line);
    }
  }
  flush();
  return chunks.join('\n');
};
