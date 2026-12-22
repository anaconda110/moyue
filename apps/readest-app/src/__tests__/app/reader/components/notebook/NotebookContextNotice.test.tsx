// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { NotebookContextNotice } from '@/app/reader/components/notebook/NotebookContextNotice';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

afterEach(cleanup);

describe('NotebookContextNotice', () => {
  test('says the notebook goes to the AI provider with the question', () => {
    render(<NotebookContextNotice />);

    expect(
      screen.getByText('Your notebook for this book is sent to the AI provider as context.'),
    ).toBeTruthy();
  });
});
