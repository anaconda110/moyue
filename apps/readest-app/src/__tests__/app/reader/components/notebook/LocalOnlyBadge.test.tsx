// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { LocalOnlyBadge } from '@/app/reader/components/notebook/LocalOnlyBadge';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

afterEach(cleanup);

describe('LocalOnlyBadge', () => {
  test('says the data stays on this device', () => {
    render(<LocalOnlyBadge />);

    expect(screen.getByText('This device')).toBeTruthy();
  });

  test('explains how to move the data', () => {
    render(<LocalOnlyBadge />);

    expect(
      screen.getByTitle(
        'AI summaries, reports and chat history stay on this device. Export a backup to move them.',
      ),
    ).toBeTruthy();
  });
});
