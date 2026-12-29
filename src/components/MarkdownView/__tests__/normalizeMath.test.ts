import {normalizeMath} from '../normalizeMath';

const r = String.raw;

describe('normalizeMath', () => {
  it.each([
    ['inline parens', r`so \(x^2\) grows`, r`so $x^2$ grows`],
    ['inline dollars', r`so $\lambda$ is 2`, r`so $\lambda$ is 2`],
    ['display brackets', '\\[\nx = 1\n\\]', '$$x = 1$$'],
    ['multi-line display', '$$\na\n= b\n$$', '$$a = b$$'],
    ['display inside a sentence', 'so $$x$$ holds', 'so \n\n$$x$$\n\nholds'],
    ['display in a list item', '1. Solve: $$x$$', '1. Solve: \n\n   $$x$$'],
    ['display alone in a list item', '- $$x$$', '- $$x$$'],
    ['display in a table cell', '| $$x$$ | b |', '| $x$ | b |'],
  ])('rewrites %s', (_name, input, expected) => {
    expect(normalizeMath(input)).toBe(expected);
  });

  it.each([
    ['two prices', 'It costs $5 or $10', r`It costs \$5 or \$10`],
    ['a price range', '$5-$10', r`\$5-\$10`],
    ['one price', 'about $5.', r`about \$5.`],
    ['an already escaped dollar', r`\$5`, r`\$5`],
    ['an unfinished formula', r`so $\lambda`, r`so \$\lambda`],
    ['a price before math', r`$5 and $x$`, r`\$5 and $x$`],
  ])('keeps %s as text', (_name, input, expected) => {
    expect(normalizeMath(input)).toBe(expected);
  });

  it.each([
    ['a code span', '`$x$ \\(y\\)`'],
    ['a code fence', '```sh\necho $HOME $$\n```'],
    ['text without math', 'plain **text**'],
  ])('leaves %s alone', (_name, input) => {
    expect(normalizeMath(input)).toBe(input);
  });
});
