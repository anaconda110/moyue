import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';

/**
 * AI providers need to call arbitrary third-party HTTP endpoints
 * (OpenRouter, OpenAI-compatible proxies, self-hosted Ollama, internal
 * LLM gateways, etc.). In a browser/webview context the standard
 * `window.fetch` is subject to CORS preflight rules AND — on Android —
 * the platform's cleartext-traffic policy. Neither restriction makes
 * sense for an AI provider call: the user explicitly typed the endpoint
 * URL into our settings and authenticated to it themselves, so we want
 * the same semantics as `curl` or `reqwest` (raw HTTP, no Origin header,
 * no preflight, no cleartext block).
 *
 * `@tauri-apps/plugin-http` gives us exactly that: the request is sent
 * from the Rust side via reqwest, bypassing the renderer entirely. We
 * expose a single helper so every provider goes through the same
 * decision rather than each file re-implementing the platform check.
 *
 * For web builds (no Tauri runtime) we fall back to `window.fetch` and
 * rely on the upstream server to send the right `Access-Control-Allow-*`
 * headers — there is no alternative in that environment.
 */
export const getAIFetch = (): typeof fetch => {
  if (isTauriAppPlatform()) {
    // tauriFetch matches the standard `fetch` signature, so ai-sdk
    // providers can take it directly via their `fetch` option.
    return tauriFetch as unknown as typeof fetch;
  }
  return window.fetch.bind(window);
};

/**
 * Wrap a fetch so every `/chat/completions` JSON body asks the model for a
 * bare JSON object with reasoning turned off.
 *
 * `@ai-sdk/openai-compatible` only forwards a fixed set of provider options
 * (`user`, `reasoningEffort`, `textVerbosity`, `strictJsonSchema`); unknown
 * keys are stripped before the request is built, so fields like `thinking`
 * and `response_format` have to be injected at the transport.
 *
 * Only providers that opt in use this wrapper — digest calls go through it,
 * ordinary chat does not.
 */
export const withForcedJsonBody = (baseFetch: typeof fetch): typeof fetch => {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body !== 'string') return baseFetch(input, init);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      return baseFetch(input, init);
    }
    body['thinking'] = { type: 'disabled' };
    body['response_format'] = { type: 'json_object' };
    return baseFetch(input, { ...init, body: JSON.stringify(body) });
  }) as typeof fetch;
};

/**
 * Wrap a fetch so every `/chat/completions` JSON body turns reasoning off,
 * without forcing a JSON response format.
 *
 * Analysis calls need this for reasoning models: reasoning tokens are billed
 * against `maxOutputTokens`, and a long chapter can spend the whole budget
 * thinking and return a completion whose `content` is empty (or absent) with
 * `finish_reason: "length"`. The model then looks like it "returned nothing".
 * Digest calls use {@link withForcedJsonBody} for the same reason plus JSON.
 */
export const withThinkingDisabled = (baseFetch: typeof fetch): typeof fetch => {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body !== 'string') return baseFetch(input, init);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      return baseFetch(input, init);
    }
    body['thinking'] = { type: 'disabled' };
    return baseFetch(input, { ...init, body: JSON.stringify(body) });
  }) as typeof fetch;
};
