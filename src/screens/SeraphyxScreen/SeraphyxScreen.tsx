import React, {useCallback, useRef, useState} from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {Button, Text, TextInput} from 'react-native-paper';
import {useFocusEffect} from '@react-navigation/native';
import {observer} from 'mobx-react';

import {LocalCompletionEngine} from '../../api/completionEngines';
import {localApiServerStore, modelStore, ttsStore} from '../../store';
import {getEngine} from '../../services/tts';
import {completeSeraphyx} from '../../services/seraphyx/complete';
import {
  isOfflineEnglishVoice,
  MAX_INPUT,
} from '../../services/seraphyx/request';
import type {
  SeraphyxMessage,
  SeraphyxMode,
} from '../../services/seraphyx/request';

const SPEECH_ID = 'seraphyx:reply';

export const SeraphyxScreen = observer(() => {
  const [mode, setMode] = useState<SeraphyxMode>('chat');
  const [history, setHistory] = useState<SeraphyxMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoVoice, setAutoVoice] = useState(true);
  const [status, setStatus] = useState('Ready');
  const [voiceStatus, setVoiceStatus] = useState('Not tested');
  const pending = useRef<AbortController | null>(null);
  const focused = useRef(false);
  const playing = useRef(false);
  const local = modelStore.engine instanceof LocalCompletionEngine;
  const voice = ttsStore.currentVoice;
  const voiceReady =
    ttsStore.isTTSAvailable && !!voice && isOfflineEnglishVoice(voice);

  const stopVoice = useCallback(() => {
    if (
      ttsStore.playbackState.mode !== 'idle' &&
      ttsStore.playbackState.messageId === SPEECH_ID
    ) {
      ttsStore.stop('seraphyx_stop').catch(() => {});
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
        pending.current?.abort();
        stopVoice();
      };
    }, [stopVoice]),
  );

  const speak = async (text: string) => {
    if (playing.current || !focused.current) {
      return;
    }
    const selected = ttsStore.currentVoice;
    if (
      !ttsStore.isTTSAvailable ||
      !selected ||
      !isOfflineEnglishVoice(selected)
    ) {
      setVoiceStatus('Select an installed English system voice.');
      return;
    }
    playing.current = true;
    setVoiceStatus('Requesting native playback…');
    let failure = false;
    try {
      await ttsStore.play(SPEECH_ID, text, {
        onError: () => {
          failure = true;
        },
        shouldStart: () => focused.current,
      });
      setVoiceStatus(
        failure
          ? 'Playback failed. Check phone volume and voice settings.'
          : 'Playback ended or stopped. Confirm that you heard the voice.',
      );
    } catch {
      setVoiceStatus('Playback failed. Check phone volume and voice settings.');
    } finally {
      playing.current = false;
    }
  };

  const chooseVoice = async () => {
    try {
      const voices = await getEngine('system').getVoices();
      const selected = voices.find(isOfflineEnglishVoice);
      if (!focused.current) {
        return;
      }
      if (!selected) {
        setVoiceStatus(
          'No installed English voice. Download one in phone settings.',
        );
        return;
      }
      await ttsStore.stop('seraphyx_voice_change');
      if (!focused.current) {
        return;
      }
      ttsStore.setCurrentVoice(selected);
      setVoiceStatus('Selected ' + selected.name + '. Tap Test Voice.');
    } catch {
      setVoiceStatus('Unable to read installed voices.');
    }
  };

  const send = async () => {
    if (pending.current || !input.trim() || !local) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const text = input.trim();
    setBusy(true);
    setStatus('Generating on this device…');
    try {
      const reply = await completeSeraphyx(
        mode,
        text,
        history,
        controller.signal,
      );
      if (controller.signal.aborted || !focused.current) {
        return;
      }
      setHistory(previous =>
        [
          ...previous,
          {role: 'user' as const, content: text},
          {role: 'assistant' as const, content: reply},
        ].slice(-24),
      );
      setInput('');
      setStatus('Local response received');
      if (autoVoice) {
        await speak(reply);
      }
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : 'Local generation failed.',
      );
    } finally {
      pending.current = null;
      setBusy(false);
    }
  };

  const server = localApiServerStore;
  const serverSafe = !server.lanEnabled && server.hasApiKey;
  return (
    <ScrollView
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled">
      <Text variant="headlineSmall">Seraphyx Offline</Text>
      <Text>
        Private conversation and English translation. No cloud inference.
      </Text>
      <Text>
        Model:{' '}
        {local
          ? modelStore.activeModel?.name
          : 'Load a local model from Models'}
      </Text>
      <Text>
        Base44 local API: {server.status} ·{' '}
        {serverSafe
          ? 'Loopback / key set'
          : 'Keep LAN off; set a strong key before web access'}
      </Text>
      <Text>iPhone: use this native screen, not the browser bridge.</Text>
      <View style={styles.row}>
        <Button
          mode={mode === 'chat' ? 'contained' : 'outlined'}
          disabled={busy}
          onPress={() => {
            setMode('chat');
            setHistory([]);
          }}>
          Chat
        </Button>
        <Button
          mode={mode === 'translate' ? 'contained' : 'outlined'}
          disabled={busy}
          onPress={() => {
            setMode('translate');
            setHistory([]);
          }}>
          Translate to English
        </Button>
      </View>
      <Text>
        Voice: {voiceReady ? voice?.name : 'Offline English voice not ready'}
      </Text>
      <Button disabled={busy || !ttsStore.isTTSAvailable} onPress={chooseVoice}>
        Use installed English system voice
      </Button>
      {!ttsStore.isTTSAvailable && (
        <Text>Enable text-to-speech in PocketPal Settings.</Text>
      )}
      <Button disabled={busy} onPress={() => setAutoVoice(value => !value)}>
        Auto voice: {autoVoice ? 'On' : 'Off'}
      </Button>
      <View style={styles.row}>
        <Button
          disabled={!voiceReady || busy}
          onPress={() => speak('Hello Kenneth. I am Seraphyx.')}>
          Test Voice
        </Button>
        <Button onPress={stopVoice}>Stop Voice</Button>
      </View>
      <Text accessibilityLiveRegion="polite">{voiceStatus}</Text>
      {history.map((message, index) => (
        <View key={index} style={styles.message}>
          <Text variant="labelLarge">
            {message.role === 'user' ? 'You' : 'Seraphyx'}
          </Text>
          <Text selectable>{message.content}</Text>
          {message.role === 'assistant' && (
            <Button
              disabled={busy || !voiceReady}
              onPress={() => speak(message.content)}>
              Speak
            </Button>
          )}
        </View>
      ))}
      <TextInput
        mode="outlined"
        label={mode === 'chat' ? 'Message' : 'Text to translate'}
        multiline
        maxLength={MAX_INPUT}
        disabled={busy}
        value={input}
        onChangeText={setInput}
      />
      <View style={styles.row}>
        <Button
          mode="contained"
          disabled={busy || !local || !input.trim()}
          onPress={send}>
          Send
        </Button>
        <Button
          disabled={!busy}
          onPress={() => {
            pending.current?.abort();
            stopVoice();
          }}>
          Cancel
        </Button>
        <Button
          disabled={busy}
          onPress={() => {
            setHistory([]);
            setInput('');
          }}>
          Clear
        </Button>
      </View>
      <Text accessibilityLiveRegion="polite">{status}</Text>
      <Text>RayNeo iO: direct glasses link not configured.</Text>
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  content: {padding: 16, gap: 12},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  message: {gap: 4, paddingVertical: 8},
});
