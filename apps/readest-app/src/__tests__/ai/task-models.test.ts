import { describe, expect, test } from 'vitest';

import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { withTaskModel } from '@/services/ai/taskModels';
import type { AISettings } from '@/services/ai/types';

const base: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true, provider: 'openrouter' };

describe('withTaskModel', () => {
  test('sets the chat model for the current provider and keeps its other tasks', () => {
    const settings = withTaskModel(
      { ...base, taskModels: { openrouter: { digest: 'digest-model' } } },
      'chat',
      'sensenova-6.9-flash',
    );

    expect(settings.taskModels).toEqual({
      openrouter: { digest: 'digest-model', chat: 'sensenova-6.9-flash' },
    });
  });

  test('does not touch another provider’s models', () => {
    const settings = withTaskModel(
      { ...base, taskModels: { ollama: { chat: 'llama3.2' } } },
      'chat',
      'sensenova-6.9-flash',
    );

    expect(settings.taskModels).toEqual({
      ollama: { chat: 'llama3.2' },
      openrouter: { chat: 'sensenova-6.9-flash' },
    });
  });

  test('removes the override and the empty provider entry', () => {
    const settings = withTaskModel(
      { ...base, taskModels: { openrouter: { chat: 'sensenova-6.9-flash' } } },
      'chat',
      null,
    );

    expect(settings.taskModels).toEqual({});
  });

  test('keeps a provider entry that still has other tasks', () => {
    const settings = withTaskModel(
      {
        ...base,
        taskModels: { openrouter: { chat: 'sensenova-6.9-flash', digest: 'digest-model' } },
      },
      'chat',
      null,
    );

    expect(settings.taskModels).toEqual({ openrouter: { digest: 'digest-model' } });
  });
});
