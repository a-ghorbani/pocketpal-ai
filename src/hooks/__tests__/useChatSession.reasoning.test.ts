import {LlamaContext} from 'llama.rn';
import {renderHook, act} from '@testing-library/react-native';

import {textMessage} from '../../../jest/fixtures';
import {sessionFixtures} from '../../../jest/fixtures/chatSessions';
import {
  mockDefaultCompletionParams,
  mockLlamaContextParams,
  modelsList,
  remoteModel,
} from '../../../jest/fixtures/models';

import {useChatSession} from '../useChatSession';

import {chatSessionStore, modelStore, palStore, serverStore} from '../../store';
import {REASONING_BUDGET_MESSAGE} from '../../utils/reasoningBudget';

const mockAssistant = {id: 'assistant-1'};

// Capture the params handed to the engine so we can assert the reasoning wire.
const captureCompletionParams = (): {current: any} => {
  const captured: {current: any} = {current: undefined};
  if (modelStore.context) {
    modelStore.context.completion = jest
      .fn()
      .mockImplementation((params, _onData) => {
        captured.current = params;
        return Promise.resolve({
          text: 'ok',
          content: 'ok',
          timings: {total: 100},
        });
      });
  }
  return captured;
};

const setSettings = (overrides: Record<string, any>) => {
  (
    chatSessionStore.getCurrentCompletionSettings as jest.Mock
  ).mockResolvedValue({...mockDefaultCompletionParams, ...overrides});
};

beforeEach(() => {
  jest.clearAllMocks();
  palStore.pals = [] as any;
  chatSessionStore.sessions = sessionFixtures as any;
  chatSessionStore.activeSessionId = 'session-1';
  modelStore.models = modelsList as any;
  modelStore.activeModelId = undefined;
  modelStore.context = new LlamaContext(mockLlamaContextParams);
  modelStore.engine = {
    completion: jest.fn((params, onData) =>
      modelStore.context!.completion(params, onData),
    ),
    stopCompletion: jest.fn(async () => {
      await modelStore.context?.stopCompletion();
    }),
  } as any;
  serverStore.remoteReasoning = {};
});

jest
  .spyOn(require('../../utils/chat'), 'applyChatTemplate')
  .mockImplementation(async () => 'mocked prompt');

const send = async () => {
  const {result} = renderHook(() =>
    useChatSession({current: null}, textMessage.author, mockAssistant),
  );
  await act(async () => {
    await result.current.handleSendPress(textMessage);
  });
};

describe('useChatSession reasoning wire (local)', () => {
  it('axis-1 ON keeps reasoning_format auto, no enable_thinking kwarg', async () => {
    setSettings({enable_thinking: true});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.reasoning_format).toBe('auto');
    expect(
      captured.current.chat_template_kwargs?.enable_thinking,
    ).toBeUndefined();
  });

  it('axis-1 OFF emits enable_thinking:false + reasoning_format auto', async () => {
    setSettings({enable_thinking: false});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.reasoning_format).toBe('auto');
    expect(captured.current.chat_template_kwargs?.enable_thinking).toBe(false);
  });

  it('non-reasoning model: reasoning_format auto (no-op) but no enable_thinking hint', async () => {
    // reasoning_format is always 'auto' (a no-op for non-reasoning models, and
    // the value that prevents raw channel/think markers leaking into content);
    // the enable_thinking:false hint is still withheld from isReasoning:'no'.
    setSettings({enable_thinking: false});
    const model = {
      ...(modelsList as any)[0],
      reasoning: {
        isReasoning: 'no' as const,
        source: 'user' as const,
        supportsEffort: false,
        effortValues: [],
        effortSource: 'none' as const,
      },
    };
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.reasoning_format).toBe('auto');
    expect(
      captured.current.chat_template_kwargs?.enable_thinking,
    ).toBeUndefined();
  });

  const useGradedModel = (effortValues: string[]) => {
    const model = {
      ...(modelsList as any)[0],
      reasoning: {
        isReasoning: 'yes' as const,
        source: 'user' as const,
        supportsEffort: effortValues.length > 0,
        effortValues,
        effortSource: 'user' as const,
      },
    };
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
  };

  it('axis-2 effort emits chat_template_kwargs.reasoning_effort', async () => {
    setSettings({
      enable_thinking: true,
      reasoning: {enabled: true, effort: 'high'},
    });
    useGradedModel(['low', 'medium', 'high']);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.chat_template_kwargs?.reasoning_effort).toBe(
      'high',
    );
  });

  it('sends an unsupported stored effort as the nearest lower supported one', async () => {
    setSettings({
      enable_thinking: true,
      reasoning: {enabled: true, effort: 'xhigh'},
    });
    useGradedModel(['low', 'medium', 'high']);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.chat_template_kwargs?.reasoning_effort).toBe(
      'high',
    );
    expect(captured.current.reasoning).toEqual({
      enabled: true,
      effort: 'high',
    });
  });

  it('sends no effort to a model that does not grade effort', async () => {
    setSettings({
      enable_thinking: true,
      reasoning: {enabled: true, effort: 'xhigh'},
    });
    useGradedModel([]);
    const captured = captureCompletionParams();
    await send();
    expect(
      captured.current.chat_template_kwargs?.reasoning_effort,
    ).toBeUndefined();
    expect(captured.current.reasoning).toEqual({enabled: true});
  });

  it('does not strip reasoning: no removeThinkingParts on displayed output (include_thinking unchanged)', async () => {
    // include_thinking_in_context controls only the SENT context; with it left
    // at its default (true) the assistant content is forwarded untouched.
    setSettings({enable_thinking: false, include_thinking_in_context: true});
    const captured = captureCompletionParams();
    await send();
    // No client-side reasoning-display suppression is added to the params.
    expect(captured.current).not.toHaveProperty('strip_reasoning');
    expect(captured.current.reasoning_format).toBe('auto');
  });
});

describe('useChatSession learn-from-stream', () => {
  it('records reasoning observed on the first reasoning token', async () => {
    setSettings({enable_thinking: true});
    const spy = jest.spyOn(modelStore, 'recordReasoningObserved');
    // Active model whose resolver says not-yes (unknown), so the learn path fires.
    const model = {...(modelsList as any)[0], reasoning: undefined};
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
    if (modelStore.context) {
      modelStore.context.completion = jest
        .fn()
        .mockImplementation((_params, onData) => {
          onData?.({token: 'x', reasoning_content: 'thinking...'});
          return Promise.resolve({text: 'ok', content: 'ok', timings: {}});
        });
    }
    await send();
    expect(spy).toHaveBeenCalledWith(model.id);
    spy.mockRestore();
  });
});

describe('useChatSession reasoning budget', () => {
  const useLocalModel = (isReasoning: 'yes' | 'no' = 'yes') => {
    const model = {
      ...(modelsList as any)[0],
      reasoning: {
        isReasoning,
        source: 'user' as const,
        supportsEffort: false,
        effortValues: [],
        effortSource: 'none' as const,
      },
    };
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
  };

  const loadWindow = (nCtx: number | undefined) => {
    modelStore.activeContextSettings =
      nCtx === undefined ? undefined : ({n_ctx: nCtx} as any);
  };

  const expectNoBudget = (params: any) => {
    expect(params).not.toHaveProperty('thinking_budget_tokens');
    expect(params).not.toHaveProperty('thinking_budget_message');
  };

  afterEach(() => {
    loadWindow(undefined);
    serverStore.remoteCaps = {};
  });

  it('sends half the loaded window and the wrap-up message with thinking on', async () => {
    setSettings({enable_thinking: true});
    useLocalModel();
    loadWindow(2048);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.thinking_budget_tokens).toBe(1024);
    expect(captured.current.thinking_budget_message).toBe(
      REASONING_BUDGET_MESSAGE,
    );
    expect(
      captured.current.chat_template_kwargs?.enable_thinking,
    ).toBeUndefined();
  });

  it('reads the loaded window, not a context size waiting for the next load', async () => {
    setSettings({enable_thinking: true});
    useLocalModel();
    loadWindow(4096);
    const pendingNCtx = modelStore.contextInitParams.n_ctx;
    modelStore.contextInitParams.n_ctx = 8192;
    const captured = captureCompletionParams();
    await send();
    modelStore.contextInitParams.n_ctx = pendingNCtx;
    expect(captured.current.thinking_budget_tokens).toBe(2048);
  });

  it('keeps the graded effort alongside the reasoning budget', async () => {
    setSettings({
      enable_thinking: true,
      reasoning: {enabled: true, effort: 'high'},
    });
    const model = {
      ...(modelsList as any)[0],
      reasoning: {
        isReasoning: 'yes' as const,
        source: 'user' as const,
        supportsEffort: true,
        effortValues: ['low', 'medium', 'high'],
        effortSource: 'user' as const,
      },
    };
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
    loadWindow(2048);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.thinking_budget_tokens).toBe(1024);
    expect(captured.current.chat_template_kwargs?.reasoning_effort).toBe(
      'high',
    );
  });

  it('sends no reasoning budget with thinking off, and still the off hint', async () => {
    setSettings({enable_thinking: false});
    useLocalModel();
    loadWindow(2048);
    const captured = captureCompletionParams();
    await send();
    expectNoBudget(captured.current);
    expect(captured.current.chat_template_kwargs?.enable_thinking).toBe(false);
  });

  it('sends no reasoning budget on a spoken send', async () => {
    setSettings({enable_thinking: true});
    useLocalModel();
    loadWindow(2048);
    const captured = captureCompletionParams();
    const {result} = renderHook(() =>
      useChatSession({current: null}, textMessage.author, mockAssistant),
    );
    await act(async () => {
      await result.current.handleSendPress(textMessage, {spoken: true});
    });
    expectNoBudget(captured.current);
    expect(captured.current.chat_template_kwargs?.enable_thinking).toBe(false);
  });

  it('sends no reasoning budget to a model that does not reason', async () => {
    setSettings({enable_thinking: true});
    useLocalModel('no');
    loadWindow(2048);
    const captured = captureCompletionParams();
    await send();
    expectNoBudget(captured.current);
  });

  it('sends no reasoning budget when no window is loaded', async () => {
    setSettings({enable_thinking: true});
    useLocalModel();
    loadWindow(undefined);
    const captured = captureCompletionParams();
    await send();
    expectNoBudget(captured.current);
  });

  it('sends no reasoning budget to a remote model, even with a known window', async () => {
    setSettings({enable_thinking: true});
    modelStore.models = [remoteModel] as any;
    modelStore.activeModelId = remoteModel.id;
    serverStore.remoteCaps = {[remoteModel.id]: {contextLength: 4096}};
    expect(modelStore.activeModelCaps.effectiveContextLength).toBe(4096);
    const captured = captureCompletionParams();
    await send();
    expectNoBudget(captured.current);
  });

  it.each([
    ['thinking off', false, 2048],
    ['no loaded window', true, undefined],
  ])(
    'drops a reasoning budget arriving from settings (%s)',
    async (_case, enableThinking, nCtx) => {
      setSettings({
        enable_thinking: enableThinking,
        thinking_budget_tokens: 99,
        thinking_budget_message: 'stored',
      });
      useLocalModel();
      loadWindow(nCtx);
      const captured = captureCompletionParams();
      await send();
      expectNoBudget(captured.current);
    },
  );

  it('leaves the stored settings without a reasoning budget', async () => {
    const stored = {...mockDefaultCompletionParams, enable_thinking: true};
    (
      chatSessionStore.getCurrentCompletionSettings as jest.Mock
    ).mockResolvedValue(stored);
    useLocalModel();
    loadWindow(2048);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.thinking_budget_tokens).toBe(1024);
    expect(stored).not.toHaveProperty('thinking_budget_tokens');
    expect(stored).not.toHaveProperty('thinking_budget_message');
  });
});
