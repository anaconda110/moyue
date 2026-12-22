import { create } from 'zustand';

import type { BookDoc } from '@/libs/document';
import {
  generateAnalysis,
  getAnalysisChatModelName,
  getAnalysisReportId,
  type AnalysisRunContext,
} from '@/services/ai/analysisService';
import {
  importAiNovelReaderV2Reports,
  type AiNovelReaderV2ImportContext,
} from '@/services/ai/import/aiNovelReaderV2';
import { loadAiNovelReaderV2Dataset } from '@/services/ai/import/loadDataset';
import { runDigestPipeline } from '@/services/ai/digest/pipeline';
import { bookDigestId } from '@/services/ai/digest/types';
import {
  DEFAULT_DIGEST_STYLE,
  type BookDigest,
  type ChapterDigest,
  type DigestCoverage,
  type DigestPhase,
  type DigestStyle,
  type VolumeDigest,
} from '@/services/ai/digest/types';
import { aiStore } from '@/services/ai/storage/aiStore';
import type { AIAnalysisReport, AISettings } from '@/services/ai/types';

export type DigestRunStatus = 'idle' | 'running' | 'complete' | 'error' | 'cancelled';

/** Progress and results of the whole-book digest for one book. */
export interface DigestRunState {
  status: DigestRunStatus;
  phase: DigestPhase | null;
  done: number;
  total: number;
  /** Chapter or volume currently being worked on. */
  detail?: string;
  error?: string;
  chapters: ChapterDigest[];
  volumes: VolumeDigest[];
  book: BookDigest | null;
  failedSections: number[];
  /** How much of the book the digest covers; null until a run finishes. */
  coverage: DigestCoverage | null;
  /** Last section included; set for a read-so-far digest. */
  upToSection?: number;
  /** Detail/shape of the digest. */
  style?: DigestStyle;
  updatedAt: number;
}

export interface DigestRunContext {
  bookDoc: BookDoc;
  bookHash: string;
  bookTitle: string;
  authorName?: string;
  settings: AISettings;
  /** Last section to cover; omit for the whole book. */
  upToSection?: number;
  style?: DigestStyle;
}

interface AIAnalysisState {
  reports: Record<string, AIAnalysisReport>;
  loadedBooks: Record<string, boolean>;
  loadingBooks: Record<string, boolean>;
  loadReports: (
    bookHash: string,
    importContext?: Omit<AiNovelReaderV2ImportContext, 'bookHash'>,
    options?: { reload?: boolean },
  ) => Promise<void>;
  startAnalysis: (context: Omit<AnalysisRunContext, 'signal'>) => string;
  cancelAnalysis: (reportId: string) => void;
  deleteReport: (reportId: string) => Promise<void>;

  digestRuns: Record<string, DigestRunState>;
  loadDigests: (bookHash: string, upToSection?: number) => Promise<void>;
  startDigest: (context: DigestRunContext) => void;
  cancelDigest: (bookHash: string) => void;
}

// Scheduler state deliberately lives outside React. Closing the right-side
// panel must not cancel an analysis, and two books may analyze in parallel.
const bookQueueTails = new Map<string, Promise<void>>();
const taskControllers = new Map<string, AbortController>();
const activeRunTokens = new Map<string, number>();
let nextRunToken = 0;

// Digest runs are per book and independent of the report queue: a book may be
// summarized while another book's chapter analysis runs.
const digestControllers = new Map<string, AbortController>();
const digestRunTokens = new Map<string, number>();
let nextDigestRunToken = 0;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function emptyDigestRun(): DigestRunState {
  return {
    status: 'idle',
    phase: null,
    done: 0,
    total: 0,
    chapters: [],
    volumes: [],
    book: null,
    failedSections: [],
    coverage: null,
    updatedAt: 0,
  };
}

/** Read whatever the pipeline already persisted for this book and scope. */
async function readStoredDigests(
  bookHash: string,
  upToSection?: number,
): Promise<{
  chapters: ChapterDigest[];
  volumes: VolumeDigest[];
  book: BookDigest | null;
  failedSections: number[];
  coverage: DigestCoverage | null;
}> {
  const records = await aiStore.getDigests(bookHash);
  const book =
    records.find(
      (record): record is BookDigest =>
        record.kind === 'book' && record.id === bookDigestId(bookHash, upToSection),
    ) ?? null;
  const volumeIds = new Set(book?.volumeIds ?? []);
  const chapters = records
    .filter(
      (record): record is ChapterDigest =>
        record.kind === 'chapter' &&
        (upToSection === undefined || record.sectionIndex <= upToSection),
    )
    .sort((a, b) => a.sectionIndex - b.sectionIndex);
  const volumes = records
    .filter(
      (record): record is VolumeDigest =>
        record.kind === 'volume' &&
        (book ? volumeIds.has(record.id) : upToSection === undefined || record.to <= upToSection),
    )
    .sort((a, b) => a.from - b.from);
  return {
    chapters,
    volumes,
    book,
    failedSections: chapters
      .filter((chapter) => chapter.status === 'failed')
      .map((chapter) => chapter.sectionIndex),
    coverage: book?.coverage ?? null,
  };
}

async function persistReport(report: AIAnalysisReport): Promise<void> {
  try {
    await aiStore.saveAnalysisReport(report);
  } catch {
    // The in-memory run remains usable even if persistence is temporarily
    // unavailable (for example while IndexedDB is recovering).
  }
}

export const useAIAnalysisStore = create<AIAnalysisState>((set, get) => ({
  reports: {},
  loadedBooks: {},
  loadingBooks: {},

  digestRuns: {},

  loadReports: async (bookHash, importContext, options) => {
    if (!options?.reload && (get().loadedBooks[bookHash] || get().loadingBooks[bookHash])) return;
    set((state) => ({ loadingBooks: { ...state.loadingBooks, [bookHash]: true } }));
    try {
      if (importContext) {
        try {
          const dataset = await loadAiNovelReaderV2Dataset(bookHash);
          const importArgs = { bookHash, ...importContext };
          if (dataset) {
            await importAiNovelReaderV2Reports(importArgs, { dataset });
          } else {
            await importAiNovelReaderV2Reports(importArgs);
          }
        } catch {
          // A failed one-time import must not hide reports already in storage.
        }
      }
      const stored = await aiStore.getAnalysisReports(bookHash);
      const current = get().reports;
      const reports = { ...current };
      if (options?.reload) {
        // A sync may have dropped a report another device deleted.
        const storedIds = new Set(stored.map((report) => report.id));
        for (const [id, report] of Object.entries(reports)) {
          if (report.bookHash !== bookHash || storedIds.has(id)) continue;
          if (report.status === 'queued' || report.status === 'running') continue;
          delete reports[id];
        }
      }
      for (const storedReport of stored) {
        const existing = current[storedReport.id];
        if (existing && (existing.status === 'queued' || existing.status === 'running')) continue;
        if (storedReport.status === 'queued' || storedReport.status === 'running') {
          const interrupted: AIAnalysisReport = {
            ...storedReport,
            status: 'cancelled',
            error: 'Analysis was interrupted before it finished. You can retry it.',
            updatedAt: Date.now(),
          };
          reports[storedReport.id] = interrupted;
          void persistReport(interrupted);
        } else {
          reports[storedReport.id] = storedReport;
        }
      }
      set((state) => ({
        reports,
        loadedBooks: { ...state.loadedBooks, [bookHash]: true },
        loadingBooks: { ...state.loadingBooks, [bookHash]: false },
      }));
    } catch {
      set((state) => ({
        loadedBooks: { ...state.loadedBooks, [bookHash]: true },
        loadingBooks: { ...state.loadingBooks, [bookHash]: false },
      }));
    }
  },

  startAnalysis: (context) => {
    const reportId = getAnalysisReportId(
      context.bookHash,
      context.kind,
      context.kind === 'chapter' ? context.sectionIndex : undefined,
    );
    const existing = get().reports[reportId];
    if (existing?.status === 'queued' || existing?.status === 'running') return reportId;

    const now = Date.now();
    const report: AIAnalysisReport = {
      id: reportId,
      bookHash: context.bookHash,
      bookTitle: context.bookTitle,
      kind: context.kind,
      sectionIndex: context.kind === 'chapter' ? context.sectionIndex : undefined,
      chapterTitle: context.kind === 'chapter' ? (context.chapterTitle ?? undefined) : undefined,
      content: '',
      model: getAnalysisChatModelName(context.settings),
      status: 'queued',
      sources: [],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const controller = new AbortController();
    const runToken = ++nextRunToken;
    taskControllers.set(reportId, controller);
    activeRunTokens.set(reportId, runToken);
    set((state) => ({ reports: { ...state.reports, [reportId]: report } }));
    void persistReport(report);

    const previous = bookQueueTails.get(context.bookHash) ?? Promise.resolve();
    const tail = previous
      .catch(() => undefined)
      .then(async () => {
        if (controller.signal.aborted || activeRunTokens.get(reportId) !== runToken) return;

        const running: AIAnalysisReport = {
          ...(get().reports[reportId] ?? report),
          status: 'running',
          error: undefined,
          updatedAt: Date.now(),
        };
        set((state) => ({ reports: { ...state.reports, [reportId]: running } }));
        await persistReport(running);

        try {
          const result = await generateAnalysis({ ...context, signal: controller.signal });
          if (controller.signal.aborted || activeRunTokens.get(reportId) !== runToken) return;
          const complete: AIAnalysisReport = {
            ...running,
            content: result.content,
            model: result.model,
            sources: result.sources,
            coverage: result.coverage,
            status: 'complete',
            error: undefined,
            updatedAt: Date.now(),
          };
          set((state) => ({ reports: { ...state.reports, [reportId]: complete } }));
          await persistReport(complete);
        } catch (error) {
          if (activeRunTokens.get(reportId) !== runToken) return;
          const cancelled = controller.signal.aborted || (error as Error)?.name === 'AbortError';
          const failed: AIAnalysisReport = {
            ...(get().reports[reportId] ?? running),
            status: cancelled ? 'cancelled' : 'error',
            error: cancelled ? 'Analysis was cancelled. You can retry it.' : errorMessage(error),
            updatedAt: Date.now(),
          };
          set((state) => ({ reports: { ...state.reports, [reportId]: failed } }));
          await persistReport(failed);
        } finally {
          if (taskControllers.get(reportId) === controller) taskControllers.delete(reportId);
        }
      });

    bookQueueTails.set(context.bookHash, tail);
    void tail.finally(() => {
      if (bookQueueTails.get(context.bookHash) === tail) {
        bookQueueTails.delete(context.bookHash);
      }
      if (activeRunTokens.get(reportId) === runToken) activeRunTokens.delete(reportId);
    });

    return reportId;
  },

  cancelAnalysis: (reportId) => {
    const controller = taskControllers.get(reportId);
    controller?.abort();
    taskControllers.delete(reportId);
    activeRunTokens.delete(reportId);
    const report = get().reports[reportId];
    if (!report || (report.status !== 'queued' && report.status !== 'running')) return;
    const cancelled: AIAnalysisReport = {
      ...report,
      status: 'cancelled',
      error: 'Analysis was cancelled. You can retry it.',
      updatedAt: Date.now(),
    };
    set((state) => ({ reports: { ...state.reports, [reportId]: cancelled } }));
    void persistReport(cancelled);
  },

  loadDigests: async (bookHash, upToSection) => {
    if (!bookHash || get().digestRuns[bookHash]?.status === 'running') return;
    try {
      const stored = await readStoredDigests(bookHash, upToSection);
      if (get().digestRuns[bookHash]?.status === 'running') return;
      set((state) => ({
        digestRuns: {
          ...state.digestRuns,
          [bookHash]: {
            ...emptyDigestRun(),
            ...stored,
            upToSection,
            style: stored.book?.style ?? DEFAULT_DIGEST_STYLE,
            status: stored.book ? 'complete' : 'idle',
            phase: stored.book ? 'book' : null,
            updatedAt: Date.now(),
          },
        },
      }));
    } catch {
      // Storage unavailable: leave the digest panel in its empty state.
    }
  },

  startDigest: (context) => {
    const { bookHash } = context;
    if (get().digestRuns[bookHash]?.status === 'running') return;

    const controller = new AbortController();
    const token = ++nextDigestRunToken;
    digestControllers.set(bookHash, controller);
    digestRunTokens.set(bookHash, token);

    const previous = get().digestRuns[bookHash];
    set((state) => ({
      digestRuns: {
        ...state.digestRuns,
        [bookHash]: {
          ...(previous ?? emptyDigestRun()),
          status: 'running',
          phase: 'chapter',
          done: 0,
          total: 0,
          detail: undefined,
          error: undefined,
          upToSection: context.upToSection,
          style: context.style ?? DEFAULT_DIGEST_STYLE,
          updatedAt: Date.now(),
        },
      },
    }));

    void (async () => {
      try {
        const result = await runDigestPipeline({
          bookDoc: context.bookDoc,
          bookHash,
          bookTitle: context.bookTitle,
          authorName: context.authorName,
          settings: context.settings,
          signal: controller.signal,
          upToSection: context.upToSection,
          style: context.style,
          // An unfinished run resumes and keeps the volumes it already built.
          // A finished digest is explicitly regenerated, so its merges are
          // rebuilt from the (possibly unchanged) chapters.
          reuseMerges: previous?.status !== 'complete',
          onProgress: (progress) => {
            if (digestRunTokens.get(bookHash) !== token) return;
            set((state) => ({
              digestRuns: {
                ...state.digestRuns,
                [bookHash]: {
                  ...(state.digestRuns[bookHash] ?? emptyDigestRun()),
                  status: 'running',
                  phase: progress.phase,
                  done: progress.done,
                  total: progress.total,
                  detail: progress.detail,
                  updatedAt: Date.now(),
                },
              },
            }));
          },
        });
        if (digestRunTokens.get(bookHash) !== token) return;
        set((state) => ({
          digestRuns: {
            ...state.digestRuns,
            [bookHash]: {
              status: 'complete',
              phase: 'book',
              done: 1,
              total: 1,
              chapters: result.chapters,
              volumes: result.volumes,
              book: result.book,
              failedSections: result.failedSections,
              coverage: result.coverage,
              upToSection: context.upToSection,
              style: context.style ?? DEFAULT_DIGEST_STYLE,
              updatedAt: Date.now(),
            },
          },
        }));
      } catch (error) {
        if (digestRunTokens.get(bookHash) !== token) return;
        const cancelled = controller.signal.aborted || (error as Error)?.name === 'AbortError';
        let stored: Awaited<ReturnType<typeof readStoredDigests>> | null = null;
        try {
          stored = await readStoredDigests(bookHash, context.upToSection);
        } catch {
          // Keep the in-memory run; the failure still needs to surface.
        }
        set((state) => ({
          digestRuns: {
            ...state.digestRuns,
            [bookHash]: {
              ...(state.digestRuns[bookHash] ?? emptyDigestRun()),
              ...(stored ?? {}),
              status: cancelled ? 'cancelled' : 'error',
              phase: null,
              detail: undefined,
              error: cancelled ? undefined : errorMessage(error),
              updatedAt: Date.now(),
            },
          },
        }));
      } finally {
        if (digestControllers.get(bookHash) === controller) digestControllers.delete(bookHash);
        if (digestRunTokens.get(bookHash) === token) digestRunTokens.delete(bookHash);
      }
    })();
  },

  cancelDigest: (bookHash) => {
    const controller = digestControllers.get(bookHash);
    controller?.abort();
    digestControllers.delete(bookHash);
    digestRunTokens.delete(bookHash);
    const current = get().digestRuns[bookHash];
    if (current?.status !== 'running') return;
    set((state) => ({
      digestRuns: {
        ...state.digestRuns,
        [bookHash]: {
          ...current,
          status: 'cancelled',
          phase: null,
          detail: undefined,
          updatedAt: Date.now(),
        },
      },
    }));
    // The pipeline persists each chapter as it finishes; keep those.
    void (async () => {
      try {
        const stored = await readStoredDigests(bookHash, current.upToSection);
        set((state) => {
          const run = state.digestRuns[bookHash];
          if (run?.status !== 'cancelled') return state;
          return {
            digestRuns: {
              ...state.digestRuns,
              [bookHash]: { ...run, ...stored, updatedAt: Date.now() },
            },
          };
        });
      } catch {
        // The in-memory chapters are already the ones completed so far.
      }
    })();
  },

  deleteReport: async (reportId) => {
    taskControllers.get(reportId)?.abort();
    taskControllers.delete(reportId);
    activeRunTokens.delete(reportId);
    set((state) => {
      const reports = { ...state.reports };
      delete reports[reportId];
      return { reports };
    });
    await aiStore.deleteAnalysisReport(reportId);
  },
}));
