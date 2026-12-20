import {useAdaptiveLayout} from '../../hooks';

/** An illustration with a page of its own has room to be larger. */
export const useIllustrationScale = (): number => {
  const {isWide, crease} = useAdaptiveLayout();

  if (isWide) {
    return 1.6;
  }
  return crease?.runs === 'across' ? 1.3 : 1;
};
