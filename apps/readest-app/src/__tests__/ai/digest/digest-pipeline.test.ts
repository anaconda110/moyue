// @vitest-environment jsdom
import { APICallError } from 'ai';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { BookDoc } from '@/libs/document';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { estimateDigestRun } from '@/services/ai/digest/estimate';
import {
  runDigestPipeline,
  type DigestPipelineOptions,
  type DigestStore,
} from '@/services/ai/digest/pipeline';
import type { DigestProgress, DigestRecord } from '@/services/ai/digest/types';
import type { AISettings } from '@/services/ai/types';

const { generateTextMock } = vi.hoisted(() => ({ generateTextMock: vi.fn() }));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: generateTextMock,
}));

vi.mock('@/services/ai/providers', () => ({
  getAIProvider: () => ({ getModel: () => 'digest-model' }),
}));

const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true, provider: 'ollama' };

const CHAPTER_JSON = JSON.stringify({
  summary: 'The hero leaves home.',
  characters: [{ name: 'Hero', change: 'commits to the journey' }],
  events: [{ text: 'The village burns', importance: 3 }],
  foreshadowing: { planted: ['the broken sword'], paid: [] },
  quotes: ['We ride at dawn.'],
});

const VOLUME_JSON = JSON.stringify({
  summary: 'One volume of the journey.',
  arcs: ['the road out of the village'],
  characters: [{ name: 'Hero', change: 'hardens' }],
  threads: ['who burned the village'],
});

const BOOK_JSON = JSON.stringify({
  logline: 'A hero rises.',
  themes: ['growth'],
  characterArcs: [{ name: 'Hero', change: 'rises' }],
  structure: [{ part: 'One', summary: 'the journey begins' }],
  threads: ['the broken sword'],
});

function defaultResponder(prompt: string): string {
  if (prompt.includes('You are compressing part')) return 'Notes about this part of the chapter.';
  if (prompt.includes('Merge these chapter digests')) return VOLUME_JSON;
  if (prompt.includes('Write the whole-book digest')) return BOOK_JSON;
  return CHAPTER_JSON;
}

let responder: (prompt: string) => string = defaultResponder;

class FakeDigestStore implements DigestStore {
  records = new Map<string, DigestRecord>();

  async getDigests(bookHash: string): Promise<DigestRecord[]> {
    return [...this.records.values()].filter((record) => record.bookHash === bookHash);
  }

  async saveDigest(record: DigestRecord): Promise<void> {
    this.records.set(record.id, record);
  }

  async deleteDigest(id: string): Promise<void> {
    this.records.delete(id);
  }

  async clearDigests(bookHash: string): Promise<void> {
    for (const [id, record] of this.records) {
      if (record.bookHash === bookHash) this.records.delete(id);
    }
  }
}

function makeBook(sectionTexts: string[]): BookDoc {
  return {
    metadata: { title: 'Test Book', author: 'Test Author' },
    toc: sectionTexts.map((_, index) => ({
      id: index,
      label: `Chapter ${index + 1}`,
      href: `chapter-${index + 1}.xhtml`,
      index: 0,
    })),
    sections: sectionTexts.map((text) => ({
      id: `s-${text.length}`,
      cfi: '',
      size: text.length,
      linear: 'yes',
      createDocument: async () => {
        const doc = document.implementation.createHTMLDocument('chapter');
        doc.body.textContent = text;
        return doc;
      },
    })),
  } as unknown as BookDoc;
}

function run(overrides: Partial<DigestPipelineOptions> = {}): ReturnType<typeof runDigestPipeline> {
  return runDigestPipeline({
    bookDoc: makeBook(['Alpha text', 'Beta text', 'Gamma text']),
    bookHash: 'bookhash',
    bookTitle: 'Test Book',
    authorName: 'Test Author',
    settings,
    store: new FakeDigestStore(),
    concurrency: 2,
    chaptersPerVolume: 10,
    ...overrides,
  });
}

const prompts = () =>
  generateTextMock.mock.calls.map((call) => (call[0] as { prompt: string }).prompt);
const chapterCalls = () => prompts().filter((prompt) => prompt.includes('Digest the chapter'));
const partialCalls = () =>
  prompts().filter((prompt) => prompt.includes('You are compressing part'));

beforeEach(() => {
  responder = defaultResponder;
  generateTextMock.mockReset();
  generateTextMock.mockImplementation(async ({ prompt }: { prompt: string }) => ({
    text: responder(prompt),
  }));
});

describe('runDigestPipeline', () => {
  test('summarizes every chapter, merges a volume and then the book', async () => {
    const store = new FakeDigestStore();
    const progress: DigestProgress[] = [];

    const result = await run({ store, onProgress: (event) => progress.push(event) });

    expect(result.chapters.map((chapter) => chapter.status)).toEqual([
      'complete',
      'complete',
      'complete',
    ]);
    expect(result.chapters.map((chapter) => chapter.chapterTitle)).toEqual([
      'Chapter 1',
      'Chapter 2',
      'Chapter 3',
    ]);
    expect(result.failedSections).toEqual([]);
    expect(result.volumes).toHaveLength(1);
    expect(result.volumes[0]).toEqual(
      expect.objectContaining({
        from: 0,
        to: 2,
        summary: 'One volume of the journey.',
        chapterIds: ['bookhash:chapter:0', 'bookhash:chapter:1', 'bookhash:chapter:2'],
      }),
    );
    expect(result.book).toEqual(
      expect.objectContaining({
        id: 'bookhash:book',
        bookTitle: 'Test Book',
        logline: 'A hero rises.',
        volumeIds: ['bookhash:volume:0-2'],
      }),
    );
    // 3 chapters + 1 volume + 1 book
    expect(generateTextMock).toHaveBeenCalledTimes(5);
    expect(store.records.size).toBe(5);
    expect(progress[0]).toEqual({ phase: 'chapter', done: 0, total: 3 });
    expect(progress.at(-1)).toEqual({ phase: 'book', done: 1, total: 1 });
    expect(progress.some((event) => event.phase === 'volume' && event.done === 1)).toBe(true);
  });

  test('skips chapters whose contentHash is unchanged and reuses the merges', async () => {
    const store = new FakeDigestStore();
    await run({ store });
    generateTextMock.mockClear();

    const second = await run({ store });

    expect(chapterCalls()).toHaveLength(0);
    // Nothing changed, so the stored volume and book are reused too.
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(second.skippedSections).toEqual([0, 1, 2]);
    expect(second.chapters.every((chapter) => chapter.status === 'complete')).toBe(true);
    expect(second.volumes[0]?.summary).toBe('One volume of the journey.');
    expect(second.book.logline).toBe('A hero rises.');
    expect(store.records.size).toBe(5);
  });

  test('regenerates the merges when the user asks for a fresh digest', async () => {
    const store = new FakeDigestStore();
    await run({ store });
    generateTextMock.mockClear();

    const second = await run({ store, reuseMerges: false });

    expect(chapterCalls()).toHaveLength(0);
    // The unchanged chapters are kept, but the volume and the book are rewritten.
    expect(generateTextMock).toHaveBeenCalledTimes(2);
    expect(second.volumes[0]?.summary).toBe('One volume of the journey.');
  });

  test('regenerates chapter digests written by a different model', async () => {
    const store = new FakeDigestStore();
    await run({ store });
    for (const record of store.records.values()) {
      if (record.kind === 'chapter') record.model = 'an-older-model';
    }
    generateTextMock.mockClear();

    const second = await run({ store });

    expect(chapterCalls()).toHaveLength(3);
    expect(second.chapters.every((chapter) => chapter.model !== 'an-older-model')).toBe(true);
  });

  test('keeps a generated chapter when saving its digest fails', async () => {
    const store = new FakeDigestStore();
    const save = store.saveDigest.bind(store);
    vi.spyOn(store, 'saveDigest').mockImplementation(async (record) => {
      if (record.kind === 'chapter' && record.sectionIndex === 1) {
        throw new Error('QuotaExceededError');
      }
      await save(record);
    });

    const result = await run({ store });

    expect(result.failedSections).toEqual([]);
    expect(result.chapters[1]?.status).toBe('complete');
    expect(result.chapters[1]?.summary).toBe('The hero leaves home.');
    expect(result.volumes[0]?.chapterIds).toContain('bookhash:chapter:1');
    // The in-memory digest is kept even though storage rejected it.
    expect(store.records.has('bookhash:chapter:1')).toBe(false);
  });

  test('retries a malformed chapter reply once before giving up', async () => {
    let chapterTwoCalls = 0;
    responder = (prompt) => {
      if (prompt.includes('"Chapter 2"')) {
        chapterTwoCalls += 1;
        return chapterTwoCalls === 1 ? 'Sorry, I cannot do JSON.' : CHAPTER_JSON;
      }
      return defaultResponder(prompt);
    };

    const result = await run();

    expect(chapterTwoCalls).toBe(2);
    expect(result.failedSections).toEqual([]);
    expect(result.chapters[1]?.status).toBe('complete');
  });

  test('records a permanently failed chapter and still finishes the book', async () => {
    responder = (prompt) =>
      prompt.includes('"Chapter 2"') ? 'Still not JSON.' : defaultResponder(prompt);

    const store = new FakeDigestStore();
    const result = await run({ store });

    expect(result.failedSections).toEqual([1]);
    expect(result.chapters.map((chapter) => chapter.status)).toEqual([
      'complete',
      'failed',
      'complete',
    ]);
    expect(result.chapters[1]).toEqual(
      expect.objectContaining({ error: expect.stringContaining('JSON'), summary: '' }),
    );
    // The volume is built from the two chapters that succeeded.
    expect(result.volumes[0]?.chapterIds).toEqual(['bookhash:chapter:0', 'bookhash:chapter:2']);
    expect(result.book.logline).toBe('A hero rises.');
    const storedFailure = store.records.get('bookhash:chapter:1');
    expect(storedFailure).toEqual(expect.objectContaining({ status: 'failed' }));
  });

  test('never runs more chapters at once than the concurrency limit', async () => {
    let active = 0;
    let maxActive = 0;
    generateTextMock.mockImplementation(async ({ prompt }: { prompt: string }) => {
      if (!prompt.includes('Digest the chapter')) return { text: defaultResponder(prompt) };
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { text: CHAPTER_JSON };
    });

    await run({
      bookDoc: makeBook(['a', 'b', 'c', 'd', 'e', 'f']),
      concurrency: 2,
    });

    expect(maxActive).toBe(2);
  });

  test('stops when the signal aborts and leaves the book digest unwritten', async () => {
    const controller = new AbortController();
    responder = (prompt) => {
      if (prompt.includes('"Chapter 2"')) controller.abort();
      return defaultResponder(prompt);
    };

    const store = new FakeDigestStore();
    await expect(run({ store, signal: controller.signal, concurrency: 1 })).rejects.toThrow();

    expect(store.records.has('bookhash:book')).toBe(false);
    expect(store.records.has('bookhash:volume:0-2')).toBe(false);
  });

  test('map-reduces a chapter that exceeds the single-call budget', async () => {
    const longChapter = 'The road went on. '.repeat(2_000); // ~36k chars

    const result = await run({ bookDoc: makeBook([longChapter]), concurrency: 1 });

    expect(partialCalls().length).toBeGreaterThanOrEqual(2);
    expect(chapterCalls()).toHaveLength(1);
    expect(result.chapters[0]?.status).toBe('complete');
    expect(result.chapters[0]?.summary).toBe('The hero leaves home.');
    // Partial summaries get the smaller budget, the chapter merge the full one.
    const partialBudgets = generateTextMock.mock.calls
      .map((call) => call[0] as { prompt: string; maxOutputTokens: number })
      .filter((args) => args.prompt.includes('You are compressing part'))
      .map((args) => args.maxOutputTokens);
    expect(partialBudgets.length).toBeGreaterThanOrEqual(2);
    expect(new Set(partialBudgets)).toEqual(new Set([2048]));
    const mergeBudget = generateTextMock.mock.calls
      .map((call) => call[0] as { prompt: string; maxOutputTokens: number })
      .find((args) => args.prompt.includes('Digest the chapter'))!.maxOutputTokens;
    expect(mergeBudget).toBe(4096);
    // Every part of the chapter is present in the merge prompt.
    const mergePrompt = chapterCalls()[0]!;
    expect(mergePrompt).toContain('Part 1/');
    expect(mergePrompt).toContain('Notes about this part of the chapter.');
  });

  test('reports coverage with a reason for every section that was dropped', async () => {
    const policyBody = JSON.stringify({
      error: { message: 'Inappropriate input/output rejected for security reasons' },
    });
    generateTextMock.mockImplementation(async ({ prompt }: { prompt: string }) => {
      if (prompt.includes('"Chapter 2"')) {
        throw new APICallError({
          message: 'Bad Request',
          url: 'http://gateway.test/v1/chat/completions',
          requestBodyValues: {},
          statusCode: 400,
          responseBody: policyBody,
          isRetryable: false,
        });
      }
      if (prompt.includes('"Chapter 4"')) return { text: '   ' };
      return { text: defaultResponder(prompt) };
    });

    const store = new FakeDigestStore();
    const result = await run({
      bookDoc: makeBook(['Alpha text', 'Beta text', '   ', 'Delta text']),
      store,
      concurrency: 2,
    });

    expect(result.coverage).toEqual({
      total: 4,
      completed: 1,
      skipped: 1,
      failed: [
        { sectionIndex: 1, reason: 'content-policy' },
        { sectionIndex: 3, reason: 'empty-response' },
      ],
    });
    // The refused chapter is called once; the empty one is retried by the model layer.
    expect(prompts().filter((prompt) => prompt.includes('"Chapter 2"'))).toHaveLength(1);
    expect(prompts().filter((prompt) => prompt.includes('"Chapter 4"'))).toHaveLength(3);

    const refused = result.chapters.find((chapter) => chapter.sectionIndex === 1);
    expect(refused).toEqual(
      expect.objectContaining({ status: 'failed', failureReason: 'content-policy' }),
    );
    expect(result.book.coverage).toEqual(result.coverage);
    expect(store.records.get('bookhash:book')).toEqual(
      expect.objectContaining({ coverage: result.coverage }),
    );
  });

  test('limits the run to the chapters the reader has reached', async () => {
    const store = new FakeDigestStore();

    const result = await run({ store, upToSection: 1 });

    expect(result.chapters.map((chapter) => chapter.sectionIndex)).toEqual([0, 1]);
    expect(result.volumes).toHaveLength(1);
    expect(result.volumes[0]).toEqual(expect.objectContaining({ from: 0, to: 1 }));
    expect(result.book.id).toBe('bookhash:book:upto:1');
    expect(result.book.sectionLimit).toBe(1);
    expect(result.coverage.total).toBe(2);
    // 2 chapters + 1 volume + 1 book; the full-book record is untouched.
    expect(generateTextMock).toHaveBeenCalledTimes(4);
    expect(store.records.has('bookhash:book')).toBe(false);
  });

  test('tells the model a read-so-far digest stops at the current chapter', async () => {
    await run({ bookDoc: makeBook(['a', 'b', 'c']), upToSection: 1 });

    const bookPrompt = prompts().find((prompt) => prompt.includes('Write the whole-book digest'))!;
    expect(bookPrompt).toContain('chapters 1–2');
    expect(bookPrompt).toContain('Do not speculate');
  });

  test('estimates the model calls before a run starts', () => {
    expect(estimateDigestRun(makeBook(['a', 'b', 'c']), 1)).toEqual({
      chapters: 2,
      volumeCalls: 1,
      totalCalls: 4,
      approxTokens: 1,
    });
    expect(estimateDigestRun(makeBook(['a', 'b', 'c']))).toEqual({
      chapters: 3,
      volumeCalls: 1,
      totalCalls: 5,
      approxTokens: 1,
    });
  });

  test('regenerates chapters when the summary style changes', async () => {
    const store = new FakeDigestStore();
    await run({ store });
    generateTextMock.mockClear();

    const second = await run({ store, style: 'brief' });

    expect(chapterCalls()).toHaveLength(3);
    expect(second.chapters.every((chapter) => chapter.style === 'brief')).toBe(true);
    expect(chapterCalls()[0]).toContain('80–120 words');
  });

  test('reuses a stored read-so-far digest on a second run', async () => {
    const store = new FakeDigestStore();
    await run({ store, upToSection: 1 });
    generateTextMock.mockClear();

    const second = await run({ store, upToSection: 1 });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(second.book.id).toBe('bookhash:book:upto:1');
  });

  test('drops a quote the model made up', async () => {
    responder = (prompt) =>
      prompt.includes('Digest the chapter')
        ? JSON.stringify({
            ...JSON.parse(CHAPTER_JSON),
            quotes: ['Alpha text appears here', 'A line that was never written'],
          })
        : defaultResponder(prompt);

    const result = await run({ bookDoc: makeBook(['Alpha text appears here.']) });

    expect(result.chapters[0]?.quotes).toEqual(['Alpha text appears here']);
  });

  test('counts cached chapters as covered on a second run', async () => {
    const store = new FakeDigestStore();
    await run({ store });
    generateTextMock.mockClear();

    const second = await run({ store });

    expect(second.coverage).toEqual({ total: 3, completed: 3, skipped: 0, failed: [] });
  });

  test('refuses to run when AI is disabled', async () => {
    await expect(run({ settings: { ...settings, enabled: false } })).rejects.toThrow(
      /AI is disabled/,
    );
    expect(generateTextMock).not.toHaveBeenCalled();
  });
});
