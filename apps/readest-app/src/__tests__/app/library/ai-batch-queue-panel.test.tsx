// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
// The keydown hook pulls in EnvContext; the panel's own wiring is independent.
vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => ({ current: null }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import AiBatchQueuePanel from '@/app/library/components/AiBatchQueuePanel';
import { useLibraryAiStore } from '@/store/libraryAiStore';
import type { AiBatchJob } from '@/services/ai/libraryAiBatch';

const job = (patch: Partial<AiBatchJob>): AiBatchJob => ({
  bookHash: 'a',
  bookTitle: 'Book A',
  status: 'queued',
  indexDone: false,
  digestDone: false,
  done: 0,
  total: 0,
  updatedAt: 1,
  ...patch,
});

afterEach(() => {
  cleanup();
  useLibraryAiStore.setState({ jobs: {}, isPanelOpen: false });
  vi.restoreAllMocks();
});

describe('AI batch queue panel', () => {
  it('lists each book with its stage and progress', () => {
    useLibraryAiStore.setState({
      jobs: {
        a: job({ bookHash: 'a', bookTitle: 'Book A', status: 'digesting', done: 3, total: 10 }),
        b: job({ bookHash: 'b', bookTitle: 'Book B', status: 'failed', error: 'boom' }),
      },
    });

    render(<AiBatchQueuePanel />);

    expect(screen.getByText('Book A')).toBeTruthy();
    expect(screen.getByText(/Generating digest/)).toBeTruthy();
    expect(screen.getByText('Book B')).toBeTruthy();
    expect(screen.getByText('AI processing failed')).toBeTruthy();
    expect(screen.getByText('boom')).toBeTruthy();
  });

  it('cancels the running book and retries the failed one', () => {
    const cancel = vi
      .spyOn(useLibraryAiStore.getState(), 'cancel')
      .mockImplementation(() => undefined);
    const retry = vi
      .spyOn(useLibraryAiStore.getState(), 'retry')
      .mockImplementation(() => undefined);
    useLibraryAiStore.setState({
      jobs: {
        a: job({ bookHash: 'a', status: 'indexing', done: 1, total: 4 }),
        b: job({ bookHash: 'b', bookTitle: 'Book B', status: 'failed', error: 'boom' }),
      },
    });

    render(<AiBatchQueuePanel />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledWith('a');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledWith('b');
  });

  it('says so when the queue is empty', () => {
    render(<AiBatchQueuePanel />);
    expect(screen.getByText('No AI processing jobs')).toBeTruthy();
  });
});
