import * as fs from 'fs';
import * as path from 'path';

const JSI_PARAMS = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  'llama.rn',
  'cpp',
  'jsi',
  'JSIParams.cpp',
);

const source = fs.readFileSync(JSI_PARAMS, 'utf-8');
const budgetStart = source.indexOf('"thinking_budget_tokens"');
const budgetEnd = source.indexOf('"grammar_lazy"', budgetStart);
const budgetBlock = source.slice(budgetStart, budgetEnd);

describe('llama.rn reasoning-budget end matching', () => {
  it('finds the reasoning-budget block in the installed JSIParams.cpp', () => {
    expect(budgetStart).toBeGreaterThan(-1);
    expect(budgetEnd).toBeGreaterThan(budgetStart);
    expect(budgetBlock).toContain('reasoning_budget_forced');
  });

  it('also ends on the end tag with its leading whitespace trimmed', () => {
    expect(budgetBlock).toMatch(/thinkingEndTag\.find_first_not_of\(/);
    expect(
      budgetBlock.match(/reasoning_budget_end\.push_back\(/g),
    ).toHaveLength(2);
  });
});
