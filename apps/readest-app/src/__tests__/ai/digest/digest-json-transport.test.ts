// @vitest-environment jsdom
import { generateText } from 'ai';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { callDigestModel } from '@/services/ai/digest/generate';
import { AIGatewayProvider } from '@/services/ai/providers/AIGatewayProvider';
import { OllamaProvider } from '@/services/ai/providers/OllamaProvider';
import { OpenRouterProvider } from '@/services/ai/providers/OpenRouterProvider';
import type { AIProvider, AISettings } from '@/services/ai/types';
import { withForcedJsonBody } from '@/services/ai/utils/httpFetch';

const OPENROUTER: AISettings = {
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'openrouter',
  openrouterApiKey: 'test-key',
  openrouterBaseUrl: 'http://gateway.test/v1',
  openrouterModel: 'sensenova-6.8-flash',
};

const CHAPTER_JSON = JSON.stringify({
  summary: 'The hero leaves home.',
  characters: [],
  events: [],
  foreshadowing: { planted: [], paid: [] },
  quotes: [],
});

function openAiCompletion(content: string) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 1,
    model: 'sensenova-6.8-flash',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function ollamaChat(content: string) {
  return {
    model: 'llama3.2',
    created_at: '2026-01-01T00:00:00Z',
    message: { role: 'assistant', content },
    done: true,
    done_reason: 'stop',
    prompt_eval_count: 10,
    eval_count: 5,
  };
}

const bodies: Record<string, unknown>[] = [];

/** Stub the transport before a provider is built: `getAIFetch()` binds it there. */
function stubTransport(payload: unknown) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body === 'string') {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  window.fetch = fetchMock as unknown as typeof fetch;
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  bodies.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('digest requests force JSON and disable thinking', () => {
  test('the structured model puts response_format and thinking on the wire', async () => {
    stubTransport(openAiCompletion('{"ok":true}'));
    const provider = new OpenRouterProvider(OPENROUTER);

    await generateText({
      model: provider.getStructuredModel(),
      prompt: 'Reply with a JSON object.',
    });

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      thinking: { type: 'disabled' },
      response_format: { type: 'json_object' },
    });
  });

  test('ordinary chat through the same provider is untouched', async () => {
    stubTransport(openAiCompletion('hello'));
    const provider = new OpenRouterProvider(OPENROUTER);

    await generateText({ model: provider.getModel(), prompt: 'hello' });

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty('thinking');
    expect(bodies[0]).not.toHaveProperty('response_format');
  });

  test('a digest call carries the JSON fields and the 4096-token budget', async () => {
    stubTransport(openAiCompletion(CHAPTER_JSON));

    const text = await callDigestModel({ settings: OPENROUTER, prompt: 'Digest the chapter.' });

    expect(text).toBe(CHAPTER_JSON);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      max_tokens: 4096,
      thinking: { type: 'disabled' },
      response_format: { type: 'json_object' },
    });
  });

  test('providers without a structured model keep their normal request body', async () => {
    stubTransport(ollamaChat(CHAPTER_JSON));
    const ollamaSettings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'ollama',
      ollamaBaseUrl: 'http://ollama.test',
    };

    await callDigestModel({ settings: ollamaSettings, prompt: 'Digest the chapter.' });

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty('thinking');
    expect(bodies[0]).not.toHaveProperty('response_format');
    const ollama: AIProvider = new OllamaProvider(ollamaSettings);
    const gateway: AIProvider = new AIGatewayProvider({
      ...DEFAULT_AI_SETTINGS,
      aiGatewayApiKey: 'k',
    });
    expect(ollama.getStructuredModel).toBeUndefined();
    expect(gateway.getStructuredModel).toBeUndefined();
  });
});

describe('withForcedJsonBody', () => {
  test('injects the fields into a JSON body and leaves the rest alone', async () => {
    const original = { model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 };
    const seen: Record<string, unknown>[] = [];
    const baseFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(JSON.parse(init!.body as string) as Record<string, unknown>);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    await withForcedJsonBody(baseFetch)('http://gateway.test/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify(original),
    });

    expect(seen[0]).toEqual({
      ...original,
      thinking: { type: 'disabled' },
      response_format: { type: 'json_object' },
    });
  });

  test('passes non-JSON bodies through untouched', async () => {
    const baseFetch = vi.fn(async () => new Response('{}', { status: 200 }));
    const body = new FormData();

    await withForcedJsonBody(baseFetch as unknown as typeof fetch)('http://gateway.test/upload', {
      method: 'POST',
      body,
    });

    expect(baseFetch).toHaveBeenCalledWith('http://gateway.test/upload', {
      method: 'POST',
      body,
    });
  });
});
