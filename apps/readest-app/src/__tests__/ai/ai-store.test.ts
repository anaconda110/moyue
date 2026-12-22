// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';

vi.mock('lunr', () => {
  // lunr is one callable that carries Index, Builder and stemmer, so a default
  // import gets that object; the mock keeps the same shape.
  const build = vi.fn(() => ({
    search: vi.fn(() => []),
  }));
  return {
    default: Object.assign(build, {
      Index: {
        load: vi.fn(() => ({
          search: vi.fn(() => []),
        })),
      },
      Builder: {},
      stemmer: vi.fn(),
    }),
  };
});

// In-memory IndexedDB mock supporting stores, indexes, getAll, and cursors
const createMockIDB = () => {
  type RecordObj = Record<string, unknown>;
  interface StoreDef {
    keyPath: string;
    records: Map<string, RecordObj>;
    indexes: Map<string, string>;
  }

  const stores = new Map<string, StoreDef>();
  let nextTxAbort: { shouldAbort: boolean; error: Error | null } | null = null;
  let failNextVersionedOpen = false;
  let currentVersion = 0;

  const makeDB = () => ({
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      const def: StoreDef = {
        keyPath: opts?.keyPath ?? 'id',
        records: new Map(),
        indexes: new Map(),
      };
      stores.set(name, def);
      return {
        createIndex: (indexName: string, keyPath: string) => {
          def.indexes.set(indexName, keyPath);
        },
      };
    },
    close: vi.fn(),
    transaction: () => {
      let pending = 0;
      let completed = false;
      const abortConfig = nextTxAbort;
      nextTxAbort = null;
      const tx: {
        objectStore: (name: string) => unknown;
        oncomplete: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        error: Error | null;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore: (name: string) => {
          const def = stores.get(name)!;
          const schedule = (fn: () => void) => {
            pending++;
            queueMicrotask(() => {
              fn();
              pending--;
              if (pending === 0 && !completed) {
                completed = true;
                if (abortConfig?.shouldAbort) {
                  tx.error = abortConfig.error;
                  queueMicrotask(() => tx.onabort?.());
                } else {
                  queueMicrotask(() => tx.oncomplete?.());
                }
              }
            });
          };

          return {
            put: (value: RecordObj) => {
              const req: { onsuccess: (() => void) | null; onerror: (() => void) | null } = {
                onsuccess: null,
                onerror: null,
              };
              schedule(() => {
                const key = String(value[def.keyPath]);
                def.records.set(key, { ...value });
                req.onsuccess?.();
              });
              return req;
            },
            get: (key: string) => {
              const req: {
                onsuccess: (() => void) | null;
                onerror: (() => void) | null;
                result: unknown;
              } = { onsuccess: null, onerror: null, result: undefined };
              schedule(() => {
                req.result = def.records.get(key);
                req.onsuccess?.();
              });
              return req;
            },
            getAll: () => {
              const req: {
                onsuccess: (() => void) | null;
                onerror: (() => void) | null;
                result: RecordObj[];
              } = { onsuccess: null, onerror: null, result: [] };
              schedule(() => {
                req.result = Array.from(def.records.values()).map((r) => ({ ...r }));
                req.onsuccess?.();
              });
              return req;
            },
            delete: (key: string) => {
              const req: { onsuccess: (() => void) | null; onerror: (() => void) | null } = {
                onsuccess: null,
                onerror: null,
              };
              schedule(() => {
                def.records.delete(key);
                req.onsuccess?.();
              });
              return req;
            },
            index: (indexName: string) => {
              const field = def.indexes.get(indexName) ?? indexName;
              return {
                getAll: (matchKey: string) => {
                  const req: {
                    onsuccess: (() => void) | null;
                    onerror: (() => void) | null;
                    result: RecordObj[];
                  } = { onsuccess: null, onerror: null, result: [] };
                  schedule(() => {
                    req.result = Array.from(def.records.values())
                      .filter((r) => r[field] === matchKey)
                      .map((r) => ({ ...r }));
                    req.onsuccess?.();
                  });
                  return req;
                },
                openCursor: (matchKey: string) => {
                  const req: {
                    onsuccess: ((e: { target: unknown }) => void) | null;
                    onerror: (() => void) | null;
                    result: unknown;
                  } = { onsuccess: null, onerror: null, result: null };

                  const entries = Array.from(def.records.entries()).filter(
                    ([, val]) => val[field] === matchKey,
                  );
                  let idx = 0;

                  const advance = () => {
                    schedule(() => {
                      if (idx < entries.length) {
                        const [k, v] = entries[idx++]!;
                        req.result = {
                          key: k,
                          value: { ...v },
                          delete: () => {
                            def.records.delete(k);
                          },
                          continue: () => {
                            advance();
                          },
                        };
                      } else {
                        req.result = null;
                      }
                      req.onsuccess?.({ target: req });
                    });
                  };

                  advance();
                  return req;
                },
              };
            },
          };
        },
      };
      return tx;
    },
  });

  return {
    reset: () => {
      stores.clear();
      nextTxAbort = null;
      currentVersion = 0;
    },
    abortNextTransaction: (error: Error | null = null) => {
      nextTxAbort = { shouldAbort: true, error };
    },
    failNextVersionedOpen: () => {
      failNextVersionedOpen = true;
    },
    /** Pre-create stores as an older schema version would have left them. */
    seed: (names: string[], version: number) => {
      for (const name of names) {
        stores.set(name, { keyPath: 'id', records: new Map(), indexes: new Map() });
      }
      currentVersion = version;
    },
    hasStore: (name: string) => stores.has(name),
    open: vi.fn((_name?: string, version?: number) => {
      const db = makeDB();
      const req: {
        result: ReturnType<typeof makeDB>;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
        onupgradeneeded: ((e: { target: unknown; oldVersion: number }) => void) | null;
        error: Error | null;
      } = {
        result: db,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        error: null,
      };
      if (failNextVersionedOpen && version !== undefined) {
        failNextVersionedOpen = false;
        req.error = Object.assign(
          new Error('The requested version is less than the existing version.'),
          { name: 'VersionError' },
        );
        queueMicrotask(() => req.onerror?.());
        return req;
      }
      queueMicrotask(() => {
        // IndexedDB runs the upgrade only when the requested version is newer
        // than the stored one; that is the whole point of bumping DB_VERSION.
        if (version !== undefined && version > currentVersion) {
          req.onupgradeneeded?.({ target: req, oldVersion: currentVersion });
          currentVersion = version;
        } else if (version === undefined && stores.size === 0) {
          req.onupgradeneeded?.({ target: req, oldVersion: 0 });
        }
        req.onsuccess?.();
      });
      return req;
    }),
  };
};

const mockIDB = createMockIDB();
vi.stubGlobal('indexedDB', mockIDB);

import type { AIConversation, AIMessage, TextChunk } from '@/services/ai/types';
import type { DigestRecord } from '@/services/ai/digest/types';
import { aiStore } from '@/services/ai/storage/aiStore';

describe('AI Store', () => {
  describe('cosineSimilarity', () => {
    // inline implementation for testing since it's private
    const cosineSimilarity = (a: number[], b: number[]): number => {
      if (a.length !== b.length) return 0;
      let dotProduct = 0;
      let normA = 0;
      let normB = 0;
      for (let i = 0; i < a.length; i++) {
        dotProduct += a[i]! * b[i]!;
        normA += a[i]! * a[i]!;
        normB += b[i]! * b[i]!;
      }
      const denominator = Math.sqrt(normA) * Math.sqrt(normB);
      return denominator === 0 ? 0 : dotProduct / denominator;
    };

    test('should return 1 for identical vectors', () => {
      const vec = [1, 2, 3, 4, 5];
      expect(cosineSimilarity(vec, vec)).toBeCloseTo(1);
    });

    test('should return 0 for orthogonal vectors', () => {
      const a = [1, 0, 0];
      const b = [0, 1, 0];
      expect(cosineSimilarity(a, b)).toBeCloseTo(0);
    });

    test('should return -1 for opposite vectors', () => {
      const a = [1, 1, 1];
      const b = [-1, -1, -1];
      expect(cosineSimilarity(a, b)).toBeCloseTo(-1);
    });

    test('should handle zero vectors', () => {
      const zero = [0, 0, 0];
      const vec = [1, 2, 3];
      expect(cosineSimilarity(zero, vec)).toBe(0);
    });

    test('should return 0 for different length vectors', () => {
      const a = [1, 2];
      const b = [1, 2, 3];
      expect(cosineSimilarity(a, b)).toBe(0);
    });
  });

  describe('chunk operations', () => {
    const testChunk: TextChunk = {
      id: 'test-hash-0-0',
      bookHash: 'test-hash',
      sectionIndex: 0,
      chapterTitle: 'Test Chapter',
      pageNumber: 1,
      text: 'This is test content for the chunk.',
      embedding: [0.1, 0.2, 0.3, 0.4, 0.5],
    };

    test('should create valid chunk structure', () => {
      expect(testChunk.id).toBe('test-hash-0-0');
      expect(testChunk.bookHash).toBe('test-hash');
      expect(testChunk.embedding).toHaveLength(5);
    });

    test('should handle chunk without embedding', () => {
      const chunkNoEmbed: TextChunk = {
        id: 'test-hash-0-1',
        bookHash: 'test-hash',
        sectionIndex: 0,
        chapterTitle: 'Test Chapter',
        pageNumber: 1,
        text: 'Chunk without embedding.',
      };
      expect(chunkNoEmbed.embedding).toBeUndefined();
    });
  });

  describe('clearBookConversations and clearBook', () => {
    beforeEach(async () => {
      mockIDB.reset();
      await aiStore.recoverFromError();
    });

    test('clearBookConversations deletes all conversations and messages for target book and preserves others', async () => {
      await aiStore.saveConversation({
        id: 'conv-a1',
        bookHash: 'book-a',
        title: 'A Chat 1',
        createdAt: 100,
        updatedAt: 200,
      });
      await aiStore.saveConversation({
        id: 'conv-a2',
        bookHash: 'book-a',
        title: 'A Chat 2',
        createdAt: 150,
        updatedAt: 250,
      });
      await aiStore.saveConversation({
        id: 'conv-b1',
        bookHash: 'book-b',
        title: 'B Chat 1',
        createdAt: 300,
        updatedAt: 400,
      });

      await aiStore.saveMessage({
        id: 'msg-a1-1',
        conversationId: 'conv-a1',
        role: 'user',
        content: 'Hello A1',
        createdAt: 101,
      });
      await aiStore.saveMessage({
        id: 'msg-a2-1',
        conversationId: 'conv-a2',
        role: 'assistant',
        content: 'Reply A2',
        createdAt: 151,
      });
      await aiStore.saveMessage({
        id: 'msg-b1-1',
        conversationId: 'conv-b1',
        role: 'user',
        content: 'Hello B1',
        createdAt: 301,
      });

      // Warm conversationCache for both books
      expect(await aiStore.getConversations('book-a')).toHaveLength(2);
      expect(await aiStore.getConversations('book-b')).toHaveLength(1);

      await aiStore.clearBookConversations('book-a');

      // Cache must be invalidated and IndexedDB rows removed for book-a
      expect(await aiStore.getConversations('book-a')).toEqual([]);
      expect(await aiStore.getMessages('conv-a1')).toEqual([]);
      expect(await aiStore.getMessages('conv-a2')).toEqual([]);

      // book-b conversations and messages must remain intact
      const bConvs = await aiStore.getConversations('book-b');
      expect(bConvs).toHaveLength(1);
      expect(bConvs[0]!.id).toBe('conv-b1');
      const bMsgs = await aiStore.getMessages('conv-b1');
      expect(bMsgs).toHaveLength(1);
      expect(bMsgs[0]!.id).toBe('msg-b1-1');
    });

    test('clearBook clears index data but leaves conversations intact', async () => {
      await aiStore.saveMeta({
        bookHash: 'book-a',
        bookTitle: 'Book A',
        authorName: 'Author A',
        totalSections: 1,
        totalChunks: 1,
        embeddingModel: 'test',
        lastUpdated: 100,
      });
      await aiStore.saveChunks([
        {
          id: 'chunk-a1',
          bookHash: 'book-a',
          sectionIndex: 0,
          chapterTitle: 'Ch 1',
          pageNumber: 1,
          text: 'hello world',
        },
      ]);
      await aiStore.saveConversation({
        id: 'conv-a1',
        bookHash: 'book-a',
        title: 'A Chat 1',
        createdAt: 100,
        updatedAt: 200,
      });
      await aiStore.saveMessage({
        id: 'msg-a1-1',
        conversationId: 'conv-a1',
        role: 'user',
        content: 'Keep me',
        createdAt: 101,
      });

      await aiStore.clearBook('book-a');

      expect(await aiStore.getMeta('book-a')).toBeNull();
      expect(await aiStore.getChunks('book-a')).toEqual([]);
      expect(await aiStore.getConversations('book-a')).toHaveLength(1);
      expect(await aiStore.getMessages('conv-a1')).toHaveLength(1);
    });

    test('clearBookConversations rejects and preserves cache when transaction aborts without onerror', async () => {
      await aiStore.saveConversation({
        id: 'conv-a1',
        bookHash: 'book-a',
        title: 'A Chat 1',
        createdAt: 100,
        updatedAt: 200,
      });

      // Warm conversationCache
      expect(await aiStore.getConversations('book-a')).toHaveLength(1);

      // Abort without tx.error (fallback Error('Transaction aborted'))
      mockIDB.abortNextTransaction(null);
      await expect(aiStore.clearBookConversations('book-a')).rejects.toThrow('Transaction aborted');

      // Cache must NOT have been invalidated on abort
      const cached = await aiStore.getConversations('book-a');
      expect(cached).toHaveLength(1);
      expect(cached[0]!.id).toBe('conv-a1');

      // Abort with explicit tx.error
      mockIDB.abortNextTransaction(new Error('QuotaExceededError'));
      await expect(aiStore.clearBookConversations('book-a')).rejects.toThrow('QuotaExceededError');
    });
  });

  describe('backup archive', () => {
    beforeEach(async () => {
      mockIDB.reset();
      await aiStore.recoverFromError();
    });

    const digest: DigestRecord = {
      kind: 'chapter',
      id: 'book-a:chapter:0',
      bookHash: 'book-a',
      sectionIndex: 0,
      chapterTitle: 'One',
      contentHash: 'hash-0',
      status: 'complete',
      summary: 'The bridge falls.',
      characters: [],
      events: [],
      foreshadowing: { planted: [], paid: [] },
      quotes: [],
      model: 'digest-model',
      createdAt: 1,
      updatedAt: 2,
    };
    const conversation: AIConversation = {
      id: 'conv-a',
      bookHash: 'book-a',
      title: 'Chat',
      createdAt: 1,
      updatedAt: 2,
    };
    const message: AIMessage = {
      id: 'msg-a',
      conversationId: 'conv-a',
      role: 'user',
      content: 'What happened?',
      createdAt: 1,
    };

    test('exports every stored record and writes it back', async () => {
      await aiStore.saveDigest(digest);
      await aiStore.saveConversation(conversation);
      await aiStore.saveMessage(message);

      const archive = await aiStore.exportAll();

      expect(archive.digests).toEqual([digest]);
      expect(archive.conversations).toEqual([conversation]);
      expect(archive.messages).toEqual([message]);
      expect(archive.reports).toEqual([]);

      await aiStore.clearBookConversations('book-a');
      expect(await aiStore.getConversations('book-a')).toHaveLength(0);

      await aiStore.importAll(archive);

      expect(await aiStore.getConversations('book-a')).toHaveLength(1);
      expect(await aiStore.getMessages('conv-a')).toHaveLength(1);
      expect(await aiStore.getDigests('book-a')).toEqual([digest]);
    });

    test('restoring the same archive twice keeps one copy', async () => {
      await aiStore.saveDigest(digest);
      await aiStore.saveConversation(conversation);
      await aiStore.saveMessage(message);
      const archive = await aiStore.exportAll();

      await aiStore.importAll(archive);
      await aiStore.importAll(archive);

      expect(await aiStore.getConversations('book-a')).toHaveLength(1);
      expect(await aiStore.getDigests('book-a')).toHaveLength(1);
    });
  });

  describe('deletions', () => {
    beforeEach(async () => {
      mockIDB.reset();
      await aiStore.recoverFromError();
    });

    const conversation: AIConversation = {
      id: 'conv-a',
      bookHash: 'book-a',
      title: 'Chat',
      createdAt: 1,
      updatedAt: 2,
    };
    const message: AIMessage = {
      id: 'msg-a',
      conversationId: 'conv-a',
      role: 'user',
      content: 'What happened?',
      createdAt: 1,
    };
    const digest: DigestRecord = {
      kind: 'chapter',
      id: 'book-a:chapter:0',
      bookHash: 'book-a',
      sectionIndex: 0,
      chapterTitle: 'One',
      contentHash: 'hash-0',
      status: 'complete',
      summary: 'The bridge falls.',
      characters: [],
      events: [],
      foreshadowing: { planted: [], paid: [] },
      quotes: [],
      model: 'digest-model',
      createdAt: 1,
      updatedAt: 2,
    };

    test('keeps a deleted chat as a tombstone for the book, messages and all', async () => {
      await aiStore.saveConversation(conversation);
      await aiStore.saveMessage(message);

      await aiStore.deleteConversation(conversation.id);

      expect(await aiStore.getMessages(conversation.id)).toHaveLength(0);
      const tombstones = await aiStore.getTombstones('book-a');
      expect(tombstones.map((tombstone) => tombstone.id)).toEqual([conversation.id]);
      expect(tombstones[0]!.bookHash).toBe('book-a');
      expect(tombstones[0]!.deletedAt).toBeGreaterThan(0);
    });

    test('keeps a deleted digest as a tombstone of its book', async () => {
      await aiStore.saveDigest(digest);

      await aiStore.deleteDigest(digest.id);

      expect(await aiStore.getDigests('book-a')).toHaveLength(0);
      expect((await aiStore.getTombstones('book-a')).map((tombstone) => tombstone.id)).toEqual([
        digest.id,
      ]);
    });

    test('records no tombstone for a record that was not stored', async () => {
      await aiStore.deleteConversation('conv-missing');

      expect(await aiStore.getTombstones('book-a')).toEqual([]);
    });

    test('keeps a deletion from another device at the time it happened', async () => {
      await aiStore.saveTombstone({ id: 'conv-x', bookHash: 'book-a', deletedAt: 42 });

      expect(await aiStore.getTombstones('book-a')).toEqual([
        { id: 'conv-x', bookHash: 'book-a', deletedAt: 42 },
      ]);
    });
  });
});

describe('AI Store openDB version fallback', () => {
  test('opens at the existing version when the database is newer', async () => {
    vi.resetModules();
    mockIDB.reset();
    mockIDB.open.mockClear();
    mockIDB.failNextVersionedOpen();

    const { aiStore: freshStore } = await import('@/services/ai/storage/aiStore');
    await freshStore.saveMeta({
      bookHash: 'book-1',
      bookTitle: 'Book',
      authorName: 'Author',
      totalSections: 1,
      totalChunks: 0,
      embeddingModel: 'test',
      lastUpdated: 0,
    });

    expect(mockIDB.open).toHaveBeenCalledTimes(2);
    expect(mockIDB.open.mock.calls[0]?.[1]).toBe(6);
    expect(mockIDB.open.mock.calls[1]?.[1]).toBeUndefined();
  });
});

describe('AI Store schema upgrades', () => {
  // The digests store was added under v5 after some databases had already been
  // created at v5 without it. Opening at the same version never runs
  // onupgradeneeded, so only a version bump creates the missing store.
  test('creates the digests store on an existing database that lacks it', async () => {
    mockIDB.reset();
    mockIDB.seed(
      ['chunks', 'bookMeta', 'bm25Indices', 'conversations', 'messages', 'analysisReports'],
      5,
    );

    await aiStore.recoverFromError();

    await expect(aiStore.getDigests('missing-book')).resolves.toEqual([]);
    expect(mockIDB.hasStore('digests')).toBe(true);
  });
});
