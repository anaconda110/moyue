import { beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  readFile: vi.fn(async (_path: string, _base: string, _mode: string) => ''),
}));

vi.mock('@/services/environment', () => ({
  default: { getAppService: vi.fn(async () => ({ readFile: h.readFile })) },
}));

import { loadAiNovelReaderV2Dataset } from '@/services/ai/import/loadDataset';

const dataset = {
  version: 1,
  source: 'ai-novel-reader-v2',
  bookHash: 'bookhash',
  bookTitle: 'Test Book',
  authorName: 'Someone',
  sectionCount: 3,
  tocSignature: {},
  reports: [
    {
      sectionIndex: 0,
      chapterTitle: 'One',
      content: 'Summary.',
      createdAt: 1,
      updatedAt: 2,
      sourceChapterIds: [],
      sourceSummaryIds: [],
    },
  ],
};

beforeEach(() => {
  h.readFile.mockReset();
  h.readFile.mockResolvedValue(JSON.stringify(dataset));
});

describe('loadAiNovelReaderV2Dataset', () => {
  test('reads the export from the data directory', async () => {
    const loaded = await loadAiNovelReaderV2Dataset('bookhash');

    expect(loaded).toEqual(dataset);
    expect(h.readFile).toHaveBeenCalledWith('ai-novel-reader-v2/bookhash.json', 'Data', 'text');
  });

  test('is null when the file is not there', async () => {
    h.readFile.mockRejectedValue(new Error('ENOENT'));

    expect(await loadAiNovelReaderV2Dataset('bookhash')).toBeNull();
  });

  test('is null when the file is not JSON', async () => {
    h.readFile.mockResolvedValue('not json');

    expect(await loadAiNovelReaderV2Dataset('bookhash')).toBeNull();
  });

  test('is null for a JSON file that is not this export', async () => {
    h.readFile.mockResolvedValue(JSON.stringify({ source: 'something-else', reports: [] }));

    expect(await loadAiNovelReaderV2Dataset('bookhash')).toBeNull();
  });

  test('is null without a book hash and does not touch the disk', async () => {
    expect(await loadAiNovelReaderV2Dataset('')).toBeNull();
    expect(h.readFile).not.toHaveBeenCalled();
  });
});
