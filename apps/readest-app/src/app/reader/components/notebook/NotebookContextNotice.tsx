'use client';

import React from 'react';

import { useTranslation } from '@/hooks/useTranslation';

/**
 * Says the reader's Notebook is part of the AI context.
 *
 * The Notebook is private on-device writing, so a reader who did not expect
 * it to travel should hear about it at the moment the AI tab starts sending
 * it with each question.
 */
export const NotebookContextNotice: React.FC = () => {
  const _ = useTranslation();
  return (
    <p className='text-base-content/55 shrink-0 px-3 pt-2 text-[11px]'>
      {_('Your notebook for this book is sent to the AI provider as context.')}
    </p>
  );
};
