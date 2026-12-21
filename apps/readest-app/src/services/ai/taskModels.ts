import type { AISettings, AITask } from './types';

/**
 * The settings with one task's model override set, or cleared when
 * `modelId` is null, for the provider in use. Clearing the last override of
 * a provider drops its entry so the map stays empty rather than `{}`-valued.
 */
export function withTaskModel(
  settings: AISettings,
  task: AITask,
  modelId: string | null,
): AISettings {
  const taskModels = { ...(settings.taskModels ?? {}) };
  const forProvider = { ...(taskModels[settings.provider] ?? {}) };
  if (modelId) forProvider[task] = modelId;
  else delete forProvider[task];
  if (Object.keys(forProvider).length > 0) taskModels[settings.provider] = forProvider;
  else delete taskModels[settings.provider];
  return { ...settings, taskModels };
}
