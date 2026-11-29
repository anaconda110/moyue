import type { AISettings } from '../types';
import { chunkSection, extractTextFromDocument } from '../utils/chunker';
import {
  callDigestModel,
  DIGEST_MAX_OUTPUT_TOKENS,
  DIGEST_PARTIAL_OUTPUT_TOKENS,
  requestDigestJson,
} from './generate';
import {
  chapterDigestId,
  DEFAULT_DIGEST_STYLE,
  DIGEST_PROMPT_VERSION,
  hashContent,
  parseChapterDigestPayload,
  type ChapterDigest,
  type ChapterDigestPayload,
  type DigestStyle,
} from './types';

/** Above this the chapter is summarized in parts and merged, never truncated. */
export const MAX_SINGLE_CALL_CHARS = 24_000;
/** Target size of one partial summary call. */
const PART_CHARS = 9_000;
const PART_OVERLAP = 400;
/** Upper bound on partial calls for a very long chapter. */
const MAX_PARTS = 12;

export interface ChapterDigestRequest {
  bookHash: string;
  sectionIndex: number;
  chapterTitle: string;
  doc: Document;
  settings: AISettings;
  /** Resolved once per run by the pipeline so the whole book uses one model. */
  model: string;
  style?: DigestStyle;
  signal?: AbortSignal;
}

const STYLE_INSTRUCTIONS: Record<DigestStyle, string> = {
  standard: '',
  brief: 'Keep the summary to 80–120 words, list at most three events and at most one quote.',
  study:
    'Write 250–350 words that explain causes, consequences and important terms; list up to five events and up to three quotes.',
};

const SCHEMA = `{
  "summary": "200-300 words covering what happens and why it matters",
  "characters": [{ "name": "name", "change": "what changed for them in this chapter" }],
  "events": [{ "text": "one concrete event", "importance": 1 }],
  "foreshadowing": { "planted": ["thread set up here"], "paid": ["earlier thread resolved here"] },
  "quotes": ["at most three short verbatim lines worth keeping"]
}`;

function buildChapterPrompt(
  chapterTitle: string,
  body: string,
  partial: boolean,
  style: DigestStyle,
): string {
  const styleNote = STYLE_INSTRUCTIONS[style];
  return `Digest the chapter "${chapterTitle}".
${partial ? 'The chapter was too long for one pass, so the notes below are ordered partial summaries of consecutive parts. Merge them; do not treat a part boundary as a scene break.' : 'The chapter text is supplied in full.'}

<CHAPTER>
${body}
</CHAPTER>

Reply with JSON of exactly this shape:
${SCHEMA}

Use importance 1 for background detail, 2 for plot movement, 3 for turning points. Keep every array empty when the chapter has nothing for it.${styleNote ? `\n${styleNote}` : ''}`;
}

function buildPartialPrompt(
  chapterTitle: string,
  part: string,
  index: number,
  total: number,
  style: DigestStyle,
): string {
  const lengthNote =
    style === 'brief'
      ? ' Keep the notes short: five sentences at most.'
      : style === 'study'
        ? ' Explain causes and consequences, not only what happens.'
        : '';
  return `You are compressing part ${index + 1} of ${total} of the chapter "${chapterTitle}" so it can be merged with the other parts later.

<PART>
${part}
</PART>

Write plain prose notes (no JSON, no headings) covering: what happens, who acts and why, what changes, what is set up or paid off, and any line worth quoting. Do not summarize parts you were not given.${lengthNote}`;
}

async function digestLongChapter(
  req: ChapterDigestRequest,
  text: string,
): Promise<ChapterDigestPayload> {
  // Bound the number of calls on pathological chapters by widening each part
  // rather than dropping text.
  const maxChunkSize = Math.max(PART_CHARS, Math.ceil(text.length / MAX_PARTS));
  const parts = chunkSection(req.doc, req.sectionIndex, req.chapterTitle, req.bookHash, 0, {
    maxChunkSize,
    overlapSize: PART_OVERLAP,
    minChunkSize: 200,
  }).map((part) => part.text);

  const style = req.style ?? DEFAULT_DIGEST_STYLE;
  const notes: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    req.signal?.throwIfAborted();
    const note = await callDigestModel({
      settings: req.settings,
      prompt: buildPartialPrompt(req.chapterTitle, parts[index]!, index, parts.length, style),
      signal: req.signal,
      maxOutputTokens: DIGEST_PARTIAL_OUTPUT_TOKENS,
    });
    notes.push(`Part ${index + 1}/${parts.length}:\n${note}`);
  }

  req.signal?.throwIfAborted();
  return requestDigestJson({
    settings: req.settings,
    prompt: buildChapterPrompt(req.chapterTitle, notes.join('\n\n'), true, style),
    signal: req.signal,
    maxOutputTokens: DIGEST_MAX_OUTPUT_TOKENS,
    parse: parseChapterDigestPayload,
  });
}

/** Whitespace- and punctuation-insensitive form used to check a quote. */
function normalizeQuote(text: string): string {
  return text
    .replace(/[“”"'‘’「」『』]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Keep only the quotes that actually occur in the chapter.
 *
 * The model is asked for verbatim lines, but it sometimes paraphrases or
 * fabricates one. A quote is the digest's strongest evidence, so an inexact
 * one is worse than no quote at all. Very short fragments are dropped too:
 * they match too easily to prove the line was real.
 */
export function verifiedQuotes(quotes: string[], sourceText: string): string[] {
  const source = normalizeQuote(sourceText);
  return quotes.filter((quote) => {
    const normalized = normalizeQuote(quote);
    return normalized.length >= 8 && source.includes(normalized);
  });
}

/**
 * Summarize one chapter. Long chapters are map-reduced in parts; malformed
 * JSON gets one repair round (see {@link requestDigestJson}). Throws on
 * failure — the pipeline records the failure and keeps going.
 */
export async function generateChapterDigest(req: ChapterDigestRequest): Promise<ChapterDigest> {
  const text = extractTextFromDocument(req.doc);
  if (!text.trim()) throw new Error('This chapter has no extractable text.');

  const style = req.style ?? DEFAULT_DIGEST_STYLE;
  const payload =
    text.length <= MAX_SINGLE_CALL_CHARS
      ? await requestDigestJson({
          settings: req.settings,
          prompt: buildChapterPrompt(req.chapterTitle, text, false, style),
          signal: req.signal,
          maxOutputTokens: DIGEST_MAX_OUTPUT_TOKENS,
          parse: parseChapterDigestPayload,
        })
      : await digestLongChapter(req, text);

  const now = Date.now();
  return {
    kind: 'chapter',
    id: chapterDigestId(req.bookHash, req.sectionIndex),
    bookHash: req.bookHash,
    sectionIndex: req.sectionIndex,
    chapterTitle: req.chapterTitle,
    contentHash: hashContent(text),
    status: 'complete',
    model: req.model,
    promptVersion: DIGEST_PROMPT_VERSION,
    style,
    createdAt: now,
    updatedAt: now,
    ...payload,
    quotes: verifiedQuotes(payload.quotes, text),
  };
}
