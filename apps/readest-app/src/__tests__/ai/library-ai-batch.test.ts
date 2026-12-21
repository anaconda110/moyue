// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';

import type { Book } from '@/types/book';
import type { BookDoc } from '@/libs/document';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import {
  createLibraryAiBatch,
  type AiBatchJob,
  type LibraryAiBatchDeps,
} from '@/services/ai/libraryAiBatch';
import type { RetrievalBackend } from '@/services/ai/adapters/retrievalBackend';
import type { DigestRunResult } from '@/services/ai/digest/pipeline';
import { BookFileNotFoundError } from '@/services/errors';

const SETTINGS = {
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'ollama' as const,
  ollamaModel: 'digest-model',
};

const makeBook = (hash: string, title = `Book ${hash}`): Book =>
  ({ hash, title, author: 'Author', format: 'EPUB' }) as Book;

const EMPTY_RESULT: DigestRunResult = {
  chapters: [],
  volumes: [],
  book: {} as DigestRunResult['book'],
  failedSections: [],
  skippedSections: [],
  coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
};

interface HarnessOptions extends Partial<LibraryAiBatchDeps> {
  books?: Book[];
  indexed?: Set<string>;
  fresh?: Set<string>;
  saved?: { jobs: Record<string, AiBatchJob> | null };
}

function makeHarness(options: HarnessOptions = {}) {
  const calls: string[] = [];
  const books = options.books ?? [];
  const indexed = options.indexed ?? new Set<string>();
  const fresh = options.fresh ?? new Set<string>();
  const saved = options.saved ?? { jobs: null as Record<string, AiBatchJob> | null };
  let clock = 1_000;

  const backend: RetrievalBackend = {
    kind: 'legacy-idb',
    isIndexed: async (hash) => indexed.has(hash),
    indexBook: async (_bookDoc, hash, indexOptions) => {
      calls.push(`index:${hash}`);
      indexOptions?.onProgress?.({ current: 1, total: 1, phase: 'embedding' });
      indexed.add(hash);
    },
    clearBook: async () => undefined,
    searchBook: async () => ({ status: 'ok', results: [] }),
  };

  const deps: LibraryAiBatchDeps = {
    getSettings: async () => SETTINGS,
    getBook: async (hash) => books.find((book) => book.hash === hash),
    isReadable: () => true,
    openBook: async (book) => {
      calls.push(`open:${book.hash}`);
      return {
        bookDoc: {} as BookDoc,
        close: async () => {
          calls.push(`close:${book.hash}`);
        },
      };
    },
    createBackend: async () => backend,
    isDigestFresh: async (hash) => fresh.has(hash),
    runDigest: async (pipelineOptions) => {
      calls.push(`digest:${pipelineOptions.bookHash}`);
      pipelineOptions.onProgress?.({ phase: 'chapter', done: 1, total: 1 });
      return EMPTY_RESULT;
    },
    now: () => (clock += 1),
    storage: {
      load: () => saved.jobs,
      save: (jobs) => {
        saved.jobs = jobs;
      },
    },
    ...options,
  };

  return { deps, calls, indexed, fresh, saved };
}

describe('library AI batch', () => {
  test('indexes a book and then writes its digest', async () => {
    const book = makeBook('a');
    const { deps, calls } = makeHarness({ books: [book] });
    const batch = createLibraryAiBatch(deps);

    batch.enqueue([book]);
    await batch.idle();

    expect(calls).toEqual(['open:a', 'index:a', 'digest:a', 'close:a']);
    const job = batch.getJobs()['a']!;
    expect(job.status).toBe('complete');
    expect(job.indexDone).toBe(true);
    expect(job.digestDone).toBe(true);
  });

  test('skips the index and the digest when both already exist', async () => {
    const book = makeBook('a');
    const { deps, calls } = makeHarness({
      books: [book],
      indexed: new Set(['a']),
      fresh: new Set(['a']),
    });
    const batch = createLibraryAiBatch(deps);

    batch.enqueue([book]);
    await batch.idle();

    expect(calls).toEqual(['open:a', 'close:a']);
    expect(batch.getJobs()['a']!.status).toBe('complete');
  });

  test('keeps going after a book whose file is not on the device', async () => {
    const offline = makeBook('b');
    const online = makeBook('a');
    const { deps } = makeHarness({
      books: [offline, online],
      openBook: async (book) => {
        if (book.hash === 'b') throw new BookFileNotFoundError();
        return { bookDoc: {} as BookDoc, close: async () => undefined };
      },
    });
    const batch = createLibraryAiBatch(deps);

    batch.enqueue([offline, online]);
    await batch.idle();

    const skipped = batch.getJobs()['b']!;
    expect(skipped.status).toBe('skipped');
    expect(skipped.skipReason).toBe('unavailable');
    expect(batch.getJobs()['a']!.status).toBe('complete');
  });

  test('cancelling a running book aborts it and releases its file', async () => {
    const book = makeBook('a');
    let release: (() => void) | undefined;
    const { deps, calls } = makeHarness({
      books: [book],
      runDigest: async (pipelineOptions) => {
        calls.push(`digest:${pipelineOptions.bookHash}`);
        await new Promise<void>((_resolve, reject) => {
          pipelineOptions.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
          release = () => reject(new Error('unreachable'));
        });
        return EMPTY_RESULT;
      },
    });
    const batch = createLibraryAiBatch(deps);

    batch.enqueue([book]);
    await vi.waitFor(() => expect(calls).toContain('digest:a'));
    batch.cancel('a');
    release?.();
    await batch.idle();

    expect(batch.getJobs()['a']!.status).toBe('cancelled');
    expect(calls).toContain('close:a');
  });

  test('marks runs left behind by a previous session as interrupted', () => {
    const saved: { jobs: Record<string, AiBatchJob> | null } = {
      jobs: {
        a: {
          bookHash: 'a',
          bookTitle: 'Book a',
          status: 'digesting',
          indexDone: true,
          digestDone: false,
          done: 2,
          total: 9,
          updatedAt: 1,
        },
      },
    };
    const { deps } = makeHarness({ saved });
    const batch = createLibraryAiBatch(deps);

    expect(batch.getJobs()['a']!.status).toBe('interrupted');
  });

  test('does not queue the same book twice', async () => {
    const book = makeBook('a');
    const { deps, calls } = makeHarness({ books: [book] });
    const batch = createLibraryAiBatch(deps);

    batch.enqueue([book]);
    batch.enqueue([book]);
    await batch.idle();

    expect(calls.filter((call) => call === 'open:a')).toHaveLength(1);
  });

  test('retry runs a failed book again', async () => {
    const book = makeBook('a');
    let attempts = 0;
    const { deps } = makeHarness({
      books: [book],
      openBook: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('parse failed');
        return { bookDoc: {} as BookDoc, close: async () => undefined };
      },
    });
    const batch = createLibraryAiBatch(deps);

    batch.enqueue([book]);
    await batch.idle();
    expect(batch.getJobs()['a']!.status).toBe('failed');

    batch.retry('a');
    await batch.idle();
    expect(batch.getJobs()['a']!.status).toBe('complete');
  });

  test('clearFinished drops finished jobs but keeps active ones', async () => {
    const book = makeBook('a');
    const { deps } = makeHarness({ books: [book] });
    const batch = createLibraryAiBatch(deps);

    batch.enqueue([book]);
    await batch.idle();
    batch.clearFinished();

    expect(batch.getJobs()['a']).toBeUndefined();
  });
});
