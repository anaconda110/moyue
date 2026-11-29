// @vitest-environment node
import { describe, expect, test } from 'vitest';

import { verifiedQuotes } from '@/services/ai/digest/chapterDigest';

const chapterText = 'The village burns at dawn.\n\n“We ride at dawn,” she said.';

describe('verifiedQuotes', () => {
  test('keeps verbatim quotes and drops paraphrases', () => {
    expect(
      verifiedQuotes(
        ['The village burns at dawn', 'We ride at dawn', 'A line that was never written'],
        chapterText,
      ),
    ).toEqual(['The village burns at dawn', 'We ride at dawn']);
  });

  test('ignores whitespace and quote-mark differences', () => {
    expect(verifiedQuotes(['“We   ride at dawn”'], chapterText)).toEqual(['“We   ride at dawn”']);
  });

  test('drops fragments too short to prove anything', () => {
    expect(verifiedQuotes(['dawn'], chapterText)).toEqual([]);
  });

  test('returns no quotes when the model quoted nothing real', () => {
    expect(verifiedQuotes(['Invented line one', 'Invented line two'], chapterText)).toEqual([]);
  });
});
