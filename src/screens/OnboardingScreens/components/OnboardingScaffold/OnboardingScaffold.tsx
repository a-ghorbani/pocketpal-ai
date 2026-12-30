import React from 'react';
import {ScrollView, View} from 'react-native';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';

import {useAdaptiveLayout, useTheme} from '../../../../hooks';
import {createStyles} from './styles';

export type OnboardingScaffoldProps = {
  /** 1-based screen index used for the testID. */
  step: 1 | 2 | 3 | 4 | 5 | 6;
  /** Top-left slot — screen-5 in-header Back chevron (only consumer). */
  topLeft?: React.ReactNode;
  /**
   * Hero visual block rendered between the header band and the
   * `content` block. Centered in the body's vertical free space.
   */
  illustration?: React.ReactNode;
  /** Heading of the screens whose `content` is a list of choices. */
  lead?: React.ReactNode;
  /**
   * `content` slot — eyebrow + title + body + any additional
   * children (chip grid, model radios, etc). Centered as a single
   * block under the illustration.
   */
  content: React.ReactNode;
  /** Bottom bar (Back + primary). Null on screen 5. */
  bottomBar?: React.ReactNode;
  /**
   * Lay the body in the figma-default "centered" vertical-justify
   * mode (screens 1–4) or in the screen-5/6 "top-anchored" mode
   * (Figma uses `pt-xxl` and lets content flow from the top).
   */
  layout?: 'centered' | 'top';
};

export const OnboardingScaffold: React.FC<OnboardingScaffoldProps> = ({
  step,
  topLeft,
  illustration,
  lead,
  content,
  bottomBar,
  layout = 'centered',
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const {isWide, isShort, rail, header, paneInsets, crease} =
    useAdaptiveLayout();
  const styles = createStyles(theme, isShort);
  const sides = {paddingLeft: paneInsets.left, paddingRight: paneInsets.right};
  const back = topLeft ? (
    <View style={styles.topLeftSlot}>{topLeft}</View>
  ) : null;
  const bar = bottomBar ? <View style={styles.bottom}>{bottomBar}</View> : null;

  const hinge = crease?.runs === 'across' ? crease : null;

  if (isWide || hinge) {
    // Two pages, side by side or one above the other, so nothing sits on the
    // crease of a foldable display.
    return (
      <SafeAreaView
        testID={`onboarding-screen-${step}`}
        style={[styles.root, !hinge && styles.pages]}
        edges={['top', 'bottom']}>
        <View
          style={[
            hinge ? {height: hinge.start - insets.top} : styles.page,
            {paddingLeft: paneInsets.left},
          ]}>
          {back}
          <View style={[styles.body, styles.bodyCentered]}>
            {illustration}
            {lead}
          </View>
        </View>
        <View
          style={[
            hinge
              ? [styles.lowerPage, {marginTop: hinge.end - hinge.start}]
              : styles.page,
            {paddingRight: paneInsets.right},
          ]}>
          <ScrollView
            style={styles.scroll}
            alwaysBounceVertical={false}
            contentContainerStyle={[styles.scrollContent, styles.bodyCentered]}>
            {content}
          </ScrollView>
          {bar}
        </View>
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView
      testID={`onboarding-screen-${step}`}
      style={[styles.root, sides]}
      edges={['top', 'bottom']}>
      <ScrollView
        style={styles.scroll}
        alwaysBounceVertical={false}
        contentContainerStyle={[
          styles.scrollContent,
          layout === 'centered' ? styles.bodyCentered : styles.bodyTop,
          // Without a status bar above, the heading starts under the skip button.
          layout === 'top' &&
            rail &&
            header && {paddingTop: header.height - theme.spacing.xs},
        ]}>
        {back}
        {illustration}
        {lead}
        {content}
      </ScrollView>
      {bar}
    </SafeAreaView>
  );
};
