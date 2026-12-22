// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BlobReader, Uint8ArrayWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';

import {
  AI_DATA_BACKUP_FILENAME,
  createBackupZip,
  restoreFromBackupZip,
} from '@/services/backupService';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import type { AppService } from '@/types/system';

const h = vi.hoisted(() => ({
  exportAll: vi.fn(),
  importAll: vi.fn(),
}));

vi.mock('@/services/ai/storage/aiStore', () => ({
  aiStore: { exportAll: h.exportAll, importAll: h.importAll },
}));

vi.mock('@/utils/zip', async () => {
  const { configure } = await import('@zip.js/zip.js');
  return {
    configureZip: async () => configure({ useWebWorkers: false, useCompressionStream: false }),
  };
});

const archive = {
  version: 1,
  digests: [
    {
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
    },
  ],
  reports: [],
  conversations: [{ id: 'conv-a', bookHash: 'book-a', title: 'Chat', createdAt: 1, updatedAt: 2 }],
  messages: [],
};

const emptyArchive = { version: 1, digests: [], reports: [], conversations: [], messages: [] };

const makeAppService = () =>
  ({
    loadLibraryBooks: async () => [],
    saveLibraryBooks: async () => {},
    loadSettings: async () => ({}),
    saveSettings: async () => {},
    resolveFilePath: async () => '/data/Books',
    readDirectory: async () => [],
    exists: async () => false,
    readFile: async () => '',
    writeFile: async () => {},
  }) as unknown as AppService;

async function entryFrom(zip: ArrayBuffer, name: string) {
  const reader = new ZipReader(new BlobReader(new Blob([zip])));
  const entries = await reader.getEntries();
  const entry = entries.find((e) => !e.directory && e.filename === name) as FileEntry | undefined;
  if (!entry) {
    await reader.close();
    return null;
  }
  const data = await entry.getData!(new Uint8ArrayWriter());
  await reader.close();
  return new TextDecoder().decode(data);
}

beforeEach(() => {
  vi.spyOn(StatisticsDb, 'open').mockRejectedValue(new Error('no stats'));
  h.exportAll.mockReset();
  h.importAll.mockReset();
  h.exportAll.mockResolvedValue(archive);
});

describe('AI data in a backup', () => {
  it('writes the digests, reports and chat history into the zip', async () => {
    const zip = await createBackupZip(makeAppService());

    const content = await entryFrom(zip, AI_DATA_BACKUP_FILENAME);

    expect(content).not.toBeNull();
    expect(JSON.parse(content!)).toEqual(archive);
  });

  it('leaves the entry out when there is nothing to save', async () => {
    h.exportAll.mockResolvedValue(emptyArchive);

    const zip = await createBackupZip(makeAppService());

    expect(await entryFrom(zip, AI_DATA_BACKUP_FILENAME)).toBeNull();
  });

  it('puts the AI data back when restoring', async () => {
    const zip = await createBackupZip(makeAppService());

    await restoreFromBackupZip(makeAppService(), new Blob([zip]));

    expect(h.importAll).toHaveBeenCalledWith(archive);
  });

  it('restores a backup that carries no AI data', async () => {
    h.exportAll.mockResolvedValue(emptyArchive);
    const zip = await createBackupZip(makeAppService());

    await restoreFromBackupZip(makeAppService(), new Blob([zip]));

    expect(h.importAll).not.toHaveBeenCalled();
  });
});
