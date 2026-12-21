'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  useAssistantRuntime,
  type ThreadMessage,
  type ThreadHistoryAdapter,
} from '@assistant-ui/react';

import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useAIChatStore } from '@/store/aiChatStore';
import { useAIAnalysisStore } from '@/store/aiAnalysisStore';
import { getNotebookMarkdown, useNotebookDocumentStore } from '@/store/notebookDocumentStore';
import { aiLogger, createTauriAdapter } from '@/services/ai';
import {
  LegacyIdbBackend,
  ReedyBackend,
  ReedySourceStore,
  selectBackend,
  type RetrievalBackend,
  type SourceItem,
} from '@/services/ai/adapters';
import type { EmbeddingProgress, AISettings, AIMessage } from '@/services/ai/types';
import { buildAnswerNote } from '@/services/ai/saveNote';
import type { RetrievedChunk } from '@/services/reedy/retrieval/BookRetriever';
import { composeNotebookMemory, type NotebookMemoryInput } from '@/services/reedy/context';
import { findNotebookRecord } from '@/app/reader/utils/notebookDocument';
import { useEnv } from '@/context/EnvContext';
import { isTauriAppPlatform } from '@/services/environment';
import type { AppService } from '@/types/system';
import { ReedyAssistant } from '@/services/reedy/ui/ReedyAssistant';
import type { ReadingContextSnapshot } from '@/services/reedy/tools/builtins/types';

import { Button } from '@/components/ui/button';
import { Loader2Icon, BookOpenIcon } from 'lucide-react';
import { Thread } from '@/components/assistant/Thread';
import ChatModelMenu from './ChatModelMenu';
import { NotebookContextNotice } from './NotebookContextNotice';

// Helper function to convert AIMessage array to ExportedMessageRepository format
// Each message needs to be wrapped with { message, parentId } structure
function convertToExportedMessages(
  aiMessages: AIMessage[],
): { message: ThreadMessage; parentId: string | null }[] {
  return aiMessages.map((msg, idx) => {
    const baseMessage = {
      id: msg.id,
      content: [{ type: 'text' as const, text: msg.content }],
      createdAt: new Date(msg.createdAt),
      metadata: { custom: {} },
    };

    // Build role-specific message to satisfy ThreadMessage union type
    const threadMessage: ThreadMessage =
      msg.role === 'user'
        ? ({
            ...baseMessage,
            role: 'user' as const,
            attachments: [] as const,
          } as unknown as ThreadMessage)
        : ({
            ...baseMessage,
            role: 'assistant' as const,
            status: { type: 'complete' as const, reason: 'stop' as const },
          } as unknown as ThreadMessage);

    return {
      message: threadMessage,
      parentId: idx > 0 ? (aiMessages[idx - 1]?.id ?? null) : null,
    };
  });
}

interface AIAssistantProps {
  bookKey: string;
}

// inner component that uses the runtime hook
const AIAssistantChat = ({
  aiSettings,
  bookHash,
  bookTitle,
  authorName,
  currentPage,
  sectionIndex,
  backend,
  sourceStore,
  currentTurnId,
  setCurrentTurnId,
  onSourceClick,
  onResetIndex,
  getReaderContext,
}: {
  aiSettings: AISettings;
  bookHash: string;
  bookTitle: string;
  authorName: string;
  currentPage: number;
  /** Spine section the reader is in, the chapter the scope toggle pins. */
  sectionIndex: number;
  backend: RetrievalBackend;
  sourceStore: ReedySourceStore;
  currentTurnId: string | null;
  setCurrentTurnId: (id: string) => void;
  onSourceClick?: (source: SourceItem) => void;
  onResetIndex: () => void;
  getReaderContext: () => string | null;
}) => {
  const _ = useTranslation();
  // Off by default: a chat searches the whole book unless the reader asks
  // for the current chapter.
  const [scopeToChapter, setScopeToChapter] = useState(false);
  const scopeRef = useRef({ scopeToChapter, sectionIndex });
  useEffect(() => {
    scopeRef.current = { scopeToChapter, sectionIndex };
  });
  const consumeSectionIndex = useCallback(
    () => (scopeRef.current.scopeToChapter ? scopeRef.current.sectionIndex : undefined),
    [],
  );

  const {
    activeConversationId,
    activeConversationBookHash,
    currentBookHash,
    messages: storedMessages,
    addMessage,
    isLoadingHistory,
    clearActiveConversation,
  } = useAIChatStore();

  const activeBookHash = activeConversationBookHash ?? currentBookHash;
  const isActiveForBook =
    Boolean(bookHash) && Boolean(activeConversationId) && activeBookHash === bookHash;
  const scopedConversationId = isActiveForBook ? activeConversationId : null;
  const scopedMessages = useMemo(
    () => (isActiveForBook ? storedMessages : []),
    [isActiveForBook, storedMessages],
  );
  const scopedLoadingHistory = isActiveForBook ? isLoadingHistory : false;

  useEffect(() => {
    if (bookHash && activeConversationId !== null && activeBookHash !== bookHash) {
      clearActiveConversation();
    }
  }, [activeConversationId, activeBookHash, bookHash, clearActiveConversation]);

  // use a ref to keep up-to-date options without triggering re-renders of the runtime
  const optionsRef = useRef({
    settings: aiSettings,
    bookHash,
    bookTitle,
    authorName,
    currentPage,
    backend,
    sourceStore,
    consumeSectionIndex,
    getReaderContext,
    onTurnStart: setCurrentTurnId,
  });

  // update ref on every render with latest values
  useEffect(() => {
    optionsRef.current = {
      settings: aiSettings,
      bookHash,
      bookTitle,
      authorName,
      currentPage,
      backend,
      sourceStore,
      consumeSectionIndex,
      getReaderContext,
      onTurnStart: setCurrentTurnId,
    };
  });

  // create adapter ONCE and keep it stable
  const adapter = useMemo(() => {
    // eslint-disable-next-line react-hooks/refs -- intentional: we read optionsRef inside a deferred callback, not during render
    return createTauriAdapter(() => optionsRef.current);
  }, []);

  // Create history adapter to load/persist messages
  const historyAdapter = useMemo<ThreadHistoryAdapter | undefined>(() => {
    if (!scopedConversationId) return undefined;

    return {
      async load() {
        // storedMessages are already loaded by aiChatStore when conversation is selected
        return {
          messages: convertToExportedMessages(scopedMessages),
        };
      },
      async append(item) {
        // item is ExportedMessageRepositoryItem - access the actual message via .message
        const msg = item.message;
        // Persist new messages to our store
        if (scopedConversationId && msg.role !== 'system') {
          const textContent = msg.content
            .filter(
              (part): part is { type: 'text'; text: string } =>
                'type' in part && part.type === 'text',
            )
            .map((part) => part.text)
            .join('\n');

          if (textContent) {
            await addMessage({
              conversationId: scopedConversationId,
              role: msg.role as 'user' | 'assistant',
              content: textContent,
            });
          }
        }
      },
    };
  }, [scopedConversationId, scopedMessages, addMessage]);

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <ChatModelMenu aiSettings={aiSettings} />
      <div className='border-base-300/50 flex items-center gap-2 border-b px-3 py-1.5'>
        <BookOpenIcon className='text-base-content/60 size-4 shrink-0' />
        <span className='text-base-content/60 text-xs'>{_('Scope')}</span>
        <button
          type='button'
          aria-pressed={scopeToChapter}
          onClick={() => setScopeToChapter((current) => !current)}
          className={`btn btn-xs ms-auto h-7 max-w-[10rem] gap-1 px-1.5 ${
            scopeToChapter ? 'btn-active' : 'btn-ghost'
          }`}
        >
          <span className='truncate text-xs'>
            {scopeToChapter ? _('This chapter') : _('Whole book')}
          </span>
        </button>
      </div>
      <div className='min-h-0 flex-1'>
        <AIAssistantWithRuntime
          adapter={adapter}
          historyAdapter={historyAdapter}
          onResetIndex={onResetIndex}
          isLoadingHistory={scopedLoadingHistory}
          // A saved chat with no messages yet shows the empty state and its message box.
          hasActiveConversation={
            !!scopedConversationId && (scopedMessages.length > 0 || scopedLoadingHistory)
          }
          sourceStore={sourceStore}
          currentTurnId={currentTurnId}
          onSourceClick={onSourceClick}
        />
      </div>
    </div>
  );
};

const AIAssistantWithRuntime = ({
  adapter,
  historyAdapter,
  onResetIndex,
  isLoadingHistory,
  hasActiveConversation,
  sourceStore,
  currentTurnId,
  onSourceClick,
}: {
  adapter: NonNullable<ReturnType<typeof createTauriAdapter>>;
  historyAdapter?: ThreadHistoryAdapter;
  onResetIndex: () => void;
  isLoadingHistory: boolean;
  hasActiveConversation: boolean;
  sourceStore: ReedySourceStore;
  currentTurnId: string | null;
  onSourceClick?: (source: SourceItem) => void;
}) => {
  const runtime = useLocalRuntime(adapter, {
    adapters: historyAdapter ? { history: historyAdapter } : undefined,
  });

  if (!runtime) return null;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadWrapper
        onResetIndex={onResetIndex}
        isLoadingHistory={isLoadingHistory}
        hasActiveConversation={hasActiveConversation}
        sourceStore={sourceStore}
        currentTurnId={currentTurnId}
        onSourceClick={onSourceClick}
      />
    </AssistantRuntimeProvider>
  );
};

const ThreadWrapper = ({
  onResetIndex,
  isLoadingHistory,
  hasActiveConversation,
  sourceStore,
  currentTurnId,
  onSourceClick,
}: {
  onResetIndex: () => void;
  isLoadingHistory: boolean;
  hasActiveConversation: boolean;
  sourceStore: ReedySourceStore;
  currentTurnId: string | null;
  onSourceClick?: (source: SourceItem) => void;
}) => {
  const [sources, setSources] = useState<RetrievedChunk[]>(
    currentTurnId ? sourceStore.get(currentTurnId) : [],
  );
  const assistantRuntime = useAssistantRuntime();
  const { setActiveConversation } = useAIChatStore();

  // Subscribe to the active turn's slot in the source store. Replaces the
  // pre-Reedy 500ms poll over a module-global lastSources (per plan §M1.7).
  useEffect(() => {
    if (!currentTurnId) {
      setSources([]);
      return;
    }
    setSources(sourceStore.get(currentTurnId));
    return sourceStore.subscribe(currentTurnId, setSources);
  }, [currentTurnId, sourceStore]);

  const handleClear = useCallback(() => {
    sourceStore.clear();
    setSources([]);
    setActiveConversation(null);
    assistantRuntime.switchToNewThread();
  }, [assistantRuntime, setActiveConversation, sourceStore]);

  return (
    <Thread
      sources={sources}
      onSourceClick={onSourceClick}
      onClear={handleClear}
      onResetIndex={onResetIndex}
      isLoadingHistory={isLoadingHistory}
      hasActiveConversation={hasActiveConversation}
    />
  );
};

/**
 * Phase 4.3 router. Switches between the legacy / Reedy-MVP path
 * (LegacyAIAssistant) and the Phase 4 agent-runtime path
 * (ReedyAgentAssistantBridge) based on aiSettings.reedy.runtime.
 *
 * The split is at component boundary rather than inside one component
 * so hooks always run in stable order on whichever path is rendered.
 */
const AIAssistant = ({ bookKey }: AIAssistantProps) => {
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const bookData = getBookData(bookKey);
  const bookHash = bookKey.split('-')[0] || '';
  const aiEnabled = settings?.aiSettings?.enabled === true;

  // The reader's own writing is context for every AI turn: the Notebook as
  // the coordinator holds it (unsaved edits included), falling back to the
  // saved record, plus the whole-book digest when one exists. Read at prompt
  // build time so an edit or a digest that lands mid-session is picked up.
  const durableNotebookMarkdown = useMemo(
    () => findNotebookRecord(bookData?.config?.booknotes ?? [])?.note ?? '',
    [bookData?.config?.booknotes],
  );
  // A ref, so saving the notebook does not rebuild the agent runtime on
  // every debounce; the provider still reads the latest value per turn.
  const durableNotebookRef = useRef(durableNotebookMarkdown);
  useEffect(() => {
    durableNotebookRef.current = durableNotebookMarkdown;
  }, [durableNotebookMarkdown]);
  const getNotebookMemory = useCallback(
    (): NotebookMemoryInput => ({
      notebookMarkdown: getNotebookMarkdown(bookHash) ?? durableNotebookRef.current,
      bookDigest: useAIAnalysisStore.getState().digestRuns[bookHash]?.book ?? null,
    }),
    [bookHash],
  );
  const getReaderContext = useCallback(
    () => composeNotebookMemory(getNotebookMemory()),
    [getNotebookMemory],
  );

  // Digests live in IndexedDB; load them once per book so the prompt can
  // carry one without the reader opening the Analysis tab first.
  const loadDigests = useAIAnalysisStore((s) => s.loadDigests);
  useEffect(() => {
    if (bookHash && aiEnabled) void loadDigests(bookHash);
  }, [bookHash, aiEnabled, loadDigests]);

  // A quiet notice, because the Notebook is private on-device writing and
  // this is the moment it starts travelling to the AI provider.
  const hasNotebook = useNotebookDocumentStore((s) => {
    const session = s.sessions[bookHash];
    return (session ? session.content : durableNotebookMarkdown).trim().length > 0;
  });

  const reedyRuntime = settings?.aiSettings?.reedy?.runtime ?? 'mvp';
  const useAgentRuntime =
    settings?.aiSettings?.enabled === true &&
    settings?.aiSettings?.reedy?.enabled === true &&
    reedyRuntime === 'agent' &&
    !!appService &&
    isTauriAppPlatform() &&
    !!bookData?.bookDoc;

  return (
    <div className='flex h-full min-h-0 flex-col'>
      {aiEnabled && hasNotebook && <NotebookContextNotice />}
      <div className='min-h-0 flex-1'>
        {useAgentRuntime ? (
          <ReedyAgentAssistantBridge bookKey={bookKey} getNotebookMemory={getNotebookMemory} />
        ) : (
          <LegacyAIAssistant bookKey={bookKey} getReaderContext={getReaderContext} />
        )}
      </div>
    </div>
  );
};

const LegacyAIAssistant = ({
  bookKey,
  getReaderContext,
}: AIAssistantProps & { getReaderContext: () => string | null }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const getView = useReaderStore((s) => s.getView);
  const bookData = getBookData(bookKey);
  // Reactive: chat context follows the user's current reading position.
  const progress = useBookProgress(bookKey);

  const [isLoading, setIsLoading] = useState(true);
  const [isIndexing, setIsIndexing] = useState(false);
  const [indexProgress, setIndexProgress] = useState<EmbeddingProgress | null>(null);
  const [indexed, setIndexed] = useState(false);
  const [currentTurnId, setCurrentTurnId] = useState<string | null>(null);

  const bookHash = bookKey.split('-')[0] || '';
  const bookTitle = bookData?.book?.title || 'Unknown';
  const authorName = bookData?.book?.author || '';
  const currentPage = progress?.pageinfo?.current ?? 0;
  const sectionIndex = progress?.section?.current ?? 0;
  const aiSettings = settings?.aiSettings;

  // Per-instance source store, plus the active backend chosen via the same
  // selectBackend gate the chat adapter will hit (Reedy on Tauri when
  // enabled; legacy IDB otherwise).
  const sourceStore = useMemo(() => new ReedySourceStore(), []);
  const backend = useMemo<RetrievalBackend | null>(() => {
    if (!aiSettings) return null;
    const legacy = new LegacyIdbBackend(aiSettings);
    const reedy: RetrievalBackend | null =
      appService && isTauriAppPlatform()
        ? new ReedyBackend(appService as AppService, aiSettings)
        : null;
    return selectBackend({ settings: aiSettings, isTauri: isTauriAppPlatform(), legacy, reedy });
  }, [aiSettings, appService]);

  // check if book is indexed on mount
  useEffect(() => {
    if (bookHash && backend) {
      backend.isIndexed(bookHash).then((result) => {
        setIndexed(result);
        setIsLoading(false);
      });
    } else if (!backend) {
      setIsLoading(false);
    } else {
      setIsLoading(false);
    }
  }, [bookHash, backend]);

  const handleIndex = useCallback(async () => {
    if (!bookData?.bookDoc || !aiSettings || !backend) return;
    setIsIndexing(true);
    try {
      await backend.indexBook(bookData.bookDoc, bookHash, { onProgress: setIndexProgress });
      // A width change by another book can drop this one's index mid-run.
      setIndexed(await backend.isIndexed(bookHash));
    } catch (e) {
      aiLogger.rag.indexError(bookHash, (e as Error).message);
    } finally {
      setIsIndexing(false);
      setIndexProgress(null);
    }
  }, [bookData?.bookDoc, bookHash, aiSettings]);

  const handleResetIndex = useCallback(async () => {
    if (!appService || !backend) return;
    if (!(await appService.ask(_('Are you sure you want to re-index this book?')))) return;
    await backend.clearBook(bookHash);
    setIndexed(false);
  }, [bookHash, appService, backend, _]);

  // Navigate the reader to a clicked source's CFI. Legacy backend chunks have
  // no CFI so the Thread component renders them as static rows — only Reedy
  // sources are clickable in M1.10.
  const handleSourceClick = useCallback(
    (source: SourceItem) => {
      if (!source.cfi) return;
      getView(bookKey)?.goTo(source.cfi, { focus: true });
    },
    [bookKey, getView],
  );

  if (!aiSettings?.enabled) {
    return (
      <div className='flex h-full items-center justify-center p-4'>
        <p className='text-muted-foreground text-sm'>{_('Enable AI in Settings')}</p>
      </div>
    );
  }

  // show nothing while checking index status to prevent flicker
  if (isLoading) {
    return null;
  }

  const progressPercent =
    indexProgress?.phase === 'embedding' && indexProgress.total > 0
      ? Math.round((indexProgress.current / indexProgress.total) * 100)
      : 0;

  if (!indexed && !isIndexing) {
    return (
      <div className='flex h-full flex-col items-center justify-center gap-3 p-4 text-center'>
        <div className='bg-primary/10 rounded-full p-3'>
          <BookOpenIcon className='text-primary size-6' />
        </div>
        <div>
          <h3 className='text-foreground mb-0.5 text-sm font-medium'>{_('Index This Book')}</h3>
          <p className='text-muted-foreground text-xs'>
            {_('Enable AI search and chat for this book')}
          </p>
        </div>
        <Button onClick={handleIndex} size='sm' className='h-8 text-xs'>
          <BookOpenIcon className='me-1.5 size-3.5' />
          {_('Start Indexing')}
        </Button>
      </div>
    );
  }

  if (isIndexing) {
    return (
      <div className='flex h-full flex-col items-center justify-center gap-3 p-4 text-center'>
        <Loader2Icon className='text-primary size-6 animate-spin' />
        <div>
          <p className='text-foreground mb-1 text-sm font-medium'>{_('Indexing book...')}</p>
          <p className='text-muted-foreground text-xs'>
            {indexProgress?.phase === 'embedding'
              ? `${indexProgress.current} / ${indexProgress.total} chunks`
              : _('Preparing...')}
          </p>
        </div>
        <div className='bg-muted h-1.5 w-32 overflow-hidden rounded-full'>
          <div
            className='bg-primary h-full transition-all duration-300'
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </div>
    );
  }

  if (!backend) return null;

  return (
    // A new chat per book; indexing state above stays across book switches.
    <AIAssistantChat
      key={bookHash}
      aiSettings={aiSettings}
      bookHash={bookHash}
      bookTitle={bookTitle}
      authorName={authorName}
      currentPage={currentPage}
      sectionIndex={sectionIndex}
      backend={backend}
      sourceStore={sourceStore}
      currentTurnId={currentTurnId}
      setCurrentTurnId={setCurrentTurnId}
      onSourceClick={handleSourceClick}
      onResetIndex={handleResetIndex}
      getReaderContext={getReaderContext}
    />
  );
};

/**
 * Bridge from the notebook AI tab into the Phase 4 ReedyAssistant.
 *
 * Kept separate from AIAssistant so legacy props/state don't leak in
 * and we don't pay the cost of constructing the agent runtime when the
 * user is on the MVP path. The flag check in AIAssistant guarantees this
 * only renders when aiSettings.reedy.runtime === 'agent'.
 */
const ReedyAgentAssistantBridge = ({
  bookKey,
  getNotebookMemory,
}: AIAssistantProps & { getNotebookMemory: () => NotebookMemoryInput }) => {
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const updateBooknotes = useBookDataStore((s) => s.updateBooknotes);
  const getView = useReaderStore((s) => s.getView);
  const bookData = getBookData(bookKey);
  // Reactive: agent runtime needs the latest reading position to seed
  // tool calls.
  const progress = useBookProgress(bookKey);

  const bookHash = bookKey.split('-')[0] || '';
  const aiSettings = settings?.aiSettings;

  const readingContext = useMemo<ReadingContextSnapshot>(
    () => ({
      cfi: progress?.location ?? null,
      sectionIndex: progress?.section?.current ?? 0,
      chapterTitle: progress?.sectionLabel ?? null,
      pageNumber: progress?.pageinfo?.current ?? 0,
    }),
    [progress],
  );

  const handleNavigate = useCallback(
    (cfi: string) => {
      getView(bookKey)?.goTo(cfi, { focus: true });
    },
    [bookKey, getView],
  );

  // Keeps an answer that is worth coming back to: it lands in the notebook,
  // anchored to the chapter it was asked in.
  const handleSaveAnswer = useCallback(
    (text: string) => {
      const cfi =
        progress?.location ?? bookData?.bookDoc?.sections?.[readingContext.sectionIndex]?.cfi;
      if (!cfi) return;
      const note = buildAnswerNote({ bookHash, text, cfi });
      if (!note) return;
      const booknotes = getBookData(bookKey)?.config?.booknotes ?? [];
      updateBooknotes(bookKey, [...booknotes, note]);
    },
    [bookData, bookHash, bookKey, getBookData, progress, readingContext, updateBooknotes],
  );

  if (!aiSettings || !appService || !bookData?.bookDoc) return null;

  return (
    <ReedyAssistant
      appService={appService as AppService}
      bookDoc={bookData.bookDoc}
      bookHash={bookHash}
      bookKey={bookKey}
      aiSettings={aiSettings}
      readingContext={readingContext}
      getNotebookMemory={getNotebookMemory}
      onNavigateToCfi={handleNavigate}
      onSaveAnswer={handleSaveAnswer}
    />
  );
};

export default AIAssistant;
