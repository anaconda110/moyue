// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { MessageCard } from '@/services/reedy/ui/MessageCard';
import type { ReedyAssistantMessage } from '@/services/reedy/store/reedyStore';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

function answer(parts: ReedyAssistantMessage['parts']): ReedyAssistantMessage {
  return { id: 'm1', role: 'assistant', parts, createdAt: 1 };
}

afterEach(cleanup);

describe('MessageCard save as note', () => {
  test('offers to keep an answer as a note', () => {
    render(
      <MessageCard
        message={answer([{ type: 'text', text: 'The bridge falls.' }])}
        onSaveAnswer={() => {}}
      />,
    );

    expect(screen.getByRole('button', { name: 'Save as note' })).toBeTruthy();
  });

  test('hands back every text part of the answer', () => {
    const onSaveAnswer = vi.fn();
    render(
      <MessageCard
        message={answer([
          { type: 'text', text: 'First.' },
          { type: 'text', text: 'Second.' },
        ])}
        onSaveAnswer={onSaveAnswer}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save as note' }));

    expect(onSaveAnswer).toHaveBeenCalledWith('First.\n\nSecond.');
  });

  test('stays out of the way when nothing is wired', () => {
    render(<MessageCard message={answer([{ type: 'text', text: 'The bridge falls.' }])} />);

    expect(screen.queryByRole('button', { name: 'Save as note' })).toBeNull();
  });

  test('stays out of the way when the answer has no text', () => {
    render(
      <MessageCard
        message={answer([
          {
            type: 'tool_call',
            id: 't1',
            name: 'lookupPassage',
            args: {},
            permission: 'read',
            state: 'ok',
          },
        ])}
        onSaveAnswer={() => {}}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Save as note' })).toBeNull();
  });
});
