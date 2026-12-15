import {finiteNumber} from './finite';

export const REASONING_BUDGET_MESSAGE =
  '\n\nI have thought enough; time to answer.';

export function reasoningBudgetTokens(nCtx?: number): number | undefined {
  const window = finiteNumber(nCtx);
  if (window === undefined) {
    return undefined;
  }
  const tokens = Math.floor(window / 2);
  return tokens >= 1 ? tokens : undefined;
}
