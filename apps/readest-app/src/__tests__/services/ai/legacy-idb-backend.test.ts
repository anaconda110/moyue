import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LegacyIdbBackend } from '@/services/ai/adapters/LegacyIdbBackend';
import type { AISettings } from '@/services/ai/types';

const ragMock = vi.hoisted(() => ({
  hybridSearch: vi.fn(),
  indexBook: vi.fn(),
  isBookIndexed: vi.fn(),
  isIndexStale: vi.fn(),
  getConfiguredEmbeddingModelId: vi.fn(() => 'current-model'),
}));
const aiStoreMock = vi.hoisted(() => ({
  getMeta: vi.fn(),
  clearBook: vi.fn(),
}));

vi.mock('@/services/ai/ragService', () => ragMock);
vi.mock('@/services/ai/storage/aiStore', () => ({ aiStore: aiStoreMock }));

const settings = { enabled: true, ragEngine: 'current-model' } as AISettings;

function meta(embeddingModel: string) {
  return {
    bookHash: 'book-hash',
    bookTitle: 'Test Book',
    authorName: 'Test Author',
    totalSections: 1,
    totalChunks: 5,
    embeddingModel,
    lastUpdated: 1,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  ragMock.isIndexStale.mockReturnValue(false);
  ragMock.hybridSearch.mockResolvedValue([]);
  aiStoreMock.getMeta.mockResolvedValue(meta('current-model'));
});

describe('LegacyIdbBackend staleness', () => {
  it('reports a stale index instead of searching it', async () => {
    ragMock.isIndexStale.mockReturnValue(true);
    aiStoreMock.getMeta.mockResolvedValue(meta('previous-model'));

    const backend = new LegacyIdbBackend(settings);
    const response = await backend.searchBook('the gate', 'book-hash', { topK: 5 });

    expect(response.status).toBe('stale_index');
    expect(response.results).toEqual([]);
    expect(response.reason).toContain('previous-model');
    expect(response.reason).toContain('current-model');
    expect(ragMock.hybridSearch).not.toHaveBeenCalled();
  });

  it('searches normally when the index model matches', async () => {
    ragMock.hybridSearch.mockResolvedValue([
      {
        id: 'chunk-1',
        bookHash: 'book-hash',
        sectionIndex: 1,
        chapterTitle: 'The Gate',
        text: 'The gate fell at dusk.',
        pageNumber: 4,
        score: 0.8,
        searchMethod: 'hybrid',
      },
    ]);

    const backend = new LegacyIdbBackend(settings);
    const response = await backend.searchBook('the gate', 'book-hash', { topK: 5 });

    expect(response.status).toBe('ok');
    expect(response.results).toEqual([
      {
        id: 'chunk-1',
        text: 'The gate fell at dusk.',
        chapterTitle: 'The Gate',
        sectionIndex: 1,
        pageNumber: 4,
        score: 0.8,
      },
    ]);
  });

  it('marks a stale index as unusable in its stats', async () => {
    ragMock.isIndexStale.mockReturnValue(true);
    aiStoreMock.getMeta.mockResolvedValue(meta('previous-model'));

    const backend = new LegacyIdbBackend(settings);
    const stats = await backend.getIndexStats('book-hash');

    expect(stats).toMatchObject({
      indexed: false,
      stale: true,
      chunkCount: 5,
      embeddingModel: 'previous-model',
    });
  });

  it('reports a matching index as usable in its stats', async () => {
    const backend = new LegacyIdbBackend(settings);
    const stats = await backend.getIndexStats('book-hash');

    expect(stats).toMatchObject({ indexed: true, stale: false });
  });
});
