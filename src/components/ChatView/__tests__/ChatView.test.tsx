//import {fireEvent, render} from '@testing-library/react-native';
import * as React from 'react';
import {runInAction} from 'mobx';

import {
  fileMessage,
  imageMessage,
  textMessage,
  user,
} from '../../../../jest/fixtures';
import {l10n} from '../../../locales';
import {MessageType} from '../../../utils/types';
import {ChatView} from '../ChatView';
import {act, fireEvent, render} from '../../../../jest/test-utils';
import {ChatEmptyPlaceholder} from '../../ChatEmptyPlaceholder';
import {ContentReportSheet} from '../../ContentReportSheet';
import {Menu} from '../../Menu';
import {NEW_CHAT_DRAFT_KEY, chatSessionStore, modelStore} from '../../../store';
import {registerDefaultTalents} from '../../../services/talents';
import DeviceInfo from 'react-native-device-info';
import * as memoryEstimator from '../../../utils/memoryEstimator';
import {ttsRuntime} from '../../../services/tts/runtime';

// talentRegistry (src/services/talents) is the real singleton in Jest; register
// the built-in engines so render_html (recommendedContextTokens=4096) drives the
// pal-load hint.
registerDefaultTalents();

jest.useFakeTimers();

const holdTarget = (node: any) => {
  for (let n = node; n; n = n.parent) {
    if (typeof n.props?.onTouchCancel === 'function') {
      return n;
    }
  }
  return node;
};

const holdOn = (node: any, event: object) => {
  fireEvent(holdTarget(node), 'touchStart', event);
  act(() => {
    jest.advanceTimersByTime(500);
  });
};

const openRowMenu = (
  utils: {getByTestId: (id: string) => any},
  message: MessageType.Any,
) => {
  const event = {nativeEvent: {pageX: 10, pageY: 20}};
  if (message.author.id === user.id) {
    holdOn(utils.getByTestId('markdown-content'), event);
  } else {
    fireEvent.press(utils.getByTestId('message-menu-button'), event);
  }
};

// Mock ChatEmptyPlaceholder component
jest.mock('../../ChatEmptyPlaceholder', () => ({
  ChatEmptyPlaceholder: jest.fn(() => null),
}));

describe('chat', () => {
  it('renders image preview', async () => {
    const messages = [
      textMessage,
      imageMessage,
      fileMessage,
      {
        ...textMessage,
        createdAt: 1,
        id: 'new-uuidv4',
        status: 'delivered' as const,
      },
    ];
    const onSendPress = jest.fn();
    const {getByTestId, getByText} = render(
      <ChatView messages={messages} onSendPress={onSendPress} user={user} />,
      {withSafeArea: true, withNavigation: true, withBottomSheetProvider: true},
    );

    const button = getByTestId('message-image').parent;
    expect(button).toBeDefined();
    if (button) {
      fireEvent.press(button);
    }
    const closeButton = getByText('✕');
    expect(closeButton).toBeDefined();
  });

  it('sends a text message', () => {
    expect.assertions(1);
    // Set up an active model for the test
    runInAction(() => {
      modelStore.activeModelId = 'test-model-id';
    });

    const messages = [
      textMessage,
      fileMessage,
      {
        ...imageMessage,
        createdAt: 1,
      },
      {
        ...textMessage,
        createdAt: 2,
        id: 'new-uuidv4',
        status: 'sending' as const,
      },
    ];
    const onSendPress = jest.fn();
    const {getByLabelText, getByPlaceholderText} = render(
      <ChatView
        messages={messages}
        onSendPress={onSendPress}
        textInputProps={{defaultValue: 'text'}}
        user={user}
      />,
      {withNavigation: true, withBottomSheetProvider: true},
    );
    const textInput = getByPlaceholderText(
      l10n.en.components.chatInput.inputPlaceholder,
    );
    fireEvent.changeText(textInput, 'text');

    const button = getByLabelText(
      l10n.en.components.sendButton.accessibilityLabel,
    );
    fireEvent.press(button);
    expect(onSendPress).toHaveBeenCalledWith({text: 'text', type: 'text'});
  });

  it('opens file on a file message tap', () => {
    expect.assertions(1);
    const messages = [fileMessage, textMessage, imageMessage];
    const onSendPress = jest.fn();
    const onFilePress = jest.fn();
    const onMessagePress = (message: MessageType.Any) => {
      if (message.type === 'file') {
        onFilePress(message);
      }
    };
    const {getByLabelText} = render(
      <ChatView
        onMessagePress={onMessagePress}
        messages={messages}
        onSendPress={onSendPress}
        showUserAvatars
        user={user}
      />,
      {withNavigation: true, withBottomSheetProvider: true},
    );

    const button = getByLabelText(
      l10n.en.components.fileMessage.fileButtonAccessibilityLabel,
    );
    fireEvent.press(button);
    expect(onFilePress).toHaveBeenCalledWith(fileMessage);
  });

  it('opens image on image message press', () => {
    expect.assertions(1);
    const messages = [imageMessage];
    const onSendPress = jest.fn();
    const onImagePress = jest.fn();
    const onMessagePress = (message: MessageType.Any) => {
      if (message.type === 'image') {
        onImagePress(message);
      }
    };

    const {getByTestId} = render(
      <ChatView
        onMessagePress={onMessagePress}
        messages={messages}
        onSendPress={onSendPress}
        showUserAvatars
        user={user}
      />,
      {withNavigation: true, withBottomSheetProvider: true},
    );

    const button = getByTestId('ContentContainer');
    fireEvent.press(button);
    expect(onImagePress).toHaveBeenCalledWith(imageMessage);
  });

  it('renders ChatEmptyPlaceholder when no messages', () => {
    expect.assertions(1);
    const messages = [];
    const onSendPress = jest.fn();
    const onMessagePress = jest.fn();
    render(
      <ChatView
        messages={messages}
        onMessagePress={onMessagePress}
        onSendPress={onSendPress}
        user={user}
      />,
      {withNavigation: true, withBottomSheetProvider: true},
    );

    expect(ChatEmptyPlaceholder).toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // Active-pal auto-load gate (e2e bench isolation).
  //
  // The mount-time `useEffect` calls `modelStore.selectModel(palDefaultModel)`
  // when `activePal` is set and no model is active. That cold-launch path is
  // benign for end users but catastrophic for the e2e benchmark runner: the
  // matrix's per-cell `devices` / `n_gpu_layers` arrive AFTER the auto-load
  // has already loaded the model with default devices, and `initContext`'s
  // "already loaded → skip" path silently dropped the runner's intent.
  //
  // The fix: gate the auto-load on `modelStore.benchmarkActive` so the
  // benchmark's `enterBenchmarkMode` window is honoured at the React-tree
  // boundary. Two assertions: gate-off triggers the load; gate-on suppresses.
  // ---------------------------------------------------------------------------

  describe('active pal auto-load gate', () => {
    const mockPal = {
      id: 'test-pal',
      name: 'Test',
      type: 'roleplay',
      defaultModel: {id: 'qwen3-1.7b-q4_0'} as any,
    } as any;

    beforeEach(() => {
      (modelStore.selectModel as jest.Mock).mockClear();
      runInAction(() => {
        (modelStore as any).activeModelId = undefined;
        modelStore.benchmarkActive = false;
        modelStore.models = [
          {
            id: 'qwen3-1.7b-q4_0',
            name: 'qwen3',
            isDownloaded: true,
          },
        ] as any;
      });
    });

    it('calls modelStore.selectModel(palDefault) when benchmarkActive=false', () => {
      render(
        <ChatView
          messages={[]}
          onSendPress={jest.fn()}
          user={user}
          activePal={mockPal}
        />,
        {withNavigation: true, withBottomSheetProvider: true},
      );
      expect(modelStore.selectModel).toHaveBeenCalledWith(
        expect.objectContaining({id: 'qwen3-1.7b-q4_0'}),
      );
    });

    it('does NOT call modelStore.selectModel when benchmarkActive=true', () => {
      runInAction(() => {
        modelStore.benchmarkActive = true;
      });
      render(
        <ChatView
          messages={[]}
          onSendPress={jest.fn()}
          user={user}
          activePal={mockPal}
        />,
        {withNavigation: true, withBottomSheetProvider: true},
      );
      expect(modelStore.selectModel).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Pal-load hint "More room" action → opens the IncreaseContextSheet.
  //
  // The hint snackbar is a separate advisory surface from the banner; its
  // action must reach the same sheet even when the banner increase CTA would
  // be hidden, so the sheet is never a dead-end from this entry point. It is
  // offered only while the model can load larger than it is now. The sheet's
  // content (its testIDs) only mounts once the host opens it.
  // ---------------------------------------------------------------------------
  describe('pal-load hint "More room" action', () => {
    const heavyPal = {
      id: 'heavy-pal',
      name: 'Heavy',
      type: 'roleplay',
      pact: {talents: [{name: 'render_html', required: true}]},
    } as any;

    beforeEach(() => {
      chatSessionStore.palLoadHintSeen = new Set();
      (chatSessionStore.markPalLoadHintSeen as jest.Mock).mockImplementation(
        (sig: string) => chatSessionStore.palLoadHintSeen.add(sig),
      );
      (chatSessionStore.resetActiveSession as jest.Mock).mockClear();
      // The sheet's mount effect awaits getTotalMemory(); the central mock
      // returns a number, so make it Promise-returning for the sheet path.
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(12 * 1e9);
      runInAction(() => {
        modelStore.activeModelId = 'heavy-model';
        modelStore.models = [
          {id: 'heavy-model', name: 'heavy', isDownloaded: true} as any,
        ];
        // Below render_html's 4096 recommendation → hint fires; a value the
        // sheet can also offer larger ladder stops above.
        (modelStore as any).activeContextSettings = {n_ctx: 2048};
        modelStore.contextInitParams = {
          ...modelStore.contextInitParams,
          n_ctx: 2048,
        };
      });
    });

    afterEach(() => {
      runInAction(() => {
        (modelStore as any).activeContextSettings = undefined;
        modelStore.activeModelId = undefined;
        modelStore.models = [];
      });
      (chatSessionStore.markPalLoadHintSeen as jest.Mock).mockReset();
      (DeviceInfo.getTotalMemory as jest.Mock).mockReset();
    });

    it('opens the increase-context sheet when the hint action is tapped, reaching the no-fit state when nothing larger fits', () => {
      // The mocked memory ceiling (4–5 GB) is below the model's requirement at
      // any larger ladder tier, so the sheet resolves to its no-fit state. That
      // is exactly the dead-end risk the hint action must avoid: the sheet stays
      // reachable and offers New chat rather than a permanently disabled confirm.
      const {getByTestId, queryByTestId, getAllByText} = render(
        <ChatView
          messages={[]}
          onSendPress={jest.fn()}
          user={user}
          activePal={heavyPal}
        />,
        {withNavigation: true, withBottomSheetProvider: true},
      );

      // The hint snackbar is shown; the sheet content has not mounted yet.
      expect(getByTestId('pal-load-hint-snackbar')).toBeTruthy();
      expect(queryByTestId('increase-context-no-fit')).toBeNull();
      expect(queryByTestId('increase-context-new-chat')).toBeNull();

      // Tap the snackbar's "More room" action (label === contextMoreRoom).
      const action = getAllByText(l10n.en.chat.contextMoreRoom)[0];
      fireEvent.press(action);

      // The sheet is now open and reachable from the hint. In the no-fit state
      // confirm is hidden and New chat is offered — not a dead-end.
      expect(getByTestId('increase-context-no-fit')).toBeTruthy();
      expect(queryByTestId('increase-context-confirm')).toBeNull();

      const newChat = getByTestId('increase-context-new-chat');
      fireEvent.press(newChat);
      expect(chatSessionStore.resetActiveSession).toHaveBeenCalledTimes(1);
    });

    const renderHint = (ggufMetadata: object | undefined, nCtx: number) => {
      runInAction(() => {
        modelStore.models = [
          {
            id: 'heavy-model',
            name: 'heavy',
            isDownloaded: true,
            ggufMetadata,
          } as any,
        ];
        (modelStore as any).activeContextSettings = {n_ctx: nCtx};
      });
      return render(
        <ChatView
          messages={[]}
          onSendPress={jest.fn()}
          user={user}
          activePal={heavyPal}
        />,
        {withNavigation: true, withBottomSheetProvider: true},
      );
    };

    it('drops the action when the model is loaded at its position table cap', () => {
      const {getByTestId, queryByText} = renderHint(
        {context_length: 32768, pos_embd_rows: 1024},
        1024,
      );

      expect(getByTestId('pal-load-hint-snackbar')).toBeTruthy();
      expect(queryByText(l10n.en.chat.palLoadHint)).toBeTruthy();
      expect(queryByText(l10n.en.chat.contextMoreRoom)).toBeNull();
    });

    it('drops the action when the model is loaded at its trained context', () => {
      const {getByTestId, queryByText} = renderHint(
        {context_length: 2048},
        2048,
      );

      expect(getByTestId('pal-load-hint-snackbar')).toBeTruthy();
      expect(queryByText(l10n.en.chat.contextMoreRoom)).toBeNull();
    });

    it.each([
      ['a trained context above the loaded size', {context_length: 32768}],
      ['no metadata', undefined],
    ])('keeps the action for a model with %s', (_case, ggufMetadata) => {
      const {getByTestId, getAllByText} = renderHint(ggufMetadata, 2048);

      expect(getByTestId('pal-load-hint-snackbar')).toBeTruthy();
      expect(getAllByText(l10n.en.chat.contextMoreRoom).length).toBe(1);
    });
  });

  describe('composer draft across a chat switch', () => {
    const drafts = new Map<string, string>();
    const props = {messages: [], onSendPress: jest.fn(), user};
    const options = {withNavigation: true, withBottomSheetProvider: true};

    beforeEach(() => {
      drafts.clear();
      (chatSessionStore.saveDraft as jest.Mock).mockImplementation(
        (key: string, text: string) =>
          text.trim() ? drafts.set(key, text) : drafts.delete(key),
      );
      (chatSessionStore.getDraft as jest.Mock).mockImplementation(
        (key: string) => drafts.get(key) ?? '',
      );
      (chatSessionStore.clearDraft as jest.Mock).mockImplementation(
        (key: string) => drafts.delete(key),
      );
      runInAction(() => {
        modelStore.activeModelId = 'test-model-id';
      });
    });

    afterEach(() => {
      chatSessionStore.activeSessionId = 'session-1';
      (chatSessionStore.saveDraft as jest.Mock).mockReset();
      (chatSessionStore.getDraft as jest.Mock).mockReset().mockReturnValue('');
      (chatSessionStore.clearDraft as jest.Mock).mockReset();
    });

    const renderChat = () => {
      const utils = render(<ChatView {...props} />, options);
      const composer = () =>
        utils.getByPlaceholderText(
          l10n.en.components.chatInput.inputPlaceholder,
        );
      const type = (text: string) => fireEvent.changeText(composer(), text);
      const send = () =>
        fireEvent.press(
          utils.getByLabelText(
            l10n.en.components.sendButton.accessibilityLabel,
          ),
        );
      const switchTo = (sessionId: string | null, writeBefore?: () => void) =>
        act(() => {
          chatSessionStore.activeSessionId = sessionId;
          writeBefore?.();
          utils.rerender(<ChatView {...props} messages={[]} />);
        });
      return {composer, type, send, switchTo};
    };

    it('saves typed text for the chat being left', () => {
      const {type, switchTo} = renderChat();
      type('foo');
      switchTo('session-2');
      expect(chatSessionStore.saveDraft).toHaveBeenCalledWith(
        'session-1',
        'foo',
      );
      expect(drafts.get('session-1')).toBe('foo');
    });

    it('keeps a draft written for the chat being left after the composer last synced', () => {
      const {type, send, switchTo} = renderChat();
      type('first');
      send();
      switchTo('session-2', () => drafts.set('session-1', 'hi'));
      expect(chatSessionStore.saveDraft).not.toHaveBeenCalledWith(
        'session-1',
        '',
      );
      expect(drafts.get('session-1')).toBe('hi');
    });

    it('joins text typed since then after that draft', () => {
      const {type, send, switchTo} = renderChat();
      type('first');
      send();
      type('bar');
      switchTo('session-2', () => drafts.set('session-1', 'hi'));
      expect(drafts.get('session-1')).toBe('hi\nbar');
    });

    it('clears the new-chat draft when sending from the new-chat screen', () => {
      chatSessionStore.activeSessionId = null;
      drafts.set(NEW_CHAT_DRAFT_KEY, 'foo');
      const {composer, send, switchTo} = renderChat();
      expect(composer().props.value).toBe('foo');
      send();
      switchTo('created-session');
      expect(chatSessionStore.clearDraft).toHaveBeenCalledWith(
        NEW_CHAT_DRAFT_KEY,
      );
      expect(drafts.get(NEW_CHAT_DRAFT_KEY)).toBeUndefined();
    });

    it('deletes the draft when the composer was cleared before leaving', () => {
      drafts.set('session-1', 'foo');
      const {composer, type, switchTo} = renderChat();
      expect(composer().props.value).toBe('foo');
      type('');
      switchTo('session-2');
      expect(drafts.has('session-1')).toBe(false);
    });

    it('clears the chat draft on send', () => {
      drafts.set('session-1', 'foo');
      const {send} = renderChat();
      send();
      expect(chatSessionStore.clearDraft).toHaveBeenCalledWith('session-1');
      expect(drafts.has('session-1')).toBe(false);
    });
  });

  describe('while a send waits for a stopped run to drain', () => {
    const answer = {
      ...textMessage,
      id: 'assistant-answer',
      author: {id: 'assistant'},
      text: 'answer',
    };
    const menuLabels = l10n.en.components.chatView.menuItems;
    const options = {withNavigation: true, withBottomSheetProvider: true};

    beforeEach(() => {
      runInAction(() => {
        modelStore.activeModelId = 'test-model-id';
      });
      chatSessionStore.isStopping = true;
    });

    afterEach(() => {
      chatSessionStore.isStopping = false;
    });

    const isDisabled = (label: string, getByText: (t: string) => any) => {
      let node = getByText(label);
      while (node) {
        const state = node.props.accessibilityState;
        if (state && 'disabled' in state) {
          return state.disabled;
        }
        node = node.parent;
      }
      return undefined;
    };

    it('keeps the composer text and sends nothing when the send funnel is called', async () => {
      const onSendPress = jest.fn();
      const {getByPlaceholderText} = render(
        <ChatView messages={[]} onSendPress={onSendPress} user={user} />,
        options,
      );
      const composer = getByPlaceholderText(
        l10n.en.components.chatInput.inputPlaceholder,
      );
      fireEvent.changeText(composer, 'second message');

      let chatInput = composer;
      while (!chatInput.props.onSendPress) {
        chatInput = chatInput.parent!;
      }
      await act(async () => {
        await chatInput.props.onSendPress({
          type: 'text',
          text: 'second message',
        });
      });

      expect(onSendPress).not.toHaveBeenCalled();
      expect(composer.props.value).toBe('second message');
    });

    it.each([
      [
        'an assistant row',
        answer,
        [menuLabels.regenerate, menuLabels.regenerateWith],
      ],
      ['a user row', textMessage, [menuLabels.edit]],
    ])(
      'disables the row-deleting menu items on %s, but not Copy',
      (_row, message, deleting) => {
        const utils = render(
          <ChatView messages={[message]} onSendPress={jest.fn()} user={user} />,
          options,
        );
        openRowMenu(utils, message);
        const {getByText} = utils;

        for (const label of deleting) {
          expect(isDisabled(label, getByText)).toBe(true);
        }
        expect(isDisabled(menuLabels.copy, getByText)).toBe(false);
      },
    );
  });

  describe('message menu from the "…" or a user long-press', () => {
    const labels = l10n.en.components.chatView.menuItems;
    const allLabels = [
      labels.copy,
      labels.regenerate,
      labels.regenerateWith,
      labels.edit,
      labels.reportContent,
    ];
    const options = {withNavigation: true, withBottomSheetProvider: true};
    const assistant = {id: 'assistant'};

    afterEach(() => {
      runInAction(() => {
        modelStore.activeModelId = undefined;
      });
    });

    const isMenuItemText = (node: any) => {
      if (node.type !== 'Text' || !allLabels.includes(node.props.children)) {
        return false;
      }
      for (let n = node.parent; n; n = n.parent) {
        if (n.type === Menu.Item) {
          return true;
        }
      }
      return false;
    };

    const openMenuFor = (message: MessageType.Any) => {
      const utils = render(
        <ChatView messages={[message]} onSendPress={jest.fn()} user={user} />,
        options,
      );
      openRowMenu(utils, message);
      const items = utils.UNSAFE_root.findAll(isMenuItemText);
      return {...utils, items, shown: items.map((n: any) => n.props.children)};
    };

    it.each([
      [
        'a copyable assistant row (Copy is in its footer)',
        {...textMessage, author: assistant, metadata: {copyable: true}},
        [labels.regenerate, labels.regenerateWith, labels.reportContent],
      ],
      [
        'an assistant row without copyable',
        {...textMessage, author: assistant},
        [
          labels.copy,
          labels.regenerate,
          labels.regenerateWith,
          labels.reportContent,
        ],
      ],
      [
        'a system row',
        {...textMessage, author: assistant, metadata: {system: true}},
        [
          labels.copy,
          labels.regenerate,
          labels.regenerateWith,
          labels.reportContent,
        ],
      ],
      [
        'a copyable user row (it has no footer Copy)',
        {...textMessage, metadata: {copyable: true}},
        [labels.copy, labels.edit, labels.reportContent],
      ],
      [
        'a copyable assistant turn',
        {
          author: assistant,
          createdAt: 0,
          id: 'turn',
          type: 'assistant_turn',
          steps: [{content: 'answer'}],
          metadata: {copyable: true},
        },
        [labels.regenerate, labels.regenerateWith, labels.reportContent],
      ],
    ])('lists the items for %s', (_row, message, expected) => {
      const {shown} = openMenuFor(message as MessageType.Any);

      expect(shown).toEqual(expected);
    });

    it('disables Edit on a user row while no model is active', () => {
      const {getByText} = openMenuFor(textMessage);

      let node = getByText(labels.edit);
      while (!node.props.accessibilityState) {
        node = node.parent!;
      }
      expect(node.props.accessibilityState.disabled).toBe(true);
    });

    it('opens the report sheet from Report and closes the menu', () => {
      const utils = openMenuFor({
        ...textMessage,
        author: assistant,
      });
      const {items, UNSAFE_getByType} = utils;
      expect(UNSAFE_getByType(ContentReportSheet).props.isVisible).toBe(false);

      const report = items.find(
        (n: any) => n.props.children === labels.reportContent,
      );
      fireEvent.press(report!);

      expect(UNSAFE_getByType(ContentReportSheet).props.isVisible).toBe(true);
      expect(messageMenu(utils).props.visible).toBe(false);
    });

    const messageMenu = (utils: {UNSAFE_getAllByType: any}) => {
      const menus = utils
        .UNSAFE_getAllByType(Menu)
        .filter(
          (m: any) => m.props.onDismiss && m.props.anchor?.x !== undefined,
        );
      expect(menus).toHaveLength(1);
      return menus[0];
    };

    const isItemDisabled = (items: any[], label: string) => {
      let node = items.find((n: any) => n.props.children === label);
      while (!node.props.accessibilityState) {
        node = node.parent!;
      }
      return node.props.accessibilityState.disabled === true;
    };

    it('enables every assistant item with a model loaded and no stop pending', () => {
      runInAction(() => {
        modelStore.activeModelId = 'test-model-id';
      });
      const {items} = openMenuFor({
        ...textMessage,
        author: assistant,
        metadata: {copyable: true},
      });

      for (const label of [
        labels.regenerate,
        labels.regenerateWith,
        labels.reportContent,
      ]) {
        expect(isItemDisabled(items, label)).toBe(false);
      }
    });

    it('enables Edit on a user row with a model loaded', () => {
      runInAction(() => {
        modelStore.activeModelId = 'test-model-id';
      });
      const {items} = openMenuFor(textMessage);

      expect(isItemDisabled(items, labels.edit)).toBe(false);
    });

    it('copies a user row from the menu and closes it', () => {
      const Clipboard = require('@react-native-clipboard/clipboard');
      (Clipboard.setString as jest.Mock).mockClear();
      const utils = openMenuFor({
        ...textMessage,
        text: 'my question',
        metadata: {copyable: true},
      });
      expect(messageMenu(utils).props.visible).toBe(true);

      fireEvent.press(
        utils.items.find((n: any) => n.props.children === labels.copy)!,
      );

      expect(Clipboard.setString).toHaveBeenCalledWith('my question');
      expect(messageMenu(utils).props.visible).toBe(false);
    });

    it('anchors the menu at the press point and closes it on dismiss', () => {
      const utils = openMenuFor({...textMessage, author: assistant});
      const menu = messageMenu(utils);
      expect(menu.props.visible).toBe(true);
      expect(menu.props.anchor).toEqual({x: 10, y: 20});

      act(() => {
        menu.props.onDismiss();
      });

      expect(messageMenu(utils).props.visible).toBe(false);
    });

    it('opens the menu at {10, 20} with Copy, Edit, Report on a long-press of a user row', () => {
      const utils = openMenuFor(textMessage);

      const menu = messageMenu(utils);
      expect(menu.props.visible).toBe(true);
      expect(menu.props.anchor).toEqual({x: 10, y: 20});
      expect(utils.shown).toEqual([
        labels.copy,
        labels.edit,
        labels.reportContent,
      ]);
    });

    it.each([
      ['without a press point', {nativeEvent: {}}],
      ['with a released event', {nativeEvent: null}],
    ])('opens the menu at the "…" centre on a press %s', (_case, event) => {
      const utils = render(
        <ChatView
          messages={[{...textMessage, author: assistant}]}
          onSendPress={jest.fn()}
          user={user}
        />,
        options,
      );
      const native = utils.UNSAFE_root.find(
        (n: any) =>
          typeof n.instance?.measure === 'function' &&
          n.props.testID === 'message-menu-button',
      ).instance;
      native.measure = (cb: (...args: number[]) => void) =>
        cb(0, 0, 44, 44, 300, 500);

      fireEvent.press(utils.getByTestId('message-menu-button'), event);

      const menu = messageMenu(utils);
      expect(menu.props.visible).toBe(true);
      expect(menu.props.anchor).toEqual({x: 322, y: 522});
    });

    it('opens nothing on a long-press of an assistant row', () => {
      const utils = render(
        <ChatView
          messages={[{...textMessage, author: assistant}]}
          onSendPress={jest.fn()}
          user={user}
        />,
        options,
      );

      holdOn(utils.getByTestId('markdown-content'), {
        nativeEvent: {pageX: 10, pageY: 20},
      });

      expect(messageMenu(utils).props.visible).toBe(false);
    });

    describe('while a run streams', () => {
      afterEach(() => {
        runInAction(() => {
          chatSessionStore.agentUiState = {
            status: 'idle',
            pendingTalentNames: [],
            hitMaxTurns: false,
          };
        });
      });

      it('enables Edit on a user row with an active model', () => {
        runInAction(() => {
          modelStore.activeModelId = 'test-model-id';
          chatSessionStore.agentUiState = {
            status: 'streaming_text',
            pendingTalentNames: [],
            hitMaxTurns: false,
          };
        });
        const question = {
          ...textMessage,
          id: 'question',
          text: 'my question',
          createdAt: 1,
        };
        const utils = render(
          <ChatView
            messages={[
              {
                id: 'newest',
                type: 'assistant_turn',
                author: assistant,
                createdAt: 2,
                steps: [{content: 'reply', partial: true}],
                metadata: {},
              },
              question,
            ]}
            onSendPress={jest.fn()}
            user={user}
          />,
          options,
        );
        const questionMarkdown = utils
          .getAllByTestId('markdown-content')
          .find(
            (n: any) =>
              n.findAll((c: any) => c.props?.markdown === 'my question')
                .length > 0,
          );

        holdOn(questionMarkdown!, {
          nativeEvent: {pageX: 10, pageY: 20},
        });

        expect(messageMenu(utils).props.visible).toBe(true);
        const items = utils.UNSAFE_root.findAll(isMenuItemText);
        expect(isItemDisabled(items, labels.edit)).toBe(false);
      });
    });
  });

  describe('"…" on the active row', () => {
    const options = {withNavigation: true, withBottomSheetProvider: true};
    const assistant = {id: 'assistant'};
    const turn = (
      id: string,
      createdAt: number,
    ): MessageType.AssistantTurn => ({
      id,
      type: 'assistant_turn',
      author: assistant,
      createdAt,
      steps: [{content: `reply ${id}`}],
      metadata: {copyable: true},
    });
    const messages = [
      turn('newest', 3),
      {...textMessage, id: 'question', text: 'reply question', createdAt: 2},
      turn('older', 1),
    ];
    const setStatus = (status: any) =>
      runInAction(() => {
        chatSessionStore.agentUiState = {
          status,
          pendingTalentNames: [],
          hitMaxTurns: false,
        };
      });

    const footerOwner = (button: any) => {
      for (let n = button.parent; n; n = n.parent) {
        const rendered = n.findAll(
          (c: any) => typeof c.props?.markdown === 'string',
        );
        if (rendered.length > 0) {
          return rendered[0].props.markdown.replace('reply ', '');
        }
      }
      return undefined;
    };
    const rowsWithButton = (getAllByTestId: (id: string) => any[]) =>
      getAllByTestId('message-menu-button').map(footerOwner).sort();

    afterEach(() => setStatus('idle'));

    it.each([
      'prefill',
      'streaming_text',
      'generating_tool_call',
      'executing_tool',
    ])('hides the "…" only on the newest row while the run is %s', status => {
      setStatus(status);
      const {getAllByTestId} = render(
        <ChatView messages={messages} onSendPress={jest.fn()} user={user} />,
        options,
      );

      expect(rowsWithButton(getAllByTestId)).toEqual(['older']);
    });

    it.each(['done', 'idle'])(
      'shows the "…" on the newest row once the run is %s',
      endStatus => {
        const chat = () => (
          <ChatView messages={messages} onSendPress={jest.fn()} user={user} />
        );
        setStatus('streaming_text');
        const {getAllByTestId, rerender} = render(chat(), options);
        expect(rowsWithButton(getAllByTestId)).toEqual(['older']);

        // The mock store is not observable; the re-render stands in for the
        // observer reaction the real store triggers.
        setStatus(endStatus);
        rerender(chat());

        expect(rowsWithButton(getAllByTestId)).toEqual(['newest', 'older']);
      },
    );
  });

  describe('increase-context CTA memory estimate', () => {
    afterEach(() => {
      jest.restoreAllMocks();
      runInAction(() => {
        (modelStore as any).activeContextSettings = undefined;
        modelStore.activeModelId = undefined;
        modelStore.models = [];
        modelStore.deviceTier = null;
      });
    });

    it('sizes larger context stops with the state checkpoint budget', () => {
      const memSpy = jest.spyOn(memoryEstimator, 'getModelMemoryRequirement');
      runInAction(() => {
        modelStore.activeModelId = 'swa-model';
        modelStore.models = [
          {id: 'swa-model', name: 'swa', isDownloaded: true} as any,
        ];
        (modelStore as any).activeContextSettings = {n_ctx: 2048};
        modelStore.deviceTier = 'flagship';
      });

      render(<ChatView messages={[]} onSendPress={jest.fn()} user={user} />, {
        withNavigation: true,
        withBottomSheetProvider: true,
      });

      expect(memSpy).toHaveBeenCalledWith(
        expect.objectContaining({id: 'swa-model'}),
        undefined,
        expect.objectContaining({state_cache_budget_mb: 160}),
        undefined,
      );
      const nCtxs = memSpy.mock.calls.map(call => call[2]?.n_ctx);
      expect(nCtxs.some(n => (n ?? 0) > 2048)).toBe(true);
    });

    describe('on a full context', () => {
      const target = {
        id: 'target',
        name: 'target',
        isDownloaded: true,
        defaultDraftModel: 'draft',
        ggufMetadata: {n_embd: 1024},
      } as any;
      const draft = {
        id: 'draft',
        name: 'draft',
        isDownloaded: true,
        ggufMetadata: {n_embd: 1024, nextn_predict_layers: 1, has_nextn: true},
      } as any;
      const originalParams = modelStore.contextInitParams;
      const chat = () => (
        <ChatView messages={[]} onSendPress={jest.fn()} user={user} />
      );
      const options = {withNavigation: true, withBottomSheetProvider: true};

      beforeEach(() => {
        runInAction(() => {
          modelStore.activeModelId = 'target';
          modelStore.models = [target, draft];
          (modelStore as any).activeContextSettings = {n_ctx: 2048};
          modelStore.contextInitParams = {
            ...originalParams,
            speculativeEnabled: false,
          };
          chatSessionStore.lastCompletionResult = {
            used: 2048,
            contextFull: true,
            isRemote: false,
          };
          chatSessionStore.dismissedBannerVariants = new Set();
        });
      });

      afterEach(() => {
        runInAction(() => {
          modelStore.contextInitParams = originalParams;
          chatSessionStore.lastCompletionResult = undefined;
        });
      });

      it('hides the increase button for a model loaded at its position table cap', () => {
        jest
          .spyOn(memoryEstimator, 'getModelMemoryRequirement')
          .mockReturnValue(1e9);
        runInAction(() => {
          modelStore.models = [
            {
              ...target,
              ggufMetadata: {
                ...target.ggufMetadata,
                context_length: 32768,
                pos_embd_rows: 1024,
              },
            },
            draft,
          ];
          (modelStore as any).activeContextSettings = {n_ctx: 1024};
          chatSessionStore.lastCompletionResult = {
            used: 1024,
            contextFull: true,
            isRemote: false,
          };
        });

        const {getByTestId, queryByTestId} = render(chat(), options);

        expect(getByTestId('context-full-banner')).toBeTruthy();
        expect(queryByTestId('context-full-increase')).toBeNull();
      });

      it('hides the increase button when the check is unavailable', () => {
        const memSpy = jest
          .spyOn(memoryEstimator, 'getModelMemoryRequirement')
          .mockReturnValue(1e9);
        const shown = render(chat(), options);
        expect(shown.getByTestId('context-full-banner')).toBeTruthy();
        expect(shown.getByTestId('context-full-increase')).toBeTruthy();
        shown.unmount();

        memSpy.mockImplementation(() => {
          throw new Error('estimator');
        });
        const {getByTestId, queryByTestId} = render(chat(), options);

        expect(getByTestId('context-full-banner')).toBeTruthy();
        expect(queryByTestId('context-full-increase')).toBeNull();
      });

      it('hides the increase button while a TTS engine is loaded and shows it after release', async () => {
        // 4.8 GB fits the 5 GB line alone, not beside the engine.
        jest
          .spyOn(memoryEstimator, 'getModelMemoryRequirement')
          .mockReturnValue(4.8e9);
        const kokoro = {
          id: 'kokoro' as const,
          isInstalled: jest.fn(),
          getVoices: jest.fn(),
          loadInto: jest.fn().mockResolvedValue(undefined),
          play: jest.fn(),
          playStreaming: jest.fn(),
          stop: jest.fn(),
        };
        const {queryByTestId} = render(chat(), options);
        expect(queryByTestId('context-full-increase')).toBeTruthy();

        try {
          await act(() => ttsRuntime.acquire(kokoro, async () => undefined));
          expect(queryByTestId('context-full-increase')).toBeNull();

          await act(() => ttsRuntime.release());
          expect(queryByTestId('context-full-increase')).toBeTruthy();
        } finally {
          ttsRuntime._resetForTests();
        }
      });

      it('re-checks when the paired draft is switched on', () => {
        jest
          .spyOn(memoryEstimator, 'getModelMemoryRequirement')
          .mockImplementation((_model, _projector, _settings, withDraft) =>
            withDraft ? 6e9 : 1e9,
          );
        const {queryByTestId, rerender} = render(chat(), options);
        expect(queryByTestId('context-full-increase')).toBeTruthy();

        runInAction(() => {
          modelStore.contextInitParams = {
            ...modelStore.contextInitParams,
            speculativeEnabled: true,
          };
        });
        rerender(chat());

        expect(queryByTestId('context-full-increase')).toBeNull();
      });
    });
  });
});
