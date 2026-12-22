// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => {
  const digests = new Map<string, DigestRecord>();
  const reports = new Map<string, AIAnalysisReport>();
  const conversations = new Map<string, AIConversation>();
  const messages = new Map<string, AIMessage>();
  const tombstones = new Map<string, AITombstone>();

  const ofBook = <T extends { bookHash: string }>(records: Map<string, T>, bookHash: string) =>
    [...records.values()].filter((record) => record.bookHash === bookHash);
  const tombstone = (id: string, bookHash: string) =>
    tombstones.set(id, { id, bookHash, deletedAt: Date.now() });

  const aiStore = {
    async getDigests(bookHash: string) {
      return ofBook(digests, bookHash);
    },
    async saveDigest(record: DigestRecord) {
      digests.set(record.id, record);
    },
    async deleteDigest(id: string) {
      const record = digests.get(id);
      digests.delete(id);
      if (record) tombstone(id, record.bookHash);
    },
    async getAnalysisReports(bookHash: string) {
      return ofBook(reports, bookHash);
    },
    async saveAnalysisReport(record: AIAnalysisReport) {
      reports.set(record.id, record);
    },
    async deleteAnalysisReport(id: string) {
      const record = reports.get(id);
      reports.delete(id);
      if (record) tombstone(id, record.bookHash);
    },
    async getConversations(bookHash: string) {
      return ofBook(conversations, bookHash);
    },
    async saveConversation(record: AIConversation) {
      conversations.set(record.id, record);
    },
    async deleteConversation(id: string) {
      const record = conversations.get(id);
      conversations.delete(id);
      for (const message of messages.values()) {
        if (message.conversationId === id) messages.delete(message.id);
      }
      if (record) tombstone(id, record.bookHash);
    },
    async getMessages(conversationId: string) {
      return [...messages.values()].filter((message) => message.conversationId === conversationId);
    },
    async saveMessage(message: AIMessage) {
      messages.set(message.id, message);
    },
    async getTombstones(bookHash: string) {
      return ofBook(tombstones, bookHash);
    },
    async saveTombstone(record: AITombstone) {
      tombstones.set(record.id, record);
    },
  };

  return {
    aiStore,
    digests,
    reports,
    conversations,
    messages,
    tombstones,
    destinations: [] as BookDataDestination[],
    lookedUp: [] as string[],
    reset: () => {
      digests.clear();
      reports.clear();
      conversations.clear();
      messages.clear();
      tombstones.clear();
    },
  };
});

vi.mock('@/services/ai/storage/aiStore', () => ({ aiStore: h.aiStore }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  default: { getAppService: async () => ({}) },
}));
vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  getBookDataDestinations: async (_app: unknown, bookHash: string) => {
    h.lookedUp.push(bookHash);
    return h.destinations;
  },
}));

import { syncAIData, syncBookAIData } from '@/services/ai/sync';
import type { AITombstone } from '@/services/ai/storage/aiStore';
import type { DigestRecord } from '@/services/ai/digest/types';
import type { AIAnalysisReport, AIConversation, AIMessage } from '@/services/ai/types';
import type { BookDataDestination } from '@/services/sync/bookData/types';

// A book hash has no dashes in it: the book key is `<hash>-<format>`.
const BOOK = 'a1b2c3';
const OTHER_BOOK = 'd4e5f6';

const digest = (updatedAt: number, summary = 'v1'): DigestRecord => ({
  kind: 'chapter',
  id: `${BOOK}:chapter:0`,
  bookHash: BOOK,
  sectionIndex: 0,
  chapterTitle: 'One',
  contentHash: 'content-0',
  status: 'complete',
  summary,
  characters: [],
  events: [],
  foreshadowing: { planted: [], paid: [] },
  quotes: [],
  model: 'model',
  createdAt: 1,
  updatedAt,
});

const report = (
  status: AIAnalysisReport['status'],
  updatedAt = 10,
  id = `${BOOK}:book`,
): AIAnalysisReport => ({
  id,
  bookHash: BOOK,
  bookTitle: 'Sea',
  kind: 'book',
  content: 'The sea takes them.',
  model: 'model',
  status,
  sources: [],
  createdAt: 1,
  updatedAt,
});

const conversation = (updatedAt = 10): AIConversation => ({
  id: 'conv-1',
  bookHash: BOOK,
  title: 'Chat',
  createdAt: 1,
  updatedAt,
});

const message = (createdAt = 2): AIMessage => ({
  id: 'msg-1',
  conversationId: 'conv-1',
  role: 'user',
  content: 'What happened?',
  createdAt,
});

// A destination in memory, such as Readest Cloud, with a log of what a sync
// asked of it.
const cloud = () => {
  const files = new Map<string, string>();
  const reads: string[] = [];
  const writes: string[] = [];
  const dest: BookDataDestination & { files: typeof files; reads: string[]; writes: string[] } = {
    id: 'readest',
    files,
    reads,
    writes,
    async list() {
      return new Set(files.keys());
    },
    async read(_hash, _kind, name) {
      reads.push(name);
      const body = files.get(name);
      return body === undefined ? null : (new TextEncoder().encode(body).buffer as ArrayBuffer);
    },
    async write(_hash, _kind, name, body) {
      writes.push(name);
      files.set(name, new TextDecoder().decode(body as ArrayBuffer));
    },
  };
  return dest;
};

/** This device's AI data, as the sync finds it. */
const seed = () => {
  h.digests.set(digest(100).id, digest(100));
  h.reports.set(report('complete').id, report('complete'));
  h.conversations.set(conversation().id, conversation());
  h.messages.set(message().id, message());
};

beforeEach(() => {
  h.reset();
  h.destinations = [];
  h.lookedUp.length = 0;
});

describe('syncAIData', () => {
  test('carries a book’s digests, reports and chats to another device', async () => {
    const dest = cloud();
    seed();
    // Nothing to take in yet: the first sync only sends.
    expect(await syncAIData(BOOK, [dest])).toBe(false);
    expect(dest.files.size).toBe(4);

    // Another device, with nothing of its own.
    h.reset();
    expect(await syncAIData(BOOK, [dest])).toBe(true);
    expect([...h.digests.values()]).toEqual([digest(100)]);
    expect([...h.reports.values()]).toEqual([report('complete')]);
    expect([...h.conversations.values()]).toEqual([conversation()]);
    expect([...h.messages.values()]).toEqual([message()]);

    // All taken in: nothing left to do.
    expect(await syncAIData(BOOK, [dest])).toBe(false);
  });

  test('uploads only what the destination lacks', async () => {
    const dest = cloud();
    seed();
    await syncAIData(BOOK, [dest]);
    expect(dest.writes).toHaveLength(4);

    dest.writes.length = 0;
    await syncAIData(BOOK, [dest]);
    expect(dest.writes).toHaveLength(0);
  });

  test('keeps the newest copy of a record, whichever device wrote it', async () => {
    const dest = cloud();
    h.digests.set(digest(100).id, digest(100));
    await syncAIData(BOOK, [dest]);

    // The second device edits the digest after taking it in.
    h.reset();
    await syncAIData(BOOK, [dest]);
    h.digests.set(digest(200, 'v2').id, digest(200, 'v2'));
    await syncAIData(BOOK, [dest]);

    // The first one had not changed its copy, so it follows.
    h.reset();
    h.digests.set(digest(100).id, digest(100));
    expect(await syncAIData(BOOK, [dest])).toBe(true);
    expect([...h.digests.values()]).toEqual([digest(200, 'v2')]);
  });

  test('leaves a report still running on the device that started it behind', async () => {
    const dest = cloud();
    h.reports.set(report('running').id, report('running'));
    const queued = report('queued', 11, `${BOOK}:chapter:1`);
    h.reports.set(queued.id, queued);
    await syncAIData(BOOK, [dest]);
    expect(dest.files.size).toBe(0);

    h.reset();
    h.reports.set(report('complete', 12).id, report('complete', 12));
    await syncAIData(BOOK, [dest]);
    h.reset();
    expect(await syncAIData(BOOK, [dest])).toBe(true);
    expect([...h.reports.values()]).toEqual([report('complete', 12)]);
  });

  test('carries a deleted chat to the other device, and keeps it deleted there', async () => {
    const dest = cloud();
    h.conversations.set(conversation().id, conversation());
    h.messages.set(message().id, message());
    await syncAIData(BOOK, [dest]);

    h.reset();
    await syncAIData(BOOK, [dest]);
    expect(h.conversations.size).toBe(1);
    expect(h.messages.size).toBe(1);

    // The first device deletes the chat.
    h.reset();
    h.conversations.set(conversation().id, conversation());
    h.messages.set(message().id, message());
    await h.aiStore.deleteConversation(conversation().id);
    await syncAIData(BOOK, [dest]);

    // The second one follows, and neither the chat nor its messages return.
    h.reset();
    h.conversations.set(conversation().id, conversation());
    h.messages.set(message().id, message());
    expect(await syncAIData(BOOK, [dest])).toBe(true);
    expect(h.conversations.size).toBe(0);
    expect(h.messages.size).toBe(0);
    expect(await syncAIData(BOOK, [dest])).toBe(false);
    expect(h.conversations.size).toBe(0);
    expect(h.messages.size).toBe(0);
  });

  test('ignores a file that is not the record its name promises', async () => {
    const dest = cloud();
    dest.files.set(`d-${encodeURIComponent(`${BOOK}:chapter:0`)}-100-abcdef0.json`, '{not json');
    dest.files.set(
      `r-${encodeURIComponent(`${BOOK}:book`)}-100-abcdef0.json`,
      JSON.stringify({ ...report('complete'), bookHash: OTHER_BOOK }),
    );
    dest.files.set('c-conv-1-100-abcdef0.json', JSON.stringify({ ...conversation(), title: 7 }));

    expect(await syncAIData(BOOK, [dest])).toBe(false);
    expect(h.digests.size).toBe(0);
    expect(h.reports.size).toBe(0);
    expect(h.conversations.size).toBe(0);
  });

  test('takes nothing in from a destination that cannot be listed', async () => {
    const dest = cloud();
    dest.list = async () => {
      throw new Error('offline');
    };
    seed();

    expect(await syncAIData(BOOK, [dest])).toBe(false);
    // It still sent what it had nowhere else to send.
    expect(dest.writes).toHaveLength(0);
  });
});

describe('syncBookAIData', () => {
  test('asks where the book’s data syncs, and stops when nowhere', async () => {
    expect(await syncBookAIData(`${BOOK}-epub`)).toBe(false);
    expect(h.lookedUp).toEqual([BOOK]);

    const dest = cloud();
    h.destinations = [dest];
    seed();
    await syncBookAIData(`${BOOK}-epub`);
    expect(h.lookedUp).toEqual([BOOK, BOOK]);
    expect(dest.writes).toHaveLength(4);
  });
});
