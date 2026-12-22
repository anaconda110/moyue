// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ synced: false, asked: [] as string[] }));
vi.mock('@/services/sync/bookData/destinationsFor', () => ({
  hasBookDataDestination: (bookHash: string) => {
    h.asked.push(bookHash);
    return h.synced;
  },
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

import { LocalOnlyBadge } from '@/app/reader/components/notebook/LocalOnlyBadge';

beforeEach(() => {
  h.asked.length = 0;
  h.synced = false;
});

afterEach(cleanup);

describe('LocalOnlyBadge', () => {
  test('says the data stays on this device', () => {
    render(<LocalOnlyBadge bookHash='book-a' />);

    expect(screen.getByText('This device')).toBeTruthy();
    expect(h.asked).toEqual(['book-a']);
  });

  test('explains how to move the data', () => {
    render(<LocalOnlyBadge bookHash='book-a' />);

    expect(
      screen.getByTitle(
        'AI summaries, reports and chat history stay on this device. Export a backup to move them.',
      ),
    ).toBeTruthy();
  });

  test('marks nothing once the book has somewhere to sync its data', () => {
    h.synced = true;
    render(<LocalOnlyBadge bookHash='book-a' />);

    expect(screen.queryByText('This device')).toBeNull();
  });
});
