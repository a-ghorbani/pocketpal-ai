import * as React from 'react';

import {textMessage, user} from '../../../../jest/fixtures';
import {ChatView} from '../ChatView';
import {render} from '../../../../jest/test-utils';

jest.useFakeTimers();

jest.mock('../../ChatEmptyPlaceholder', () => ({
  ChatEmptyPlaceholder: jest.fn(() => null),
}));

const chatListNodes = (root: any) =>
  root.findAll(
    (n: any) =>
      n.props &&
      n.props.keyboardDismissMode !== undefined &&
      Array.isArray(n.props.data),
  );

describe('ChatView focus scrolling', () => {
  it('keeps a focused reply from scrolling the inverted chat list', () => {
    const messages = [
      textMessage,
      {
        ...textMessage,
        createdAt: 1,
        id: 'assistant-turn',
        author: {id: 'assistant-id'},
        text: 'selectable assistant reply',
        status: 'delivered' as const,
      },
    ];
    const {UNSAFE_root} = render(
      <ChatView messages={messages} onSendPress={jest.fn()} user={user} />,
      {withSafeArea: true, withNavigation: true, withBottomSheetProvider: true},
    );

    const lists = chatListNodes(UNSAFE_root);
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((n: any) => n.props.inverted === true)).toBe(true);
    expect(lists.every((n: any) => n.props.scrollsChildToFocus === false)).toBe(
      true,
    );
  });
});
