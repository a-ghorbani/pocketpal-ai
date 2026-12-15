import React, {useContext, useEffect, useMemo} from 'react';
import {BackHandler, StyleSheet} from 'react-native';
import {useSafeAreaFrame} from 'react-native-safe-area-context';

import {observer} from 'mobx-react';
import {Button, Text} from 'react-native-paper';

import {Sheet} from '../Sheet';
import {useTheme} from '../../hooks';
import {t} from '../../locales';
import {answer, tightPrompt} from '../../services/memory';
import {L10nContext, formatBytes} from '../../utils';
import {contextLabel} from '../../utils/bannerVariantResolver';

/** Asks how to go on when a load probed short of what it needs. */
export const MemorySheetHost: React.FC = observer(() => {
  const theme = useTheme();
  const l10n = useContext(L10nContext);
  const strings = l10n.memory.tightSheet;
  const prompt = tightPrompt();
  const figures =
    prompt?.reachedBytes != null && prompt.neededBytes != null
      ? {reached: prompt.reachedBytes, needed: prompt.neededBytes}
      : null;
  const fittingContext = figures ? prompt?.fittingContext : null;
  const open = prompt !== null;
  const {width, height} = useSafeAreaFrame();
  const snapPoints = useMemo(
    () => [width > height ? '100%' : '50%'],
    [width, height],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        answer('cancel');
        return true;
      },
    );
    return () => subscription.remove();
  }, [open]);

  return (
    <Sheet
      isVisible={open}
      onClose={() => answer('cancel')}
      title={strings.title}
      snapPoints={snapPoints}>
      <Sheet.ScrollView
        contentContainerStyle={styles.content}
        testID="memory-tight-sheet">
        <Text
          variant="bodyMedium"
          style={{color: theme.colors.onSurfaceVariant}}
          testID="memory-tight-body">
          {figures
            ? t(strings.figures, {
                reached: formatBytes(figures.reached, 1),
                needed: formatBytes(figures.needed, 1),
              })
            : l10n.memory.alerts.memoryWarningMessage}
        </Text>
      </Sheet.ScrollView>
      <Sheet.Actions style={styles.actions}>
        {fittingContext != null && (
          <Button
            mode="contained"
            testID="memory-tight-use-context"
            onPress={() => answer('use')}>
            {t(strings.useContext, {size: contextLabel(fittingContext)})}
          </Button>
        )}
        <Button
          mode={fittingContext != null ? 'outlined' : 'contained'}
          testID="memory-tight-continue"
          onPress={() => answer('continue')}>
          {l10n.voiceMode.continueAnywayCta}
        </Button>
        <Button
          mode="text"
          testID="memory-tight-cancel"
          onPress={() => answer('cancel')}>
          {l10n.memory.alerts.cancel}
        </Button>
      </Sheet.Actions>
    </Sheet>
  );
});

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 24,
    paddingBottom: 12,
  },
  actions: {
    flexDirection: 'column',
    paddingHorizontal: 24,
  },
});
