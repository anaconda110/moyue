import { describe, expect, test } from 'vitest';

import { buildAnswerNote } from '@/services/ai/saveNote';

describe('buildAnswerNote', () => {
  test('anchors the answer to the chapter it was asked in', () => {
    const note = buildAnswerNote({
      bookHash: 'bookhash',
      text: 'The bridge falls because the rope was cut.',
      cfi: '/body/2!4',
      now: 1000,
    });

    expect(note).toMatchObject({
      bookHash: 'bookhash',
      type: 'annotation',
      cfi: '/body/2!4',
      note: 'The bridge falls because the rope was cut.',
      createdAt: 1000,
      updatedAt: 1000,
    });
  });

  test('trims the answer and keeps its paragraphs', () => {
    const note = buildAnswerNote({
      bookHash: 'bookhash',
      text: '  first line\n\nsecond line  ',
      cfi: '/body/0',
    });

    expect(note?.note).toBe('first line\n\nsecond line');
  });

  test('returns nothing for an empty answer', () => {
    expect(buildAnswerNote({ bookHash: 'bookhash', text: '   ', cfi: '/body/0' })).toBeNull();
  });

  test('gives every saved answer its own id', () => {
    const args = { bookHash: 'bookhash', text: 'answer', cfi: '/body/0' };
    const first = buildAnswerNote(args);
    const second = buildAnswerNote(args);

    expect(first?.id).toBeTruthy();
    expect(first?.id).not.toBe(second?.id);
  });

  test('leaves the highlighted text empty', () => {
    const note = buildAnswerNote({ bookHash: 'bookhash', text: 'answer', cfi: '/body/0' });

    expect(note?.text).toBe('');
  });
});
