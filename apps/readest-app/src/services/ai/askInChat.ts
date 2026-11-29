import { useAIChatStore } from '@/store/aiChatStore';
import { useNotebookStore } from '@/store/notebookStore';

/**
 * Hand a starting question to the AI sidebar and open it.
 *
 * The question lands in the composer, not in the transcript: the reader can
 * edit it before sending, and the chat answers with its own spoiler-safe RAG
 * context instead of a second summary that disagrees with the digest.
 */
export function askInChat(question: string): void {
  useAIChatStore.getState().setPendingComposerText(question);
  useNotebookStore.getState().setNotebookVisible(true);
  useNotebookStore.getState().setNotebookActiveTab('ai');
}
