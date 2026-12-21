import type { Book } from '@/types/book';
import type { BookDoc } from '@/libs/document';

import { BookFileNotFoundError } from '@/services/errors';
import { isAudiobook } from '@/utils/audiobook';
import { isFeedBook } from '@/services/rss/feedBookUrl';

import type { RetrievalBackend } from './adapters/retrievalBackend';
import type { DigestPipelineOptions, DigestRunResult } from './digest/pipeline';
import type { BookDigest } from './digest/types';
import type { AISettings } from './types';

/**
 * One book in the library's AI processing queue. The queue runs the two AI
 * stages the reader offers one after the other — RAG indexing, then the
 * layered whole-book digest — without opening the reader, so a batch can be
 * started from the shelf and watched from the status badge.
 */
export type AiBatchStatus =
  | 'queued'
  | 'indexing'
  | 'digesting'
  | 'complete'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'skipped';

export type AiBatchSkipReason = 'unavailable' | 'unsupported' | 'not-found';

export interface AiBatchJob {
  bookHash: string;
  bookTitle: string;
  status: AiBatchStatus;
  /** The book's retrieval index exists; kept across a retry. */
  indexDone: boolean;
  /** A current whole-book digest exists; kept across a retry. */
  digestDone: boolean;
  /** Progress inside the current stage, in that stage's own units. */
  done: number;
  total: number;
  detail?: string;
  error?: string;
  skipReason?: AiBatchSkipReason;
  updatedAt: number;
}

export interface OpenedBook {
  bookDoc: BookDoc;
  /** Releases the parsed document (PDF workers) and the file handle. */
  close(): Promise<void>;
}

export interface LibraryAiBatchStorage {
  load(): Record<string, AiBatchJob> | null;
  save(jobs: Record<string, AiBatchJob>): void;
}

/**
 * Everything the queue touches from the outside, injected so the ordering,
 * cancellation and persistence rules can be tested without IndexedDB, a book
 * file or a model.
 */
export interface LibraryAiBatchDeps {
  getSettings(): Promise<AISettings>;
  getBook(bookHash: string): Promise<Book | undefined>;
  /** False for audiobooks, feeds and tombstoned rows, which have no text file. */
  isReadable(book: Book): boolean;
  openBook(book: Book): Promise<OpenedBook>;
  createBackend(settings: AISettings): Promise<RetrievalBackend>;
  /** True when a stored whole-book digest matches the current model and prompts. */
  isDigestFresh(bookHash: string, settings: AISettings): Promise<boolean>;
  runDigest(options: DigestPipelineOptions): Promise<DigestRunResult>;
  now(): number;
  storage: LibraryAiBatchStorage;
}

export interface LibraryAiBatch {
  getJobs(): Record<string, AiBatchJob>;
  setJobsListener(listener: ((jobs: Record<string, AiBatchJob>) => void) | null): void;
  enqueue(books: Book[]): void;
  cancel(bookHash: string): void;
  retry(bookHash: string): void;
  cancelAll(): void;
  clearFinished(): void;
  /** Resolves once nothing is queued or running (used by tests). */
  idle(): Promise<void>;
}

const STORAGE_KEY = 'readest_ai_batch_jobs';
const ACTIVE_STATUSES: readonly AiBatchStatus[] = ['queued', 'indexing', 'digesting'];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError');
}

async function closeFile(file: File): Promise<void> {
  const closable = file as File & { close?: () => void | Promise<void> };
  await closable.close?.();
}

export function createLibraryAiBatch(deps: LibraryAiBatchDeps): LibraryAiBatch {
  let jobs: Record<string, AiBatchJob> = {};
  // A run that was still queued or in progress when the window closed can't be
  // resumed (the model calls died with it), so surface it as interrupted
  // instead of leaving a badge that says it is still working.
  try {
    const stored = deps.storage.load();
    if (stored) {
      jobs = { ...stored };
      for (const [bookHash, job] of Object.entries(jobs)) {
        if (ACTIVE_STATUSES.includes(job.status)) {
          jobs[bookHash] = { ...job, status: 'interrupted', detail: undefined };
        }
      }
    }
  } catch {
    // Unreadable persistence must not keep the queue from starting.
  }

  const listeners = new Set<(jobs: Record<string, AiBatchJob>) => void>();
  const queue: string[] = [];
  const controllers = new Map<string, AbortController>();
  let running: Promise<void> | null = null;
  let lastSavedAt = 0;

  const emit = () => {
    for (const listener of listeners) listener(jobs);
  };

  const save = (force: boolean) => {
    const now = deps.now();
    if (!force && now - lastSavedAt < 1000) return;
    lastSavedAt = now;
    try {
      deps.storage.save(jobs);
    } catch {
      // Persistence is best effort: the in-memory queue keeps working.
    }
  };

  const setJob = (bookHash: string, patch: Partial<AiBatchJob>, forceSave = false) => {
    const current = jobs[bookHash];
    if (!current) return;
    jobs = { ...jobs, [bookHash]: { ...current, ...patch, updatedAt: deps.now() } };
    emit();
    save(forceSave);
  };

  const runJob = async (bookHash: string) => {
    const book = await deps.getBook(bookHash);
    if (!book) {
      setJob(bookHash, { status: 'skipped', skipReason: 'not-found' }, true);
      return;
    }
    if (!deps.isReadable(book)) {
      setJob(bookHash, { status: 'skipped', skipReason: 'unsupported' }, true);
      return;
    }

    const settings = await deps.getSettings();
    const controller = new AbortController();
    const { signal } = controller;
    controllers.set(bookHash, controller);
    let opened: OpenedBook | null = null;

    try {
      setJob(
        bookHash,
        {
          status: 'indexing',
          done: 0,
          total: 0,
          detail: undefined,
          error: undefined,
          skipReason: undefined,
        },
        true,
      );
      opened = await deps.openBook(book);
      signal.throwIfAborted();

      const backend = await deps.createBackend(settings);
      if (!(await backend.isIndexed(bookHash))) {
        await backend.indexBook(opened.bookDoc, bookHash, {
          signal,
          onProgress: (progress) => {
            if (signal.aborted) return;
            setJob(bookHash, {
              status: 'indexing',
              done: progress.current,
              total: progress.total,
            });
          },
        });
      }
      setJob(bookHash, { indexDone: true }, true);

      const fresh = await deps.isDigestFresh(bookHash, settings);
      if (fresh) {
        setJob(
          bookHash,
          { digestDone: true, status: 'complete', done: 1, total: 1, detail: undefined },
          true,
        );
        return;
      }

      signal.throwIfAborted();
      setJob(bookHash, { status: 'digesting', done: 0, total: 0 }, true);
      await deps.runDigest({
        bookDoc: opened.bookDoc,
        bookHash,
        bookTitle: book.title,
        authorName: book.author || undefined,
        settings,
        signal,
        onProgress: (progress) => {
          if (signal.aborted) return;
          setJob(bookHash, {
            status: 'digesting',
            done: progress.done,
            total: progress.total,
            detail: progress.detail,
          });
        },
      });
      setJob(
        bookHash,
        { digestDone: true, status: 'complete', done: 1, total: 1, detail: undefined },
        true,
      );
    } catch (error) {
      if (isAbort(error, signal)) {
        setJob(bookHash, { status: 'cancelled', done: 0, total: 0, detail: undefined }, true);
      } else if (error instanceof BookFileNotFoundError) {
        setJob(
          bookHash,
          { status: 'skipped', skipReason: 'unavailable', error: error.message, detail: undefined },
          true,
        );
      } else {
        setJob(bookHash, { status: 'failed', error: errorMessage(error), detail: undefined }, true);
      }
    } finally {
      controllers.delete(bookHash);
      if (opened) {
        try {
          await opened.close();
        } catch {
          // Releasing a book that failed to parse must not mask the failure.
        }
      }
    }
  };

  const pump = (): Promise<void> => {
    if (running) return running;
    running = (async () => {
      try {
        while (queue.length) {
          const bookHash = queue.shift()!;
          if (jobs[bookHash]?.status !== 'queued') continue;
          await runJob(bookHash);
        }
      } finally {
        running = null;
      }
    })();
    return running;
  };

  const enqueue = (books: Book[]) => {
    const now = deps.now();
    let added = false;
    for (const book of books) {
      if (!book?.hash) continue;
      const existing = jobs[book.hash];
      if (existing && ACTIVE_STATUSES.includes(existing.status)) continue;
      jobs = {
        ...jobs,
        [book.hash]: {
          bookHash: book.hash,
          bookTitle: book.title || book.hash,
          status: 'queued',
          indexDone: false,
          digestDone: false,
          done: 0,
          total: 0,
          updatedAt: now,
        },
      };
      queue.push(book.hash);
      added = true;
    }
    if (!added) return;
    emit();
    save(true);
    void pump();
  };

  const cancel = (bookHash: string) => {
    controllers.get(bookHash)?.abort();
    const index = queue.indexOf(bookHash);
    if (index >= 0) {
      queue.splice(index, 1);
      setJob(bookHash, { status: 'cancelled', done: 0, total: 0, detail: undefined }, true);
    }
  };

  const retry = (bookHash: string) => {
    const job = jobs[bookHash];
    if (!job || ACTIVE_STATUSES.includes(job.status) || job.status === 'complete') return;
    jobs = {
      ...jobs,
      [bookHash]: {
        ...job,
        status: 'queued',
        done: 0,
        total: 0,
        detail: undefined,
        error: undefined,
        skipReason: undefined,
        updatedAt: deps.now(),
      },
    };
    queue.push(bookHash);
    emit();
    save(true);
    void pump();
  };

  const cancelAll = () => {
    for (const bookHash of [...queue]) cancel(bookHash);
    for (const bookHash of [...controllers.keys()]) cancel(bookHash);
  };

  const clearFinished = () => {
    let changed = false;
    const next: Record<string, AiBatchJob> = {};
    for (const [bookHash, job] of Object.entries(jobs)) {
      if (ACTIVE_STATUSES.includes(job.status)) next[bookHash] = job;
      else changed = true;
    }
    if (!changed) return;
    jobs = next;
    emit();
    save(true);
  };

  return {
    getJobs: () => jobs,
    setJobsListener: (listener) => {
      listeners.clear();
      if (listener) listeners.add(listener);
    },
    enqueue,
    cancel,
    retry,
    cancelAll,
    clearFinished,
    idle: async () => {
      while (running) await running;
    },
  };
}

function createLocalStorage(): LibraryAiBatchStorage {
  return {
    load: () => {
      try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed as Record<string, AiBatchJob>;
      } catch {
        return null;
      }
    },
    save: (jobs) => {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(jobs));
        }
      } catch {
        // A full quota must not abort the queue.
      }
    },
  };
}

function createDefaultDeps(): LibraryAiBatchDeps {
  let backendCache: { settings: AISettings; backend: Promise<RetrievalBackend> } | null = null;

  return {
    getSettings: async () => {
      const [{ useSettingsStore }, { DEFAULT_AI_SETTINGS }] = await Promise.all([
        import('@/store/settingsStore'),
        import('./constants'),
      ]);
      return useSettingsStore.getState().settings?.aiSettings ?? DEFAULT_AI_SETTINGS;
    },

    getBook: async (bookHash) => {
      const { useLibraryStore } = await import('@/store/libraryStore');
      return useLibraryStore.getState().getBookByHash(bookHash);
    },

    isReadable: (book) => !book.deletedAt && !isAudiobook(book) && !isFeedBook(book),

    openBook: async (book) => {
      const [environment, { DocumentLoader }] = await Promise.all([
        import('@/services/environment'),
        import('@/libs/document'),
      ]);
      const appService = await environment.default.getAppService();
      const [content, nativeFilePath] = await Promise.all([
        appService.loadBookContent(book),
        appService.resolveNativeBookFilePath(book).catch(() => null),
      ]);

      let bookDoc: BookDoc | null = null;
      try {
        const opened = await new DocumentLoader(content.file, {
          nativeFilePath: nativeFilePath ?? undefined,
        }).open();
        bookDoc = opened.book;
        if (!bookDoc) throw new Error('Unsupported or corrupted book file');
      } catch (error) {
        // The file is already open even when parsing failed.
        await closeFile(content.file);
        throw error;
      }

      return {
        bookDoc,
        close: async () => {
          try {
            await bookDoc?.destroy?.();
          } finally {
            await closeFile(content.file);
          }
        },
      };
    },

    createBackend: (settings) => {
      if (!backendCache || backendCache.settings !== settings) {
        const backend = (async () => {
          const [{ LegacyIdbBackend, ReedyBackend, selectBackend }, environment] =
            await Promise.all([import('./adapters'), import('@/services/environment')]);
          const isTauri = environment.isTauriAppPlatform();
          const appService = await environment.default.getAppService();
          const legacy = new LegacyIdbBackend(settings);
          const reedy = isTauri && appService ? new ReedyBackend(appService, settings) : null;
          return selectBackend({ settings, isTauri, legacy, reedy });
        })();
        backendCache = { settings, backend };
        // A failed construction (for example reedy.db) must not poison every
        // later book with the same rejected promise.
        backend.catch(() => {
          backendCache = null;
        });
      }
      return backendCache.backend;
    },

    isDigestFresh: async (bookHash, settings) => {
      const [
        { aiStore },
        { bookDigestId, DEFAULT_DIGEST_STYLE, DIGEST_PROMPT_VERSION },
        { getAnalysisChatModelName },
      ] = await Promise.all([
        import('./storage/aiStore'),
        import('./digest/types'),
        import('./analysisService'),
      ]);
      const records = await aiStore.getDigests(bookHash);
      const book = records.find(
        (record): record is BookDigest =>
          record.kind === 'book' && record.id === bookDigestId(bookHash),
      );
      if (!book) return false;
      return (
        book.model === getAnalysisChatModelName(settings) &&
        (book.promptVersion ?? 1) === DIGEST_PROMPT_VERSION &&
        (book.style ?? DEFAULT_DIGEST_STYLE) === DEFAULT_DIGEST_STYLE
      );
    },

    runDigest: async (options) => {
      const { runDigestPipeline } = await import('./digest/pipeline');
      return runDigestPipeline(options);
    },

    now: () => Date.now(),
    storage: createLocalStorage(),
  };
}

let singleton: LibraryAiBatch | null = null;

/** The queue the library UI shares; created on first use. */
export function getLibraryAiBatch(): LibraryAiBatch {
  singleton ??= createLibraryAiBatch(createDefaultDeps());
  return singleton;
}
