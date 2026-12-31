import {buildSeraphyxRequest, isOfflineEnglishVoice} from '../request';

describe('Seraphyx request', () => {
  it('bounds conversation and adds the personality', () => {
    const history = Array.from({length: 20}, () => ({
      role: 'user' as const,
      content: 'previous',
    }));
    const request = buildSeraphyxRequest('chat', ' Hello ', history);
    expect(request.messages).toHaveLength(10);
    expect(request.messages[0].content).toContain('Seraphyx');
    expect(request.messages[9]).toEqual({role: 'user', content: 'Hello'});
    expect(request.chat_template_kwargs.enable_thinking).toBe(false);
  });

  it('isolates translation from prior conversation', () => {
    const request = buildSeraphyxRequest('translate', 'Bonjour', [
      {role: 'assistant', content: 'private history'},
    ]);
    expect(request.messages).toHaveLength(2);
    expect(request.messages[0].content).toContain('Translate');
    expect(request.messages[1].content).toBe('Bonjour');
    expect(request.temperature).toBe(0.1);
  });

  it('rejects blank and oversized input', () => {
    expect(() => buildSeraphyxRequest('chat', ' ', [])).toThrow();
    expect(() => buildSeraphyxRequest('chat', 'x'.repeat(4001), [])).toThrow();
  });

  it('accepts only English system voices not flagged network-only', () => {
    expect(isOfflineEnglishVoice({engine: 'system', language: 'en-US'})).toBe(
      true,
    );
    expect(
      isOfflineEnglishVoice({
        engine: 'system',
        language: 'en-US',
        requiresNetwork: true,
      }),
    ).toBe(false);
    expect(isOfflineEnglishVoice({engine: 'system', language: 'fr-FR'})).toBe(
      false,
    );
    expect(isOfflineEnglishVoice({engine: 'kokoro', language: 'en'})).toBe(
      false,
    );
  });
});
