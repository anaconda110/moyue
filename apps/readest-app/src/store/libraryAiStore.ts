import { create } from 'zustand';

import type { Book } from '@/types/book';
import { getLibraryAiBatch, type AiBatchJob } from '@/services/ai/libraryAiBatch';

interface LibraryAiState {
  jobs: Record<string, AiBatchJob>;
  isPanelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  enqueue: (books: Book[]) => void;
  cancel: (bookHash: string) => void;
  retry: (bookHash: string) => void;
  cancelAll: () => void;
  clearFinished: () => void;
}

/**
 * Library-side view of the batch AI queue. The queue itself lives in
 * `services/ai/libraryAiBatch` so it keeps running while the shelf is
 * re-rendered; this store only mirrors its jobs for React and remembers
 * whether the queue panel is open.
 */
export const useLibraryAiStore = create<LibraryAiState>((set) => ({
  jobs: {},
  isPanelOpen: false,
  setPanelOpen: (isPanelOpen) => set({ isPanelOpen }),
  enqueue: (books) => {
    getLibraryAiBatch().enqueue(books);
    // Starting a batch opens its queue, so the progress is visible without a
    // second click.
    set({ isPanelOpen: true });
  },
  cancel: (bookHash) => getLibraryAiBatch().cancel(bookHash),
  retry: (bookHash) => getLibraryAiBatch().retry(bookHash),
  cancelAll: () => getLibraryAiBatch().cancelAll(),
  clearFinished: () => getLibraryAiBatch().clearFinished(),
}));

const batch = getLibraryAiBatch();
batch.setJobsListener((jobs) => useLibraryAiStore.setState({ jobs }));
useLibraryAiStore.setState({ jobs: batch.getJobs() });
