import { GATEWAY_MODELS } from './constants';
import { fetchOpenRouterModels } from './providers/OpenRouterProvider';
import type { AISettings } from './types';
import { getAIFetch } from './utils/httpFetch';

/** One model a provider can run, as the pickers show it. */
export interface ModelChoice {
  id: string;
  label?: string;
}

/**
 * Model lists come from a network round-trip, and the chat picker asks for
 * them on every open. One promise per provider endpoint keeps that to one
 * request; a failed load is dropped so the next open tries again.
 */
const catalog = new Map<string, Promise<ModelChoice[]>>();

const cacheKey = (settings: AISettings): string => {
  switch (settings.provider) {
    case 'ollama':
      return `ollama:${settings.ollamaBaseUrl}`;
    case 'ai-gateway':
      return 'ai-gateway';
    case 'openrouter':
      return `openrouter:${settings.openrouterBaseUrl}:${settings.openrouterApiKey ? 'auth' : 'anon'}`;
  }
};

/** Forget what was loaded, e.g. after the endpoint or key changes. */
export function clearModelCatalogCache(): void {
  catalog.clear();
}

export function listChatModels(settings: AISettings, signal?: AbortSignal): Promise<ModelChoice[]> {
  const key = cacheKey(settings);
  const cached = catalog.get(key);
  if (cached) return cached;
  const pending = load(settings, signal).catch(() => {
    catalog.delete(key);
    return [] as ModelChoice[];
  });
  catalog.set(key, pending);
  return pending;
}

async function load(settings: AISettings, signal?: AbortSignal): Promise<ModelChoice[]> {
  switch (settings.provider) {
    case 'ai-gateway':
      return Object.values(GATEWAY_MODELS).map((id) => ({ id }));
    case 'ollama': {
      const response = await getAIFetch()(`${settings.ollamaBaseUrl}/api/tags`, { signal });
      if (!response.ok) throw new Error(`Failed to list Ollama models: ${response.status}`);
      const data = (await response.json()) as { models?: { name?: string }[] };
      return (data.models ?? [])
        .filter((model): model is { name: string } => Boolean(model.name))
        .map((model) => ({ id: model.name }));
    }
    case 'openrouter': {
      if (!settings.openrouterApiKey) return [];
      const models = await fetchOpenRouterModels(
        settings.openrouterBaseUrl || '',
        settings.openrouterApiKey,
        signal,
      );
      return models.map((model) =>
        model.name ? { id: model.id, label: model.name } : { id: model.id },
      );
    }
    default:
      return [];
  }
}
