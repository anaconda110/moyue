import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { hybridSearch, indexBook, isBookIndexed } from '@/services/ai/ragService';
import type { AISettings, BookIndexMeta } from '@/services/ai/types';

const aiStoreMock = vi.hoisted(() => ({
  getMeta: vi.fn(),
  hybridSearch: vi.fn(),
  clearBook: vi.fn(),
  saveChunks: vi.fn(),
  saveBM25Index: vi.fn(),
  saveMeta: vi.fn(),
}));
const embeddingModelMock = vi.hoisted(() => ({
  prepare: vi.fn(),
  embed: vi.fn(),
}));
const createLocalEmbeddingModelMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/ai/storage/aiStore', () => ({ aiStore: aiStoreMock }));
vi.mock('@/services/ai/rag/LocalEmbeddingModel', () => ({
  createLocalEmbeddingModel: createLocalEmbeddingModelMock,
}));

const CURRENT_MODEL = 'Xenova/gte-small';
const PREVIOUS_MODEL = 'Xenova/bge-small-zh-v1.5';

const settings: AISettings = {
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  ragEngine: CURRENT_MODEL,
};

function meta(overrides: Partial<BookIndexMeta> = {}): BookIndexMeta {
  return {
    bookHash: 'book-hash',
    bookTitle: 'Test Book',
    authorName: 'Test Author',
    totalSections: 1,
    totalChunks: 5,
    embeddingModel: CURRENT_MODEL,
    lastUpdated: 1,
    ...overrides,
  };
}

function makeBook() {
  const text = 'A'.repeat(1200);
  return {
    metadata: { title: 'Test Book', author: 'Test Author' },
    sections: [
      {
        id: 'section-0',
        size: text.length,
        linear: 'yes',
        async createDocument() {
          return new DOMParser().parseFromString(
            `<!DOCTYPE html><html><body><p>${text}</p></body></html>`,
            'text/html',
          );
        },
      },
    ],
    toc: [{ id: 0, label: 'Chapter 1' }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  aiStoreMock.getMeta.mockResolvedValue(null);
  aiStoreMock.hybridSearch.mockResolvedValue([]);
  aiStoreMock.clearBook.mockResolvedValue(undefined);
  aiStoreMock.saveChunks.mockResolvedValue(undefined);
  aiStoreMock.saveBM25Index.mockResolvedValue(undefined);
  aiStoreMock.saveMeta.mockResolvedValue(undefined);
  embeddingModelMock.prepare.mockResolvedValue(undefined);
  embeddingModelMock.embed.mockImplementation(async (texts: string[]) =>
    texts.map(() => [1, 0, 0]),
  );
  createLocalEmbeddingModelMock.mockImplementation((engineId: string) => ({
    id: engineId,
    dim: 3,
    batchSize: 4,
    prepare: embeddingModelMock.prepare,
    embed: embeddingModelMock.embed,
  }));
});

describe('legacy index staleness', () => {
  it('treats an index built with the selected model as usable', async () => {
    aiStoreMock.getMeta.mockResolvedValue(meta());

    await expect(isBookIndexed('book-hash', settings)).resolves.toBe(true);
  });

  it('treats an index built with another model as not usable', async () => {
    aiStoreMock.getMeta.mockResolvedValue(meta({ embeddingModel: PREVIOUS_MODEL }));

    await expect(isBookIndexed('book-hash', settings)).resolves.toBe(false);
  });

  it('keeps the model check off when no settings are given', async () => {
    aiStoreMock.getMeta.mockResolvedValue(meta({ embeddingModel: PREVIOUS_MODEL }));

    await expect(isBookIndexed('book-hash')).resolves.toBe(true);
  });

  it('searches text only when the stored vectors came from another model', async () => {
    aiStoreMock.getMeta.mockResolvedValue(meta({ embeddingModel: PREVIOUS_MODEL }));

    await hybridSearch('book-hash', 'the gate', settings);

    expect(embeddingModelMock.embed).not.toHaveBeenCalled();
    expect(aiStoreMock.hybridSearch).toHaveBeenCalledWith(
      'book-hash',
      null,
      'the gate',
      10,
      undefined,
      undefined,
    );
  });

  it('embeds the query when the index model matches', async () => {
    aiStoreMock.getMeta.mockResolvedValue(meta());

    await hybridSearch('book-hash', 'the gate', settings);

    expect(embeddingModelMock.embed).toHaveBeenCalledWith(['the gate']);
    expect(aiStoreMock.hybridSearch).toHaveBeenCalledWith(
      'book-hash',
      [1, 0, 0],
      'the gate',
      10,
      undefined,
      undefined,
    );
  });

  it('drops a stale index before rebuilding it', async () => {
    aiStoreMock.getMeta.mockResolvedValue(meta({ embeddingModel: PREVIOUS_MODEL }));

    await indexBook(makeBook(), 'book-hash', settings);

    expect(aiStoreMock.clearBook).toHaveBeenCalledWith('book-hash');
    expect(aiStoreMock.saveChunks).toHaveBeenCalled();
    expect(aiStoreMock.saveMeta.mock.calls[0]![0]).toMatchObject({
      embeddingModel: CURRENT_MODEL,
    });
  });

  it('does not rebuild an index that already matches the selected model', async () => {
    aiStoreMock.getMeta.mockResolvedValue(meta());

    await indexBook(makeBook(), 'book-hash', settings);

    expect(aiStoreMock.clearBook).not.toHaveBeenCalled();
    expect(aiStoreMock.saveChunks).not.toHaveBeenCalled();
    expect(embeddingModelMock.embed).not.toHaveBeenCalled();
  });
});
