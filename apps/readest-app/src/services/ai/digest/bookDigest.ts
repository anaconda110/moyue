import type { AISettings } from '../types';
import { DIGEST_MAX_OUTPUT_TOKENS, requestDigestJson } from './generate';
import {
  bookDigestId,
  DEFAULT_DIGEST_STYLE,
  DIGEST_PROMPT_VERSION,
  parseBookDigestPayload,
  type BookDigest,
  type DigestStyle,
  type VolumeDigest,
} from './types';

export interface BookDigestRequest {
  bookHash: string;
  bookTitle: string;
  authorName?: string;
  volumes: VolumeDigest[];
  /** Last section included; set for a spoiler-safe read-so-far digest. */
  upToSection?: number;
  settings: AISettings;
  model: string;
  style?: DigestStyle;
  signal?: AbortSignal;
}

const STYLE_NOTES: Record<DigestStyle, string> = {
  standard: '',
  brief:
    'Keep the logline to one sentence and at most three themes, three character arcs, three structure entries and three threads.',
  study:
    'Emphasize how the structure develops the themes, and state the questions the book leaves open; use the full shape.',
};

const SCHEMA = `{
  "logline": "one sentence that captures the whole book",
  "themes": ["a theme the book keeps returning to"],
  "characterArcs": [{ "name": "name", "change": "the arc from first appearance to the end" }],
  "structure": [{ "part": "volume or phase name", "summary": "what that part does for the whole" }],
  "threads": ["question the book leaves open"]
}`;

/** Compact rendering of a volume digest for the whole-book merge prompt. */
export function renderVolumeForMerge(volume: VolumeDigest): string {
  const lines = [`### Chapters ${volume.from + 1}–${volume.to + 1}`, volume.summary];
  if (volume.arcs.length > 0) lines.push(`Arcs: ${volume.arcs.join('; ')}`);
  if (volume.characters.length > 0) {
    lines.push(`Characters: ${volume.characters.map((c) => `${c.name} — ${c.change}`).join('; ')}`);
  }
  if (volume.threads.length > 0) lines.push(`Open threads: ${volume.threads.join('; ')}`);
  return lines.filter(Boolean).join('\n');
}

function buildBookPrompt(req: BookDigestRequest): string {
  const volumes = req.volumes.map(renderVolumeForMerge).join('\n\n');
  const styleNote = STYLE_NOTES[req.style ?? DEFAULT_DIGEST_STYLE];
  const scope =
    req.upToSection === undefined
      ? 'The logline must stand alone. Cover the whole arc, not just the opening. Use only what the volume digests say, and keep a thread only if it is still open at the end.'
      : `This is a read-so-far digest of chapters 1–${req.upToSection + 1}, which is as far as the reader has read. Summarize what has happened so far in the logline, themes and structure. Do not speculate about later events or reveal anything beyond these chapters.`;
  return `Write the whole-book digest of "${req.bookTitle}"${req.authorName ? ` by ${req.authorName}` : ''} from these volume summaries.

<VOLUME_DIGESTS>
${volumes}
</VOLUME_DIGESTS>

Reply with JSON of exactly this shape:
${SCHEMA}

${scope}${styleNote ? `\n${styleNote}` : ''}`;
}

/** Merge every volume digest into the whole-book digest. */
export async function generateBookDigest(req: BookDigestRequest): Promise<BookDigest> {
  if (req.volumes.length === 0) {
    throw new Error('A whole-book digest needs at least one volume summary.');
  }

  const payload = await requestDigestJson({
    settings: req.settings,
    prompt: buildBookPrompt(req),
    signal: req.signal,
    maxOutputTokens: DIGEST_MAX_OUTPUT_TOKENS,
    parse: parseBookDigestPayload,
  });

  const now = Date.now();
  return {
    kind: 'book',
    id: bookDigestId(req.bookHash, req.upToSection),
    bookHash: req.bookHash,
    bookTitle: req.bookTitle,
    ...(req.upToSection !== undefined ? { sectionLimit: req.upToSection } : {}),
    model: req.model,
    promptVersion: DIGEST_PROMPT_VERSION,
    style: req.style ?? DEFAULT_DIGEST_STYLE,
    createdAt: now,
    updatedAt: now,
    volumeIds: req.volumes.map((volume) => volume.id),
    ...payload,
  };
}
