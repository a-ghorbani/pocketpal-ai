import {constants} from 'node:buffer';

import {OpenAICompletionEngine} from '../../../api/completionEngines';
import type {ApiCompletionParams} from '../../../utils/completionTypes';
import {runAgent} from '../AgentRunner';
import type {AgentEvent} from '../AgentRunner.types';

const MARKER = '<tool_call>';

class StreamXHR {
  static HEADERS_RECEIVED = 2;
  static DONE = 4;
  static last: StreamXHR;
  responseText = '';
  readyState = 0;
  status = 0;
  onreadystatechange?: () => void;
  onprogress?: () => void;
  onload?: () => void;
  constructor() {
    StreamXHR.last = this;
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {}
}

type Delta = {content?: string; reasoning_content?: string};

async function streamRemoteReply(
  deltas: Delta[],
  triggerMarkers = [MARKER],
): Promise<AgentEvent[]> {
  const run = runAgent({
    engine: new OpenAICompletionEngine({
      url: 'http://localhost:1234',
      remoteModelId: 'test-model',
      serverType: 'unknown',
    }),
    initialParams: {
      messages: [{role: 'user', content: 'Hi'}],
    } as ApiCompletionParams,
    allowedTalentNames: [],
    talentLookup: () => undefined,
    messageId: 'msg',
    triggerMarkers,
  });
  const collected = (async () => {
    const events: AgentEvent[] = [];
    for await (const event of run) {
      events.push(event);
    }
    return events;
  })();
  await new Promise(resolve => setImmediate(resolve));

  const xhr = StreamXHR.last;
  xhr.readyState = StreamXHR.HEADERS_RECEIVED;
  xhr.status = 200;
  xhr.onreadystatechange?.();
  for (const delta of deltas) {
    xhr.responseText += `data: ${JSON.stringify({choices: [{delta}]})}\n\n`;
    xhr.onprogress?.();
  }
  xhr.readyState = StreamXHR.DONE;
  xhr.onload?.();
  return collected;
}

const longestScanned = (spy: jest.SpyInstance) =>
  spy.mock.contexts.reduce<number>(
    (longest, text, i) =>
      spy.mock.calls[i][0] === MARKER
        ? Math.max(longest, String(text).length)
        : longest,
    0,
  );

describe('runAgent on a long remote reply', () => {
  const originalXHR = global.XMLHttpRequest;

  beforeEach(() => {
    (global as any).XMLHttpRequest = StreamXHR;
  });

  afterEach(() => {
    global.XMLHttpRequest = originalXHR;
    jest.restoreAllMocks();
  });

  it('scans no more text than the reply holds', async () => {
    const deltas = Array.from({length: 500}, () => ({content: 'abcd'}));
    const includes = jest.spyOn(String.prototype, 'includes');

    await streamRemoteReply(deltas);

    expect(longestScanned(includes)).toBe(2000);
  });

  it('scans no more text than the reply holds when reasoning follows content', async () => {
    const includes = jest.spyOn(String.prototype, 'includes');

    await streamRemoteReply([
      {content: 'abcd'},
      ...Array.from({length: 500}, () => ({reasoning_content: 'wxyz'})),
    ]);

    expect(longestScanned(includes)).toBe(4);
  });

  it('does not report a marker the reply never contains', async () => {
    const events = await streamRemoteReply([
      {content: 'call> ends a tag, <tool_'},
      {content: 'box> is another'},
    ]);

    expect(events.filter(e => e.type === 'token')).toHaveLength(2);
    expect(events.filter(e => e.type === 'marker_seen')).toHaveLength(0);
  });

  it('finishes when the snapshots add up to more than the longest string', async () => {
    const content = 'x'.repeat(1_000_000);
    const snapshots = Math.ceil(constants.MAX_STRING_LENGTH / content.length);
    const deltas = [
      {content},
      ...Array.from({length: snapshots}, () => ({content: 'x'})),
    ];

    const events = await streamRemoteReply(deltas, []);

    expect(snapshots).toBeGreaterThan(1);
    expect(events.filter(e => e.type === 'token')).toHaveLength(snapshots + 1);
    expect(events[events.length - 1].type).toBe('run_finished');
  });
});
