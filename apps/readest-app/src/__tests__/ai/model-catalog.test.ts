// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { fetchModelsMock } = vi.hoisted(() => ({ fetchModelsMock: vi.fn() }));

vi.mock('@/services/ai/providers/OpenRouterProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/ai/providers/OpenRouterProvider')>()),
  fetchOpenRouterModels: fetchModelsMock,
}));

import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { clearModelCatalogCache, listChatModels } from '@/services/ai/modelCatalog';
import type { AISettings } from '@/services/ai/types';

const base: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true };

describe('listChatModels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearModelCatalogCache();
  });

  test('AI Gateway lists its known models without a network call', async () => {
    const models = await listChatModels({
      ...base,
      provider: 'ai-gateway',
      aiGatewayApiKey: 'test-key',
    });

    expect(models.map((m) => m.id)).toContain('google/gemini-2.5-flash-lite');
    expect(fetchModelsMock).not.toHaveBeenCalled();
  });

  test('Ollama lists the models its server reports', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ models: [{ name: 'llama3.2:latest' }, { name: 'qwen2.5:7b' }] }),
      })),
    );

    const models = await listChatModels({ ...base, provider: 'ollama' });

    expect(models.map((m) => m.id)).toEqual(['llama3.2:latest', 'qwen2.5:7b']);
    vi.unstubAllGlobals();
  });

  test('OpenAI-compatible lists the endpoint models and keeps their labels', async () => {
    fetchModelsMock.mockResolvedValue([{ id: 'sensenova-6.9-flash', name: 'SenseNova 6.9 Flash' }]);

    const models = await listChatModels({
      ...base,
      provider: 'openrouter',
      openrouterApiKey: 'test-key',
    });

    expect(fetchModelsMock).toHaveBeenCalledWith(base.openrouterBaseUrl, 'test-key', undefined);
    expect(models).toEqual([{ id: 'sensenova-6.9-flash', label: 'SenseNova 6.9 Flash' }]);
  });

  test('OpenAI-compatible without a key lists nothing', async () => {
    const models = await listChatModels({
      ...base,
      provider: 'openrouter',
      openrouterApiKey: '',
    });

    expect(models).toEqual([]);
    expect(fetchModelsMock).not.toHaveBeenCalled();
  });

  test('caches per endpoint and retries after a failure', async () => {
    fetchModelsMock.mockRejectedValueOnce(new Error('offline'));
    const settings: AISettings = { ...base, provider: 'openrouter', openrouterApiKey: 'test-key' };

    expect(await listChatModels(settings)).toEqual([]);

    fetchModelsMock.mockResolvedValue([{ id: 'sensenova-6.9-flash' }]);
    expect((await listChatModels(settings)).map((m) => m.id)).toEqual(['sensenova-6.9-flash']);
    expect((await listChatModels(settings)).map((m) => m.id)).toEqual(['sensenova-6.9-flash']);
    expect(fetchModelsMock).toHaveBeenCalledTimes(2);
  });
});
