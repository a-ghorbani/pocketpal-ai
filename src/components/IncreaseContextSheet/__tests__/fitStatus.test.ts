import {hasFittingUpgrade} from '../fitStatus';

describe('hasFittingUpgrade', () => {
  const ladder = [2048, 4096, 8192, 16384, 32768];
  // Everything fits — isolates the cap/current-size gating from memory.
  const alwaysFits = () => 'fits' as const;

  it('is true when a larger tier within the model cap fits', () => {
    expect(hasFittingUpgrade(ladder, 4096, 32768, alwaysFits)).toBe(true);
  });

  it('is false when the current size already meets the model cap', () => {
    // currentNCtx >= modelMaxCtx: no tier is both > current and <= cap, so the
    // CTA must stay hidden rather than open a sheet whose only stop equals now.
    expect(hasFittingUpgrade(ladder, 8192, 8192, alwaysFits)).toBe(false);
  });

  it('is false when the only larger tiers exceed the model cap', () => {
    expect(hasFittingUpgrade(ladder, 4096, 6000, alwaysFits)).toBe(false);
  });

  it('is false when no larger tier fits the device', () => {
    const noneFit = () => 'wont_fit' as const;
    expect(hasFittingUpgrade(ladder, 4096, 32768, noneFit)).toBe(false);
  });
});
