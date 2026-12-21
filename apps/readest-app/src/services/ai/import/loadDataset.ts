import environmentConfig from '@/services/environment';
import type { AiNovelReaderV2Dataset } from './aiNovelReaderV2';

/** Where a user drops a historical ai-novel-reader-v2 export, under Data/. */
export const DATASET_DIR = 'ai-novel-reader-v2';

/**
 * The historical ai-novel-reader-v2 export for a book, if one was put in the
 * data directory as `ai-novel-reader-v2/<bookHash>.json`.
 *
 * A missing or malformed file is not an error: the importer then simply has
 * nothing to import, and the book's own reports stay as they are.
 */
export async function loadAiNovelReaderV2Dataset(
  bookHash: string,
): Promise<AiNovelReaderV2Dataset | null> {
  if (!bookHash) return null;

  try {
    const appService = await environmentConfig.getAppService();
    const raw = await appService.readFile(`${DATASET_DIR}/${bookHash}.json`, 'Data', 'text');
    if (typeof raw !== 'string') return null;

    const parsed = JSON.parse(raw) as Partial<AiNovelReaderV2Dataset>;
    if (parsed?.source !== 'ai-novel-reader-v2' || !Array.isArray(parsed.reports)) return null;
    return parsed as AiNovelReaderV2Dataset;
  } catch {
    return null;
  }
}
