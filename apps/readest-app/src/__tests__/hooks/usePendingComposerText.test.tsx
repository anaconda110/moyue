import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { usePendingComposerText } from '@/hooks/usePendingComposerText';
import { useAIChatStore } from '@/store/aiChatStore';

beforeEach(() => {
  useAIChatStore.setState({ pendingComposerText: null });
});

afterEach(cleanup);

describe('usePendingComposerText', () => {
  test('puts the handed-over question in the composer and clears it', async () => {
    useAIChatStore.setState({ pendingComposerText: 'What happened in chapter 2?' });
    const composer = { setText: vi.fn() };

    renderHook(() => usePendingComposerText(composer));

    await waitFor(() => {
      expect(composer.setText).toHaveBeenCalledWith('What happened in chapter 2?');
    });
    expect(useAIChatStore.getState().pendingComposerText).toBeNull();
  });

  test('waits for the composer before consuming the question', async () => {
    useAIChatStore.setState({ pendingComposerText: 'Ask later' });

    const { rerender } = renderHook(
      ({ composer }: { composer: { setText: (text: string) => void } | null }) =>
        usePendingComposerText(composer),
      { initialProps: { composer: null as { setText: (text: string) => void } | null } },
    );

    expect(useAIChatStore.getState().pendingComposerText).toBe('Ask later');

    const composer = { setText: vi.fn() };
    rerender({ composer });

    await waitFor(() => expect(composer.setText).toHaveBeenCalledWith('Ask later'));
  });
});
