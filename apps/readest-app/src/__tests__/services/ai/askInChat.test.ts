// @vitest-environment node
import { beforeEach, describe, expect, test } from 'vitest';

import { askInChat } from '@/services/ai/askInChat';
import { useAIChatStore } from '@/store/aiChatStore';
import { useNotebookStore } from '@/store/notebookStore';

beforeEach(() => {
  useAIChatStore.setState({ pendingComposerText: null });
  useNotebookStore.setState({ notebookActiveTab: 'notes', isNotebookVisible: false });
});

describe('askInChat', () => {
  test('opens the AI tab with the question waiting in the composer', () => {
    askInChat('What happened in this chapter?');

    expect(useAIChatStore.getState().pendingComposerText).toBe('What happened in this chapter?');
    expect(useNotebookStore.getState().notebookActiveTab).toBe('ai');
    expect(useNotebookStore.getState().isNotebookVisible).toBe(true);
  });
});
