import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { BookDoc } from '@/libs/document';
import type { AnalysisRunContext } from '@/services/ai/analysisService';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AIAnalysisReport, AISettings } from '@/services/ai/types';

const {
  generateAnalysisMock,
  importReportsMock,
  loadDatasetMock,
  runDigestPipelineMock,
  aiStoreMock,
} = vi.hoisted(() => ({
  generateAnalysisMock: vi.fn(),
  importReportsMock: vi.fn(),
  loadDatasetMock: vi.fn(async (): Promise<unknown> => null),
  runDigestPipelineMock: vi.fn(),
  aiStoreMock: {
    saveAnalysisReport: vi.fn(),
    getAnalysisReports: vi.fn(),
    deleteAnalysisReport: vi.fn(),
    getDigests: vi.fn(async () => [] as unknown[]),
  },
}));

vi.mock('@/services/ai/digest/pipeline', () => ({
  runDigestPipeline: runDigestPipelineMock,
}));

vi.mock('@/services/ai/analysisService', () => ({
  generateAnalysis: generateAnalysisMock,
  getAnalysisChatModelName: () => 'mock-analysis-model',
  getAnalysisReportId: (bookHash: string, kind: 'chapter' | 'book', sectionIndex?: number) =>
    `${bookHash}:${kind}:${kind === 'chapter' ? (sectionIndex ?? 'unknown') : 'all'}`,
}));

vi.mock('@/services/ai/import/aiNovelReaderV2', () => ({
  importAiNovelReaderV2Reports: importReportsMock,
}));

vi.mock('@/services/ai/import/loadDataset', () => ({
  loadAiNovelReaderV2Dataset: loadDatasetMock,
}));

vi.mock('@/services/ai/storage/aiStore', () => ({ aiStore: aiStoreMock }));

const settings: AISettings = {
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'ollama',
  ollamaBaseUrl: 'http://localhost:11434',
  ollamaModel: 'llama3.2',
  ollamaEmbeddingModel: 'nomic-embed-text',
  spoilerProtection: true,
  maxContextChunks: 10,
  indexingMode: 'on-demand',
};

const bookDoc = { sections: [] } as unknown as BookDoc;

function context(sectionIndex: number): Omit<AnalysisRunContext, 'signal'> {
  return {
    kind: 'chapter',
    settings,
    bookDoc,
    bookHash: 'book-hash',
    bookTitle: 'Test Book',
    authorName: 'Test Author',
    sectionIndex,
    chapterTitle: `Chapter ${sectionIndex + 1}`,
    currentPage: 1,
    language: 'en',
  };
}

function result(content: string) {
  return {
    content,
    model: 'mock-analysis-model',
    sources: [],
    coverage: 'Complete chapter analyzed.',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

async function loadStore() {
  vi.resetModules();
  return import('@/store/aiAnalysisStore');
}

describe('aiAnalysisStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generateAnalysisMock.mockReset();
    importReportsMock.mockReset();
    importReportsMock.mockResolvedValue(0);
    aiStoreMock.saveAnalysisReport.mockResolvedValue(undefined);
    aiStoreMock.getAnalysisReports.mockResolvedValue([]);
    aiStoreMock.deleteAnalysisReport.mockResolvedValue(undefined);
    aiStoreMock.getDigests.mockResolvedValue([]);
    runDigestPipelineMock.mockReset();
  });

  test('runs analyses for the same book in FIFO order', async () => {
    const first = deferred<ReturnType<typeof result>>();
    const second = deferred<ReturnType<typeof result>>();
    generateAnalysisMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { useAIAnalysisStore } = await loadStore();

    const firstId = useAIAnalysisStore.getState().startAnalysis(context(0));
    const secondId = useAIAnalysisStore.getState().startAnalysis(context(1));

    await vi.waitFor(() => expect(generateAnalysisMock).toHaveBeenCalledTimes(1));
    expect(useAIAnalysisStore.getState().reports[secondId]?.status).toBe('queued');

    first.resolve(result('First analysis'));
    await vi.waitFor(() => expect(generateAnalysisMock).toHaveBeenCalledTimes(2));
    expect(useAIAnalysisStore.getState().reports[firstId]?.status).toBe('complete');

    second.resolve(result('Second analysis'));
    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().reports[secondId]?.status).toBe('complete');
    });
    expect(useAIAnalysisStore.getState().reports[secondId]?.content).toBe('Second analysis');
  });

  test('cancels a queued analysis without starting it', async () => {
    const first = deferred<ReturnType<typeof result>>();
    generateAnalysisMock.mockReturnValueOnce(first.promise);
    const { useAIAnalysisStore } = await loadStore();

    useAIAnalysisStore.getState().startAnalysis(context(0));
    const queuedId = useAIAnalysisStore.getState().startAnalysis(context(1));
    await vi.waitFor(() => expect(generateAnalysisMock).toHaveBeenCalledTimes(1));

    useAIAnalysisStore.getState().cancelAnalysis(queuedId);
    expect(useAIAnalysisStore.getState().reports[queuedId]?.status).toBe('cancelled');

    first.resolve(result('First analysis'));
    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().reports['book-hash:chapter:0']?.status).toBe('complete');
    });
    expect(generateAnalysisMock).toHaveBeenCalledTimes(1);
  });

  test('imports bundled summaries before loading persisted reports', async () => {
    const order: string[] = [];
    const toc = [{ id: 0, label: '第1章', href: 'chapter-1.xhtml', index: 0 }];
    importReportsMock.mockImplementation(async () => {
      order.push('import');
      return 1023;
    });
    aiStoreMock.getAnalysisReports.mockImplementation(async () => {
      order.push('load');
      return [];
    });
    const { useAIAnalysisStore } = await loadStore();

    await useAIAnalysisStore
      .getState()
      .loadReports('book-hash', { bookTitle: '灵境行者', authorName: '卖报小郎君', toc });

    expect(importReportsMock).toHaveBeenCalledWith({
      bookHash: 'book-hash',
      bookTitle: '灵境行者',
      authorName: '卖报小郎君',
      toc,
    });
    expect(order).toEqual(['import', 'load']);
  });

  test('imports a dataset found in the data directory', async () => {
    const dataset = { source: 'ai-novel-reader-v2', reports: [] };
    loadDatasetMock.mockResolvedValueOnce(dataset);
    const { useAIAnalysisStore } = await loadStore();
    const toc = [{ id: 0, label: 'Chapter One', href: 'chapter-1.xhtml', index: 0 }];

    await useAIAnalysisStore
      .getState()
      .loadReports('book-hash', { bookTitle: 'Book', authorName: 'Author', toc });

    expect(importReportsMock).toHaveBeenCalledWith(
      { bookHash: 'book-hash', bookTitle: 'Book', authorName: 'Author', toc },
      { dataset },
    );
  });

  test('tracks digest progress and keeps the finished digest', async () => {
    runDigestPipelineMock.mockImplementation(
      async ({ onProgress }: { onProgress: (event: unknown) => void }) => {
        onProgress({ phase: 'chapter', done: 1, total: 2, detail: 'Chapter One' });
        onProgress({ phase: 'volume', done: 0, total: 1, detail: '1–2' });
        onProgress({ phase: 'book', done: 0, total: 1 });
        return {
          chapters: [],
          volumes: [],
          book: { id: 'book-hash:book', logline: 'A hero rises.' },
          failedSections: [4],
          skippedSections: [],
          coverage: {
            total: 5,
            completed: 4,
            skipped: 0,
            failed: [{ sectionIndex: 4, reason: 'content-policy' as const }],
          },
        };
      },
    );
    const { useAIAnalysisStore } = await loadStore();

    useAIAnalysisStore.getState().startDigest({
      bookDoc,
      bookHash: 'book-hash',
      bookTitle: 'Test Book',
      authorName: 'Test Author',
      settings,
    });

    expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.status).toBe('running');
    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.status).toBe('complete');
    });

    const run = useAIAnalysisStore.getState().digestRuns['book-hash'];
    expect(run?.book).toEqual(expect.objectContaining({ logline: 'A hero rises.' }));
    expect(run?.phase).toBe('book');
    expect(run?.coverage).toEqual(
      expect.objectContaining({
        completed: 4,
        failed: [{ sectionIndex: 4, reason: 'content-policy' }],
      }),
    );
    expect(runDigestPipelineMock).toHaveBeenCalledWith(
      expect.objectContaining({
        bookHash: 'book-hash',
        bookTitle: 'Test Book',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  test('reuses completed merges only when resuming an unfinished digest', async () => {
    runDigestPipelineMock.mockResolvedValue({
      chapters: [],
      volumes: [],
      book: { id: 'book-hash:book', logline: 'A hero rises.' },
      failedSections: [],
      skippedSections: [],
      coverage: { total: 0, completed: 0, skipped: 0, failed: [] },
    });
    const { useAIAnalysisStore } = await loadStore();
    const start = () =>
      useAIAnalysisStore
        .getState()
        .startDigest({ bookDoc, bookHash: 'book-hash', bookTitle: 'Test Book', settings });

    start();
    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.status).toBe('complete');
    });
    expect(runDigestPipelineMock.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ reuseMerges: true }),
    );

    // A finished digest is explicitly regenerated, so the merges are rebuilt.
    start();
    await vi.waitFor(() => expect(runDigestPipelineMock).toHaveBeenCalledTimes(2));
    expect(runDigestPipelineMock.mock.calls[1]![0]).toEqual(
      expect.objectContaining({ reuseMerges: false }),
    );
  });

  test('surfaces a digest failure with its message', async () => {
    runDigestPipelineMock.mockRejectedValue(new Error('Provider unavailable'));
    const { useAIAnalysisStore } = await loadStore();

    useAIAnalysisStore
      .getState()
      .startDigest({ bookDoc, bookHash: 'book-hash', bookTitle: 'Test Book', settings });

    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.status).toBe('error');
    });
    expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.error).toBe(
      'Provider unavailable',
    );
  });

  test('cancels a digest run and keeps the chapters already persisted', async () => {
    const chapterDigest = {
      kind: 'chapter',
      id: 'book-hash:chapter:0',
      bookHash: 'book-hash',
      sectionIndex: 0,
      chapterTitle: 'Chapter One',
      contentHash: 'v1-0-10',
      status: 'complete',
      summary: 'Done already.',
      characters: [],
      events: [],
      foreshadowing: { planted: [], paid: [] },
      quotes: [],
      model: 'mock-model',
      createdAt: 1,
      updatedAt: 2,
    };
    aiStoreMock.getDigests.mockResolvedValue([chapterDigest]);
    runDigestPipelineMock.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );
    const { useAIAnalysisStore } = await loadStore();

    useAIAnalysisStore
      .getState()
      .startDigest({ bookDoc, bookHash: 'book-hash', bookTitle: 'Test Book', settings });
    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.status).toBe('running');
    });

    useAIAnalysisStore.getState().cancelDigest('book-hash');

    expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.status).toBe('cancelled');
    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.chapters).toHaveLength(1);
    });
    expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.error).toBeUndefined();

    // Resuming a cancelled run keeps the volumes that already finished.
    runDigestPipelineMock.mockClear();
    useAIAnalysisStore
      .getState()
      .startDigest({ bookDoc, bookHash: 'book-hash', bookTitle: 'Test Book', settings });
    await vi.waitFor(() => expect(runDigestPipelineMock).toHaveBeenCalledTimes(1));
    expect(runDigestPipelineMock.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ reuseMerges: true }),
    );
  });

  test('starts a digest at the reader position', async () => {
    runDigestPipelineMock.mockResolvedValue({
      chapters: [],
      volumes: [],
      book: { id: 'book-hash:book:upto:4', logline: 'So far.' },
      failedSections: [],
      skippedSections: [],
      coverage: { total: 5, completed: 5, skipped: 0, failed: [] },
    });
    const { useAIAnalysisStore } = await loadStore();

    useAIAnalysisStore.getState().startDigest({
      bookDoc,
      bookHash: 'book-hash',
      bookTitle: 'Test Book',
      settings,
      upToSection: 4,
      style: 'brief',
    });

    await vi.waitFor(() => {
      expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.status).toBe('complete');
    });
    expect(runDigestPipelineMock.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ upToSection: 4, style: 'brief' }),
    );
    expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.upToSection).toBe(4);
    expect(useAIAnalysisStore.getState().digestRuns['book-hash']?.style).toBe('brief');
  });

  test('loads the read-so-far digest for the current position', async () => {
    aiStoreMock.getDigests.mockResolvedValue([
      {
        kind: 'book',
        id: 'book-hash:book',
        bookHash: 'book-hash',
        bookTitle: 'Test Book',
        logline: 'The whole book.',
        themes: [],
        characterArcs: [],
        structure: [],
        threads: [],
        volumeIds: [],
        model: 'm',
        createdAt: 1,
        updatedAt: 2,
      },
      {
        kind: 'book',
        id: 'book-hash:book:upto:4',
        bookHash: 'book-hash',
        bookTitle: 'Test Book',
        logline: 'What happened so far.',
        themes: [],
        characterArcs: [],
        structure: [],
        threads: [],
        volumeIds: [],
        sectionLimit: 4,
        model: 'm',
        createdAt: 1,
        updatedAt: 2,
      },
    ]);
    const { useAIAnalysisStore } = await loadStore();

    await useAIAnalysisStore.getState().loadDigests('book-hash', 4);

    const run = useAIAnalysisStore.getState().digestRuns['book-hash'];
    expect(run?.book?.logline).toBe('What happened so far.');
    expect(run?.upToSection).toBe(4);
  });

  test('loads a stored digest for the book', async () => {
    aiStoreMock.getDigests.mockResolvedValue([
      {
        kind: 'book',
        id: 'book-hash:book',
        bookHash: 'book-hash',
        bookTitle: 'Test Book',
        logline: 'Stored logline.',
        themes: [],
        characterArcs: [],
        structure: [],
        threads: [],
        volumeIds: [],
        coverage: {
          total: 3,
          completed: 2,
          skipped: 0,
          failed: [{ sectionIndex: 2, reason: 'parse-error' }],
        },
        model: 'm',
        createdAt: 1,
        updatedAt: 2,
      },
    ]);
    const { useAIAnalysisStore } = await loadStore();

    await useAIAnalysisStore.getState().loadDigests('book-hash');

    const run = useAIAnalysisStore.getState().digestRuns['book-hash'];
    expect(run?.status).toBe('complete');
    expect(run?.book?.logline).toBe('Stored logline.');
    // Coverage survives a reload because it is stored on the book digest.
    expect(run?.coverage).toEqual({
      total: 3,
      completed: 2,
      skipped: 0,
      failed: [{ sectionIndex: 2, reason: 'parse-error' }],
    });
  });

  test('converts persisted in-flight reports to retryable cancellations on reload', async () => {
    const interrupted: AIAnalysisReport = {
      id: 'book-hash:book:all',
      bookHash: 'book-hash',
      bookTitle: 'Test Book',
      kind: 'book',
      content: '',
      model: 'mock-analysis-model',
      status: 'running',
      sources: [],
      createdAt: 1,
      updatedAt: 2,
    };
    aiStoreMock.getAnalysisReports.mockResolvedValue([interrupted]);
    const { useAIAnalysisStore } = await loadStore();

    await useAIAnalysisStore.getState().loadReports('book-hash');

    expect(useAIAnalysisStore.getState().reports[interrupted.id]).toEqual(
      expect.objectContaining({
        status: 'cancelled',
        error: expect.stringContaining('interrupted'),
      }),
    );
    expect(aiStoreMock.saveAnalysisReport).toHaveBeenCalledWith(
      expect.objectContaining({ id: interrupted.id, status: 'cancelled' }),
    );
  });
});
