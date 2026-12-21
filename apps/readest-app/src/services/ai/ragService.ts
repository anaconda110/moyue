import { checkBookIndexAbort, runBookIndex } from './bookIndexJobs';
import { aiStore } from './storage/aiStore';
import { chunkSection, extractTextFromDocument } from './utils/chunker';
import { withRetryAndTimeout, AI_TIMEOUTS, AI_RETRY_CONFIGS } from './utils/retry';
import { aiLogger } from './logger';
import { createLocalEmbeddingModel } from './rag/LocalEmbeddingModel';
import type { AISettings, TextChunk, ScoredChunk, EmbeddingProgress, BookIndexMeta } from './types';

interface SectionItem {
  id: string;
  size: number;
  linear: string;
  createDocument: () => Promise<Document>;
}

interface TOCItem {
  id: number;
  label: string;
  href?: string;
}

export interface BookDocType {
  sections?: SectionItem[];
  toc?: TOCItem[];
  metadata?: { title?: string | { [key: string]: string }; author?: string | { name?: string } };
}

/**
 * The embedding model id the current settings will use. Constructing the
 * model is cheap; it does not load anything until `prepare()`.
 */
export function getConfiguredEmbeddingModelId(settings: AISettings): string {
  return createLocalEmbeddingModel(
    settings.ragEngine,
    settings.ragFallback ?? true,
    settings.ragCacheLimitMB,
  ).id;
}

/**
 * True when the stored vectors were produced by another embedding model than
 * the one selected now. Cosine similarity across models is meaningless, so
 * such an index can only answer from BM25 until it is rebuilt.
 */
export function isIndexStale(meta: BookIndexMeta | null, settings: AISettings): boolean {
  if (!meta || meta.totalChunks === 0) return false;
  return meta.embeddingModel !== getConfiguredEmbeddingModelId(settings);
}

export async function isBookIndexed(bookHash: string, settings?: AISettings): Promise<boolean> {
  const meta = await aiStore.getMeta(bookHash);
  const indexed = meta !== null && meta.totalChunks > 0;
  const usable = indexed && !(settings && isIndexStale(meta, settings));
  aiLogger.rag.isIndexed(bookHash, usable);
  return usable;
}

function extractTitle(metadata?: BookDocType['metadata']): string {
  if (!metadata?.title) return 'Unknown Book';
  if (typeof metadata.title === 'string') return metadata.title;
  return (
    metadata.title['en'] ||
    metadata.title['default'] ||
    Object.values(metadata.title)[0] ||
    'Unknown Book'
  );
}

function extractAuthor(metadata?: BookDocType['metadata']): string {
  if (!metadata?.author) return 'Unknown Author';
  if (typeof metadata.author === 'string') return metadata.author;
  return metadata.author.name || 'Unknown Author';
}

function getChapterTitle(toc: TOCItem[] | undefined, sectionIndex: number): string {
  if (!toc || toc.length === 0) return `Section ${sectionIndex + 1}`;
  for (let i = toc.length - 1; i >= 0; i--) {
    if (toc[i]!.id <= sectionIndex) return toc[i]!.label;
  }
  return toc[0]?.label || `Section ${sectionIndex + 1}`;
}

export async function indexBook(
  bookDoc: BookDocType,
  bookHash: string,
  settings: AISettings,
  onProgress?: (progress: EmbeddingProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  return runBookIndex(
    bookHash,
    (jobSignal) => indexBookInternal(bookDoc, bookHash, settings, jobSignal, onProgress),
    signal,
  );
}

async function indexBookInternal(
  bookDoc: BookDocType,
  bookHash: string,
  settings: AISettings,
  signal: AbortSignal,
  onProgress?: (progress: EmbeddingProgress) => void,
): Promise<void> {
  const startTime = Date.now();
  const title = extractTitle(bookDoc.metadata);

  const existing = await aiStore.getMeta(bookHash);
  if (existing && existing.totalChunks > 0 && !isIndexStale(existing, settings)) {
    aiLogger.rag.isIndexed(bookHash, true);
    return;
  }
  if (existing && existing.totalChunks > 0) {
    // The stored vectors came from another model. Drop them so this run
    // rebuilds the index instead of reusing vectors nothing can query.
    aiLogger.rag.staleIndex(
      bookHash,
      existing.embeddingModel,
      getConfiguredEmbeddingModelId(settings),
    );
    await aiStore.clearBook(bookHash);
  }

  aiLogger.rag.indexStart(bookHash, title);
  const sections = bookDoc.sections || [];
  const toc = bookDoc.toc || [];

  // calculate cumulative character sizes like toc.ts does
  const sizes = sections.map((s) => (s.linear !== 'no' && s.size > 0 ? s.size : 0));
  let cumulative = 0;
  const cumulativeSizes = sizes.map((size) => {
    const current = cumulative;
    cumulative += size;
    return current;
  });

  try {
    const embeddingModel = createLocalEmbeddingModel(
      settings.ragEngine,
      settings.ragFallback ?? true,
      settings.ragCacheLimitMB,
    );
    onProgress?.({ current: 0, total: 1, phase: 'preparing' });
    await embeddingModel.prepare({
      signal,
      onProgress: (event) => {
        const phase = normalizePreparePhase(event.phase);
        onProgress?.({ current: event.current, total: event.total, phase });
      },
    });
    signal?.throwIfAborted();
    onProgress?.({ current: 1, total: 1, phase: 'preparing' });

    onProgress?.({ current: 0, total: sections.length, phase: 'chunking' });
    aiLogger.rag.indexProgress('chunking', 0, sections.length);
    const allChunks: TextChunk[] = [];

    for (let i = 0; i < sections.length; i++) {
      checkBookIndexAbort(signal);
      const section = sections[i]!;
      try {
        const doc = await section.createDocument();
        const text = extractTextFromDocument(doc);
        if (text.length < 100) continue;
        const sectionChunks = chunkSection(
          doc,
          i,
          getChapterTitle(toc, i),
          bookHash,
          cumulativeSizes[i] ?? 0,
        );
        aiLogger.chunker.section(i, text.length, sectionChunks.length);
        allChunks.push(...sectionChunks);
      } catch (e) {
        aiLogger.chunker.error(i, (e as Error).message);
      }
      onProgress?.({ current: i + 1, total: sections.length, phase: 'chunking' });
      aiLogger.rag.indexProgress('chunking', i + 1, sections.length);
    }

    checkBookIndexAbort(signal);
    aiLogger.chunker.complete(bookHash, allChunks.length);

    if (allChunks.length === 0) {
      throw new Error('No extractable text was found in this book.');
    }

    onProgress?.({ current: 0, total: allChunks.length, phase: 'embedding' });
    const embeddingModelName = embeddingModel.id;
    aiLogger.embedding.start(embeddingModelName, allChunks.length);

    const batchSize = Math.max(1, embeddingModel.batchSize ?? 16);
    let embeddingDimension: number | null = null;
    let embeddedCount = 0;

    for (let offset = 0; offset < allChunks.length; offset += batchSize) {
      const batchChunks = allChunks.slice(offset, offset + batchSize);
      const batchIndex = Math.floor(offset / batchSize) + 1;
      try {
        const embeddings = await withRetryAndTimeout(
          () =>
            embeddingModel.embed(
              batchChunks.map((chunk) => chunk.text),
              { signal },
            ),
          AI_TIMEOUTS.INDEX_EMBEDDING_BATCH,
          { ...AI_RETRY_CONFIGS.INDEX_EMBEDDING, signal },
        );

        if (embeddings.length !== batchChunks.length) {
          throw new Error(
            `Embedding batch ${batchIndex} returned ${embeddings.length} vectors for ${batchChunks.length} chunks.`,
          );
        }

        for (let i = 0; i < embeddings.length; i++) {
          const embedding = embeddings[i]!;
          if (!Array.isArray(embedding) || embedding.length === 0) {
            throw new Error(`Embedding batch ${batchIndex} returned an empty vector.`);
          }
          if (embeddingDimension === null) {
            embeddingDimension = embedding.length;
          } else if (embedding.length !== embeddingDimension) {
            throw new Error(
              `Embedding dimension changed from ${embeddingDimension} to ${embedding.length} in batch ${batchIndex}.`,
            );
          }
          batchChunks[i]!.embedding = embedding;
        }
      } catch (e) {
        aiLogger.embedding.error(`batch ${batchIndex}`, (e as Error).message);
        throw e;
      }

      embeddedCount += batchChunks.length;
      onProgress?.({ current: embeddedCount, total: allChunks.length, phase: 'embedding' });
      aiLogger.embedding.batch(embeddedCount, allChunks.length);
    }
    aiLogger.embedding.complete(embeddedCount, allChunks.length, embeddingDimension || 0);

    onProgress?.({ current: 0, total: 2, phase: 'indexing' });
    checkBookIndexAbort(signal);
    aiLogger.store.saveChunks(bookHash, allChunks.length);
    await aiStore.saveChunks(allChunks);
    checkBookIndexAbort(signal);

    onProgress?.({ current: 1, total: 2, phase: 'indexing' });
    aiLogger.store.saveBM25(bookHash);
    await aiStore.saveBM25Index(bookHash, allChunks);
    checkBookIndexAbort(signal);

    const meta: BookIndexMeta = {
      bookHash,
      bookTitle: title,
      authorName: extractAuthor(bookDoc.metadata),
      totalSections: sections.length,
      totalChunks: allChunks.length,
      embeddingModel: embeddingModelName,
      lastUpdated: Date.now(),
    };
    aiLogger.store.saveMeta(meta);
    await aiStore.saveMeta(meta);

    onProgress?.({ current: 2, total: 2, phase: 'indexing' });
    aiLogger.rag.indexComplete(bookHash, allChunks.length, Date.now() - startTime);
  } catch (error) {
    aiLogger.rag.indexError(bookHash, (error as Error).message);
    throw error;
  }
}

export async function hybridSearch(
  bookHash: string,
  query: string,
  settings: AISettings,
  topK = 10,
  maxPage?: number,
  sectionIndex?: number,
): Promise<ScoredChunk[]> {
  aiLogger.search.query(query, maxPage);
  let queryEmbedding: number[] | null = null;

  const meta = await aiStore.getMeta(bookHash);
  if (isIndexStale(meta, settings)) {
    // A vector from the current model cannot be compared with the stored
    // ones. Search text instead of scoring noise.
    aiLogger.rag.staleIndex(
      bookHash,
      meta!.embeddingModel,
      getConfiguredEmbeddingModelId(settings),
    );
  } else {
    try {
      const embeddingModel = createLocalEmbeddingModel(
        settings.ragEngine,
        settings.ragFallback ?? true,
        settings.ragCacheLimitMB,
      );
      const [embedding] = await withRetryAndTimeout(
        () => embeddingModel.embed([query]),
        AI_TIMEOUTS.EMBEDDING_SINGLE,
        AI_RETRY_CONFIGS.EMBEDDING,
      );
      queryEmbedding = embedding ?? null;
    } catch {
      // bm25 only fallback
    }
  }

  const results = await aiStore.hybridSearch(
    bookHash,
    queryEmbedding,
    query,
    topK,
    maxPage,
    sectionIndex,
  );
  aiLogger.search.hybridResults(results.length, [...new Set(results.map((r) => r.searchMethod))]);
  return results;
}

export async function clearBookIndex(bookHash: string): Promise<void> {
  aiLogger.store.clear(bookHash);
  await aiStore.clearBook(bookHash);
}

function normalizePreparePhase(phase?: string): EmbeddingProgress['phase'] {
  switch (phase) {
    case 'loading-model':
      return 'loading-model';
    case 'chunking':
      return 'chunking';
    case 'embedding':
      return 'embedding';
    case 'indexing':
      return 'indexing';
    default:
      return 'preparing';
  }
}
