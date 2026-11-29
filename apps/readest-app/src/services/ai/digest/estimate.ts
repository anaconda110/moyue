import type { BookDoc } from '@/libs/document';

/** Chapters merged into one volume unless the caller overrides it. */
export const DEFAULT_CHAPTERS_PER_VOLUME = 10;

export interface DigestEstimate {
  chapters: number;
  volumeCalls: number;
  /** Chapter + volume + book calls; long chapters add repair/partial calls. */
  totalCalls: number;
  /** Rough token estimate from the section byte sizes. */
  approxTokens: number;
}

/**
 * Whether a spine item takes part in a digest: linear, non-empty, and within
 * the reader's position when a read-so-far bound is set.
 */
export function countsForDigest(
  item: { linear: string; size: number },
  index: number,
  upToSection?: number,
): boolean {
  if (item.linear === 'no' || item.size <= 0) return false;
  return upToSection === undefined || index <= upToSection;
}

/**
 * What a digest run will cost before it starts. Used by the UI to warn about
 * long books, so it must stay cheap: it reads section metadata, not text.
 * Kept apart from `pipeline.ts` so the notebook UI does not pull the storage
 * and provider modules in just to show an estimate.
 */
export function estimateDigestRun(
  bookDoc: BookDoc,
  upToSection?: number,
  chaptersPerVolume: number = DEFAULT_CHAPTERS_PER_VOLUME,
): DigestEstimate {
  const sections = (bookDoc.sections ?? []).filter((item, index) =>
    countsForDigest(item, index, upToSection),
  );
  const volumeCalls =
    sections.length === 0 ? 0 : Math.ceil(sections.length / Math.max(1, chaptersPerVolume));
  const bytes = sections.reduce(
    (sum, item) => sum + (Number.isFinite(item.size) ? item.size : 0),
    0,
  );
  return {
    chapters: sections.length,
    volumeCalls,
    totalCalls: sections.length + volumeCalls + (sections.length > 0 ? 1 : 0),
    approxTokens: Math.ceil(bytes / 4),
  };
}
