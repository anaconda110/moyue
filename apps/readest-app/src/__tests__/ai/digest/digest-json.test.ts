// @vitest-environment node
import { describe, expect, test } from 'vitest';

import {
  DigestParseError,
  bookDigestId,
  bookInputHash,
  extractJsonObject,
  hashContent,
  isChapterDigestDone,
  parseBookDigestPayload,
  parseChapterDigestPayload,
  parseVolumeDigestPayload,
  volumeInputHash,
  type ChapterDigest,
  type VolumeDigest,
} from '@/services/ai/digest/types';

const chapterPayload = {
  summary: 'The hero leaves home.',
  characters: [{ name: 'Hero', change: 'commits to the journey' }],
  events: [
    { text: 'The village burns', importance: 3 },
    { text: 'A letter arrives', importance: 1 },
  ],
  foreshadowing: { planted: ['the broken sword'], paid: ['the prophecy'] },
  quotes: ['We ride at dawn.'],
};

describe('extractJsonObject', () => {
  test('parses a bare JSON object', () => {
    expect(extractJsonObject('{"summary":"ok"}')).toEqual({ summary: 'ok' });
  });

  test('strips a ```json fence', () => {
    const raw = '```json\n{"summary":"fenced"}\n```';
    expect(extractJsonObject(raw)).toEqual({ summary: 'fenced' });
  });

  test('ignores an unlabelled fence', () => {
    expect(extractJsonObject('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  test('recovers an object surrounded by prose', () => {
    const raw = 'Sure! Here is the digest:\n{"summary":"prose"}\nHope this helps.';
    expect(extractJsonObject(raw)).toEqual({ summary: 'prose' });
  });

  test('throws DigestParseError when there is no JSON object', () => {
    expect(() => extractJsonObject('the model refused')).toThrow(DigestParseError);
    expect(() => extractJsonObject('[1,2,3]')).toThrow(DigestParseError);
  });
});

describe('parseChapterDigestPayload', () => {
  test('reads a well-formed payload', () => {
    expect(parseChapterDigestPayload(JSON.stringify(chapterPayload))).toEqual(chapterPayload);
  });

  test('coerces lenient model output', () => {
    const raw = JSON.stringify({
      summary: '  Trim me  ',
      characters: ['Hero', { name: 'Mentor' }, { change: 'no name' }],
      events: [
        'Plain event',
        { text: 'Typed event', importance: '3' },
        { text: 'Odd', importance: 9 },
      ],
      foreshadowing: { planted: 'not an array' },
      quotes: ['q1', '', 42],
    });

    expect(parseChapterDigestPayload(raw)).toEqual({
      summary: 'Trim me',
      characters: [
        { name: 'Hero', change: '' },
        { name: 'Mentor', change: '' },
      ],
      events: [
        { text: 'Plain event', importance: 2 },
        { text: 'Typed event', importance: 3 },
        { text: 'Odd', importance: 2 },
      ],
      foreshadowing: { planted: [], paid: [] },
      quotes: ['q1', '42'],
    });
  });

  test('rejects a payload without a summary', () => {
    expect(() => parseChapterDigestPayload('{"characters":[]}')).toThrow(DigestParseError);
    expect(() => parseChapterDigestPayload('{"summary":"   "}')).toThrow(DigestParseError);
  });
});

describe('parseVolumeDigestPayload', () => {
  test('reads the merge shape and defaults missing arrays', () => {
    expect(parseVolumeDigestPayload('{"summary":"Merged"}')).toEqual({
      summary: 'Merged',
      arcs: [],
      characters: [],
      threads: [],
    });
  });

  test('rejects a payload without a summary', () => {
    expect(() => parseVolumeDigestPayload('{"arcs":["a"]}')).toThrow(DigestParseError);
  });
});

describe('parseBookDigestPayload', () => {
  test('reads the whole-book shape', () => {
    const raw = JSON.stringify({
      logline: 'A hero rises.',
      themes: ['growth'],
      characterArcs: [{ name: 'Hero', change: 'rises' }],
      structure: [{ part: 'One', summary: 'setup' }, { summary: 'no part' }, {}],
      threads: ['open question'],
    });

    expect(parseBookDigestPayload(raw)).toEqual({
      logline: 'A hero rises.',
      themes: ['growth'],
      characterArcs: [{ name: 'Hero', change: 'rises' }],
      structure: [
        { part: 'One', summary: 'setup' },
        { part: '', summary: 'no part' },
      ],
      threads: ['open question'],
    });
  });

  test('rejects a payload without a logline', () => {
    expect(() => parseBookDigestPayload('{"themes":["x"]}')).toThrow(DigestParseError);
  });
});

describe('hashContent', () => {
  test('ignores whitespace-only differences', () => {
    expect(hashContent('a b  c\n')).toBe(hashContent('a b c'));
  });

  test('changes when the text changes', () => {
    expect(hashContent('chapter one')).not.toBe(hashContent('chapter two'));
  });
});

describe('bookDigestId', () => {
  test('separates the whole-book and read-so-far records', () => {
    expect(bookDigestId('b')).toBe('b:book');
    expect(bookDigestId('b', 4)).toBe('b:book:upto:4');
  });
});

describe('isChapterDigestDone', () => {
  const digest: ChapterDigest = {
    kind: 'chapter',
    id: 'b:chapter:0',
    bookHash: 'b',
    sectionIndex: 0,
    chapterTitle: 'One',
    contentHash: hashContent('chapter text'),
    status: 'complete',
    summary: 'A summary.',
    characters: [],
    events: [],
    foreshadowing: { planted: [], paid: [] },
    quotes: [],
    model: 'model-a',
    createdAt: 1,
    updatedAt: 2,
  };

  test('accepts a complete digest from the same model', () => {
    expect(isChapterDigestDone(digest, hashContent('chapter text'), 'model-a')).toBe(true);
  });

  test('treats a digest from a different model as stale', () => {
    expect(isChapterDigestDone(digest, hashContent('chapter text'), 'model-b')).toBe(false);
  });

  test('treats changed text and failed digests as stale', () => {
    expect(isChapterDigestDone(digest, hashContent('other text'), 'model-a')).toBe(false);
    expect(
      isChapterDigestDone({ ...digest, status: 'failed' }, digest.contentHash, 'model-a'),
    ).toBe(false);
  });

  test('treats a digest written by older prompts as stale', () => {
    expect(isChapterDigestDone(digest, digest.contentHash, 'model-a', 2)).toBe(false);
    expect(
      isChapterDigestDone({ ...digest, promptVersion: 2 }, digest.contentHash, 'model-a', 2),
    ).toBe(true);
  });

  test('treats a digest written in another style as stale', () => {
    expect(
      isChapterDigestDone(
        { ...digest, style: 'standard' },
        digest.contentHash,
        'model-a',
        1,
        'brief',
      ),
    ).toBe(false);
    expect(
      isChapterDigestDone({ ...digest, style: 'brief' }, digest.contentHash, 'model-a', 1, 'brief'),
    ).toBe(true);
  });
});

describe('prompt-versioned merge hashes', () => {
  test('a new prompt version changes the volume and book fingerprints', () => {
    const chapter = {
      id: 'b:chapter:0',
      contentHash: 'v1-1-5',
    } as ChapterDigest;
    const volume = {
      id: 'b:volume:0-0',
      inputHash: 'v1-2-5',
      updatedAt: 1,
    } as VolumeDigest;

    expect(volumeInputHash('m', [chapter], 1)).not.toBe(volumeInputHash('m', [chapter], 2));
    expect(bookInputHash('m', 'Book', 'Author', [volume], undefined, 1)).not.toBe(
      bookInputHash('m', 'Book', 'Author', [volume], undefined, 2),
    );
    expect(volumeInputHash('m', [chapter], 1, 'standard')).not.toBe(
      volumeInputHash('m', [chapter], 1, 'brief'),
    );
  });
});
