// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { listChatModelsMock, settingsState } = vi.hoisted(() => ({
  listChatModelsMock: vi.fn(),
  settingsState: { current: null as unknown },
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/DropdownContext', () => ({ useDropdownContext: () => null }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => undefined }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: (selector: (state: { safeAreaInsets: Record<string, number> }) => unknown) =>
    selector({ safeAreaInsets: {} }),
}));
vi.mock('@/services/ai/modelCatalog', () => ({ listChatModels: listChatModelsMock }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: settingsState.current,
    setSettings: vi.fn(),
    saveSettings: vi.fn(),
  }),
}));

import ChatModelMenu from '@/app/reader/components/notebook/ChatModelMenu';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';

const openrouterSettings: AISettings = {
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'openrouter',
  openrouterApiKey: 'test-key',
  openrouterModel: 'sensenova-6.9-flash',
};

beforeEach(() => {
  listChatModelsMock.mockReset();
  listChatModelsMock.mockResolvedValue([{ id: 'sensenova-6.9-flash' }]);
});

afterEach(cleanup);

it('shows the chat task model when one is set', async () => {
  const aiSettings = { ...openrouterSettings, taskModels: { openrouter: { chat: 'chat-model' } } };
  settingsState.current = { aiSettings };

  render(<ChatModelMenu aiSettings={aiSettings} />);

  expect(screen.getByText('chat-model')).toBeTruthy();
  await expect(listChatModelsMock.mock.calls.length).toBeGreaterThan(0);
});

it('falls back to the provider model when the task has none', () => {
  settingsState.current = { aiSettings: openrouterSettings };

  render(<ChatModelMenu aiSettings={openrouterSettings} />);

  expect(screen.getByText('sensenova-6.9-flash')).toBeTruthy();
});
