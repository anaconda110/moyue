import { useEffect } from 'react';

import { useAIChatStore } from '@/store/aiChatStore';

interface ComposerTextTarget {
  setText: (text: string) => void;
}

/**
 * Move a question handed over by the digest or an analysis report into the
 * chat composer once the composer is available.
 */
export function usePendingComposerText(composer: ComposerTextTarget | null): void {
  const pendingComposerText = useAIChatStore((s) => s.pendingComposerText);
  const setPendingComposerText = useAIChatStore((s) => s.setPendingComposerText);

  useEffect(() => {
    if (!pendingComposerText || !composer) return;
    composer.setText(pendingComposerText);
    setPendingComposerText(null);
  }, [composer, pendingComposerText, setPendingComposerText]);
}
