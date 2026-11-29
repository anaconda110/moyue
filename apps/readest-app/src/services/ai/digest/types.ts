/**
 * Layered book digests: chapter → volume → whole book.
 *
 * Every digest is a plain JSON record so it can be persisted, diffed and
 * re-merged without the model in the loop. The `parse*Payload` functions below are
 * the only place that trusts model output, so they coerce aggressively and
 * throw {@link DigestParseError} when a required field is missing.
 */

export type DigestKind = 'chapter' | 'volume' | 'book';

/** How much detail and what shape the digest aims for. */
export type DigestStyle = 'standard' | 'brief' | 'study';

export const DEFAULT_DIGEST_STYLE: DigestStyle = 'standard';

/** Why one section produced no digest. Persisted so the UI can explain gaps. */
export type DigestFailureReason = 'content-policy' | 'empty-response' | 'parse-error' | 'transport';

export interface DigestCharacter {
  name: string;
  change: string;
}

export interface DigestEvent {
  text: string;
  importance: 1 | 2 | 3;
}

export interface DigestForeshadowing {
  planted: string[];
  paid: string[];
}

/**
 * Bump when a digest prompt or schema changes in a way that makes older
 * results stale. Records without a version are treated as version 1, so
 * introducing the field did not invalidate existing digests; bumping it does.
 */
export const DIGEST_PROMPT_VERSION = 1;

interface DigestBase {
  bookHash: string;
  model: string;
  /** Prompt/schema version that produced this record. */
  promptVersion?: number;
  /** Style used to produce this record; absent means standard. */
  style?: DigestStyle;
  createdAt: number;
  updatedAt: number;
}

/** One chapter's structured summary. */
export interface ChapterDigest extends DigestBase {
  kind: 'chapter';
  id: string;
  sectionIndex: number;
  chapterTitle: string;
  /** Fingerprint of the chapter text; a changed hash invalidates the digest. */
  contentHash: string;
  status: 'complete' | 'failed';
  error?: string;
  /** Set when `status` is `failed`, so the UI can group the gaps. */
  failureReason?: DigestFailureReason;
  summary: string;
  characters: DigestCharacter[];
  events: DigestEvent[];
  foreshadowing: DigestForeshadowing;
  quotes: string[];
}

/** A run of consecutive chapters merged into one summary. */
export interface VolumeDigest extends DigestBase {
  kind: 'volume';
  id: string;
  from: number;
  to: number;
  summary: string;
  arcs: string[];
  characters: DigestCharacter[];
  threads: string[];
  /** Chapter digest ids this volume was built from. */
  chapterIds: string[];
  /**
   * Fingerprint of the model and chapter digests this was built from.
   * Absent on records written before incremental reuse existed; those are
   * regenerated once and then carry the hash.
   */
  inputHash?: string;
}

/** The whole book, built from the volume digests. */
export interface BookDigest extends DigestBase {
  kind: 'book';
  id: string;
  bookTitle: string;
  logline: string;
  themes: string[];
  characterArcs: DigestCharacter[];
  structure: { part: string; summary: string }[];
  threads: string[];
  /** Volume digest ids this book digest was built from. */
  volumeIds: string[];
  /** Filled in by the pipeline; absent on digests stored before coverage existed. */
  coverage?: DigestCoverage;
  /** Fingerprint of the model and volume digests this was built from. */
  inputHash?: string;
  /**
   * Last section included when this is a read-so-far digest. Absent on a
   * whole-book digest (and on records written before read-so-far existed).
   */
  sectionLimit?: number;
}

export type DigestRecord = ChapterDigest | VolumeDigest | BookDigest;

export type DigestPhase = 'chapter' | 'volume' | 'book';

/** Progress for a digest run; `done`/`total` are in the phase's own units. */
export interface DigestProgress {
  phase: DigestPhase;
  done: number;
  total: number;
  /** What is being worked on right now: the chapter or volume label. */
  detail?: string;
}

/** One section that produced no digest, with the reason it was dropped. */
export interface DigestCoverageFailure {
  sectionIndex: number;
  reason: DigestFailureReason;
}

/**
 * How much of the book the digest actually covers. `completed + skipped +
 * failed.length` equals `total`.
 */
export interface DigestCoverage {
  total: number;
  completed: number;
  /** Sections with no extractable text; not failures, just nothing to read. */
  skipped: number;
  failed: DigestCoverageFailure[];
}

export interface ChapterDigestPayload {
  summary: string;
  characters: DigestCharacter[];
  events: DigestEvent[];
  foreshadowing: DigestForeshadowing;
  quotes: string[];
}

export interface VolumeDigestPayload {
  summary: string;
  arcs: string[];
  characters: DigestCharacter[];
  threads: string[];
}

export interface BookDigestPayload {
  logline: string;
  themes: string[];
  characterArcs: DigestCharacter[];
  structure: { part: string; summary: string }[];
  threads: string[];
}

/** The model returned something we could not turn into a usable digest. */
export class DigestParseError extends Error {
  readonly raw: string;
  readonly reason: DigestFailureReason = 'parse-error';

  constructor(message: string, raw = '') {
    super(message);
    this.name = 'DigestParseError';
    this.raw = raw;
  }
}

/** The provider answered successfully but with no text (common on safety filters). */
export class DigestEmptyResponseError extends Error {
  readonly reason: DigestFailureReason = 'empty-response';

  constructor(message = 'The AI provider returned an empty digest response.') {
    super(message);
    this.name = 'DigestEmptyResponseError';
  }
}

/** The gateway refused the passage on content-policy grounds; retrying cannot help. */
export class DigestContentPolicyError extends Error {
  readonly reason: DigestFailureReason = 'content-policy';

  constructor(message: string) {
    super(message);
    this.name = 'DigestContentPolicyError';
  }
}

export function chapterDigestId(bookHash: string, sectionIndex: number): string {
  return `${bookHash}:chapter:${sectionIndex}`;
}

export function volumeDigestId(bookHash: string, from: number, to: number): string {
  return `${bookHash}:volume:${from}-${to}`;
}

/**
 * A whole-book digest and a read-so-far digest live side by side: the former
 * is `${bookHash}:book`, the latter names the last section it covers.
 */
export function bookDigestId(bookHash: string, upToSection?: number): string {
  return upToSection === undefined ? `${bookHash}:book` : `${bookHash}:book:upto:${upToSection}`;
}

/**
 * Order-insensitive-enough fingerprint used to skip unchanged chapters.
 * FNV-1a over whitespace-normalized text plus its length; no crypto
 * dependency so it runs identically in the browser and in tests.
 */
export function hashContent(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  let hash = 0x811c9dc5;
  for (let index = 0; index < normalized.length; index++) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `v1-${(hash >>> 0).toString(16)}-${normalized.length}`;
}

export function isChapterDigestDone(
  digest: ChapterDigest | undefined,
  contentHash: string,
  model?: string,
  promptVersion: number = DIGEST_PROMPT_VERSION,
  style: DigestStyle = DEFAULT_DIGEST_STYLE,
): boolean {
  if (digest?.status !== 'complete' || digest.contentHash !== contentHash) return false;
  // A digest written by another model is stale: switching models in settings
  // must regenerate chapters, not silently keep the old model's summaries.
  if (model !== undefined && digest.model !== model) return false;
  if ((digest.promptVersion ?? 1) !== promptVersion) return false;
  return (digest.style ?? DEFAULT_DIGEST_STYLE) === style;
}

/**
 * Fingerprint of everything a volume digest is built from: the model and the
 * ordered chapter digests. A changed chapter, model or grouping produces a
 * different hash, so a stored volume is only reused when its inputs match.
 */
export function volumeInputHash(
  model: string,
  chapters: ChapterDigest[],
  promptVersion: number = DIGEST_PROMPT_VERSION,
  style: DigestStyle = DEFAULT_DIGEST_STYLE,
): string {
  // Version 1 and the standard style keep the pre-existing hash so stored
  // caches stay valid; a bump or another style forces the merge to run again.
  const version = promptVersion > 1 ? [`prompt-v${promptVersion}`] : [];
  const styleToken = style === DEFAULT_DIGEST_STYLE ? [] : [`style-${style}`];
  return hashContent(
    [
      model,
      ...version,
      ...styleToken,
      ...chapters.map((chapter) => `${chapter.id}:${chapter.contentHash}`),
    ].join('\n'),
  );
}

/** Fingerprint of everything the whole-book digest is built from. */
export function bookInputHash(
  model: string,
  bookTitle: string,
  authorName: string | undefined,
  volumes: VolumeDigest[],
  upToSection?: number,
  promptVersion: number = DIGEST_PROMPT_VERSION,
  style: DigestStyle = DEFAULT_DIGEST_STYLE,
): string {
  const inputs = volumes.map((volume) => `${volume.id}:${volume.inputHash ?? volume.updatedAt}`);
  const version = promptVersion > 1 ? [`prompt-v${promptVersion}`] : [];
  const styleToken = style === DEFAULT_DIGEST_STYLE ? [] : [`style-${style}`];
  return hashContent(
    [
      model,
      bookTitle,
      authorName ?? '',
      upToSection === undefined ? 'full' : `upto:${upToSection}`,
      ...version,
      ...styleToken,
      ...inputs,
    ].join('\n'),
  );
}

/** Pull a JSON object out of model output, tolerating Markdown fences and prose. */
export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const candidates: string[] = [];

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]?.trim()) candidates.push(fenced[1].trim());
  candidates.push(trimmed);

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // try the next candidate
    }
  }
  throw new DigestParseError('The model did not return a JSON object.', raw);
}

/**
 * The loose shape a model reply is coerced from. Declared as optional fields
 * rather than an index signature so the normalizers can use dot access.
 */
interface JsonRecord {
  summary?: unknown;
  logline?: unknown;
  characters?: unknown;
  characterArcs?: unknown;
  events?: unknown;
  foreshadowing?: unknown;
  quotes?: unknown;
  arcs?: unknown;
  threads?: unknown;
  themes?: unknown;
  structure?: unknown;
  planted?: unknown;
  paid?: unknown;
  name?: unknown;
  change?: unknown;
  text?: unknown;
  importance?: unknown;
  part?: unknown;
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function asRequiredString(value: unknown, field: string): string {
  const text = asString(value);
  if (!text) throw new DigestParseError(`Digest is missing "${field}".`);
  return text;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asString).filter((item) => item.length > 0);
}

function asCharacters(value: unknown): DigestCharacter[] {
  if (!Array.isArray(value)) return [];
  const characters: DigestCharacter[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const name = item.trim();
      if (name) characters.push({ name, change: '' });
      continue;
    }
    const record = asRecord(item);
    const name = asString(record.name);
    if (!name) continue;
    characters.push({ name, change: asString(record.change) });
  }
  return characters;
}

function asImportance(value: unknown): 1 | 2 | 3 {
  const numeric = typeof value === 'string' ? Number(value) : value;
  if (numeric === 1 || numeric === 3) return numeric;
  return 2;
}

function asEvents(value: unknown): DigestEvent[] {
  if (!Array.isArray(value)) return [];
  const events: DigestEvent[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const text = item.trim();
      if (text) events.push({ text, importance: 2 });
      continue;
    }
    const record = asRecord(item);
    const text = asString(record.text);
    if (!text) continue;
    events.push({ text, importance: asImportance(record.importance) });
  }
  return events;
}

function asForeshadowing(value: unknown): DigestForeshadowing {
  const record = asRecord(value);
  return { planted: asStringArray(record.planted), paid: asStringArray(record.paid) };
}

function asStructure(value: unknown): { part: string; summary: string }[] {
  if (!Array.isArray(value)) return [];
  const parts: { part: string; summary: string }[] = [];
  for (const item of value) {
    const record = asRecord(item);
    const part = asString(record.part);
    const summary = asString(record.summary);
    if (!part && !summary) continue;
    parts.push({ part, summary });
  }
  return parts;
}

export function parseChapterDigestPayload(raw: string): ChapterDigestPayload {
  const record = asRecord(extractJsonObject(raw));
  return {
    summary: asRequiredString(record.summary, 'summary'),
    characters: asCharacters(record.characters),
    events: asEvents(record.events),
    foreshadowing: asForeshadowing(record.foreshadowing),
    quotes: asStringArray(record.quotes),
  };
}

export function parseVolumeDigestPayload(raw: string): VolumeDigestPayload {
  const record = asRecord(extractJsonObject(raw));
  return {
    summary: asRequiredString(record.summary, 'summary'),
    arcs: asStringArray(record.arcs),
    characters: asCharacters(record.characters),
    threads: asStringArray(record.threads),
  };
}

export function parseBookDigestPayload(raw: string): BookDigestPayload {
  const record = asRecord(extractJsonObject(raw));
  return {
    logline: asRequiredString(record.logline, 'logline'),
    themes: asStringArray(record.themes),
    characterArcs: asCharacters(record.characterArcs),
    structure: asStructure(record.structure),
    threads: asStringArray(record.threads),
  };
}
