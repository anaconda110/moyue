// A book's AI data — digests, analysis reports, chat conversations and their
// messages — through Book Data sync, so a summary or a chat read on one
// device is on the others.
//
// Each record syncs as an immutable JSON file,
// `<kind>-<id>-<updated>-<hash>.json`: the name carries everything a sync
// compares, so a listed name already has the right bytes and the engine's
// existence check is the whole push protocol. A changed record makes a new
// file and the older ones stay behind; a pull reads the newest file of each
// record and keeps it only if it is newer than the stored one. A deletion
// leaves `x-<id>-<deleted>.json`, which wins over a record older than it, so
// a deleted report or chat does not come back from another device.
//
// A report still queued or running is not synced: its run belongs to the
// device that started it, and another device would only show it stuck.

import environmentConfig from '@/services/environment';
import {
  pushBookData,
  type BookDataKind,
  type BookDataListings,
} from '@/services/sync/bookData/engine';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { SYNC_BOOK_AI_DIR } from '@/services/sync/file/layout';
import { md5Fingerprint } from '@/utils/md5';
import type { DigestRecord } from './digest/types';
import { aiStore, type AITombstone } from './storage/aiStore';
import type { AIAnalysisReport, AIConversation, AIMessage } from './types';

type RecordKind = 'digest' | 'report' | 'conversation' | 'message';

const PREFIX: Record<RecordKind, string> = {
  digest: 'd',
  report: 'r',
  conversation: 'c',
  message: 'm',
};
const KIND_OF_PREFIX: Record<string, RecordKind> = {
  d: 'digest',
  r: 'report',
  c: 'conversation',
  m: 'message',
};
// Ids hold anything (a digest id has colons), so they are encoded; a Windows
// file name cannot hold a colon, and the cloud uploads through one.
const RECORD_FILE = /^([drcm])-(.+)-(\d{1,15})-([0-9a-f]{7})\.json$/;
const TOMBSTONE_FILE = /^x-(.+)-(\d{1,15})\.json$/;

type AIRecord = DigestRecord | AIAnalysisReport | AIConversation | AIMessage;

interface LocalRecord {
  id: string;
  kind: RecordKind;
  /** When the record last changed: what decides which copy wins. */
  ts: number;
  file: string;
  body: string;
}

interface RemoteSnapshot {
  id: string;
  kind: RecordKind;
  ts: number;
  hash: string;
  file: string;
  dest: BookDataDestination;
}

const timestampOf = (kind: RecordKind, record: AIRecord): number =>
  kind === 'message' ? (record as AIMessage).createdAt : (record as DigestRecord).updatedAt;

const fileOf = (kind: RecordKind, id: string, ts: number, body: string): string =>
  `${PREFIX[kind]}-${encodeURIComponent(id)}-${ts}-${md5Fingerprint(body)}.json`;

const tombstoneFileOf = (tombstone: AITombstone): string =>
  `x-${encodeURIComponent(tombstone.id)}-${tombstone.deletedAt}.json`;

/** The book's records, as the files a push offers. */
const collectLocal = async (bookHash: string): Promise<LocalRecord[]> => {
  const [digests, reports, conversations] = await Promise.all([
    aiStore.getDigests(bookHash),
    aiStore.getAnalysisReports(bookHash),
    aiStore.getConversations(bookHash),
  ]);
  const records: LocalRecord[] = [];
  const add = (kind: RecordKind, record: AIRecord, id: string) => {
    const body = JSON.stringify(record);
    const ts = timestampOf(kind, record);
    records.push({ id, kind, ts, body, file: fileOf(kind, id, ts, body) });
  };

  for (const digest of digests) add('digest', digest, digest.id);
  for (const report of reports) {
    // Another device cannot finish this one's run, so it would only sit there.
    if (report.status === 'queued' || report.status === 'running') continue;
    add('report', report, report.id);
  }
  for (const conversation of conversations) {
    add('conversation', conversation, conversation.id);
    for (const message of await aiStore.getMessages(conversation.id)) {
      add('message', message, message.id);
    }
  }
  return records;
};

const isDigest = (value: unknown): value is DigestRecord => {
  const digest = value as Partial<DigestRecord> | null;
  return (
    !!digest &&
    (digest.kind === 'chapter' || digest.kind === 'volume' || digest.kind === 'book') &&
    typeof digest.id === 'string' &&
    typeof digest.bookHash === 'string' &&
    typeof digest.updatedAt === 'number'
  );
};

const isReport = (value: unknown): value is AIAnalysisReport => {
  const report = value as Partial<AIAnalysisReport> | null;
  return (
    !!report &&
    typeof report.id === 'string' &&
    typeof report.bookHash === 'string' &&
    typeof report.updatedAt === 'number' &&
    (report.status === 'complete' || report.status === 'error' || report.status === 'cancelled')
  );
};

const isConversation = (value: unknown): value is AIConversation => {
  const conversation = value as Partial<AIConversation> | null;
  return (
    !!conversation &&
    typeof conversation.id === 'string' &&
    typeof conversation.bookHash === 'string' &&
    typeof conversation.title === 'string' &&
    typeof conversation.updatedAt === 'number'
  );
};

const isMessage = (value: unknown): value is AIMessage => {
  const message = value as Partial<AIMessage> | null;
  return (
    !!message &&
    typeof message.id === 'string' &&
    typeof message.conversationId === 'string' &&
    (message.role === 'user' || message.role === 'assistant') &&
    typeof message.content === 'string' &&
    typeof message.createdAt === 'number'
  );
};

/**
 * Store one record read from a destination. False when the file is not the
 * record its name promised, or the book's own.
 */
const importSnapshot = async (
  bookHash: string,
  snapshot: RemoteSnapshot,
  body: ArrayBuffer,
  deletedConversations: ReadonlySet<string>,
): Promise<boolean> => {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return false;
  }
  if (!value || typeof value !== 'object' || (value as { id?: unknown }).id !== snapshot.id) {
    return false;
  }

  switch (snapshot.kind) {
    case 'digest': {
      const digest = value as DigestRecord;
      if (!isDigest(digest) || digest.bookHash !== bookHash) return false;
      await aiStore.saveDigest(digest);
      return true;
    }
    case 'report': {
      const report = value as AIAnalysisReport;
      if (!isReport(report) || report.bookHash !== bookHash) return false;
      await aiStore.saveAnalysisReport(report);
      return true;
    }
    case 'conversation': {
      const conversation = value as AIConversation;
      if (!isConversation(conversation) || conversation.bookHash !== bookHash) return false;
      await aiStore.saveConversation(conversation);
      return true;
    }
    case 'message': {
      const message = value as AIMessage;
      // Its conversation was deleted on another device: the message goes too.
      if (!isMessage(message) || deletedConversations.has(message.conversationId)) return false;
      await aiStore.saveMessage(message);
      return true;
    }
  }
};

/** Drop what another device deleted. True when a record here went with it. */
const applyDeletion = async (
  bookHash: string,
  id: string,
  kind: RecordKind | undefined,
  deletedAt: number,
): Promise<boolean> => {
  switch (kind) {
    case 'digest':
      await aiStore.deleteDigest(id);
      break;
    case 'report':
      await aiStore.deleteAnalysisReport(id);
      break;
    case 'conversation':
      await aiStore.deleteConversation(id);
      break;
    default:
      // A message goes with its conversation; nothing else stores its id.
      break;
  }
  // Whatever the deletion recorded here, the other device's time is the one
  // that decides, so a record made after it still wins.
  await aiStore.saveTombstone({ id, bookHash, deletedAt });
  return kind === 'digest' || kind === 'report' || kind === 'conversation';
};

/**
 * Brings a book's AI data up to what `destinations` hold, then sends them what
 * this device has and they lack. True when a sync took something in.
 */
export const syncAIData = async (
  bookHash: string,
  destinations: readonly BookDataDestination[],
): Promise<boolean> => {
  const listings: BookDataListings = new Map();
  const latest = new Map<string, RemoteSnapshot>();
  const deletions = new Map<string, number>();
  for (const dest of destinations) {
    let files: Set<string> | null;
    try {
      files = await dest.list(bookHash, SYNC_BOOK_AI_DIR);
    } catch (err) {
      console.warn(`AI data listing on ${dest.id} failed`, err);
      continue;
    }
    listings.set(dest.id, files);
    for (const file of files ?? []) {
      const tombstone = TOMBSTONE_FILE.exec(file);
      if (tombstone) {
        const id = decodeURIComponent(tombstone[1]!);
        deletions.set(id, Math.max(deletions.get(id) ?? 0, Number(tombstone[2])));
        continue;
      }
      const match = RECORD_FILE.exec(file);
      if (!match) continue;
      const kind = KIND_OF_PREFIX[match[1]!]!;
      const snapshot: RemoteSnapshot = {
        id: decodeURIComponent(match[2]!),
        kind,
        ts: Number(match[3]),
        hash: match[4]!,
        file,
        dest,
      };
      const best = latest.get(snapshot.id);
      // Two devices saving in the same millisecond: the hash keeps the choice
      // the same everywhere.
      if (!best || snapshot.ts > best.ts || (snapshot.ts === best.ts && snapshot.hash > best.hash))
        latest.set(snapshot.id, snapshot);
    }
  }

  const stored = new Map((await collectLocal(bookHash)).map((record) => [record.id, record]));
  const storedDeletions = new Map(
    (await aiStore.getTombstones(bookHash)).map((tombstone) => [tombstone.id, tombstone.deletedAt]),
  );
  let changed = false;

  for (const [id, deletedAt] of deletions) {
    if (deletedAt < (stored.get(id)?.ts ?? -Infinity)) continue;
    if (!stored.has(id) && (storedDeletions.get(id) ?? -1) >= deletedAt) continue;
    if (await applyDeletion(bookHash, id, stored.get(id)?.kind, deletedAt)) changed = true;
  }

  const deletedConversations = new Set(
    [...deletions.keys()].filter(
      (id) => (stored.get(id)?.kind ?? latest.get(id)?.kind) === 'conversation',
    ),
  );
  for (const snapshot of latest.values()) {
    if (snapshot.ts <= (deletions.get(snapshot.id) ?? -1)) continue;
    if (snapshot.ts <= (stored.get(snapshot.id)?.ts ?? -Infinity)) continue;
    const body = await snapshot.dest
      .read(bookHash, SYNC_BOOK_AI_DIR, snapshot.file)
      .catch(() => null);
    if (!body) continue;
    if (await importSnapshot(bookHash, snapshot, body, deletedConversations)) changed = true;
  }

  // Read again: a pull has just added records and deletions to send on.
  const files = new Map<string, string>();
  for (const record of await collectLocal(bookHash)) files.set(record.file, record.body);
  for (const tombstone of await aiStore.getTombstones(bookHash)) {
    files.set(tombstoneFileOf(tombstone), JSON.stringify({ deletedAt: tombstone.deletedAt }));
  }
  const kind: BookDataKind = {
    id: SYNC_BOOK_AI_DIR,
    listLocal: async () => [...files.keys()],
    filesOf: (file) => [file],
    contentTypeOf: () => 'application/json',
    readLocal: async (file) =>
      new TextEncoder().encode(files.get(file)).buffer as unknown as ArrayBuffer,
    // Taken in above, one record at a time.
    unitOf: () => null,
    hasLocal: async (file) => files.has(file),
    importUnit: async () => false,
  };
  await pushBookData(kind, bookHash, [...destinations], listings);
  return changed;
};

/**
 * Syncs the AI data of the book behind `bookKey` through Book Data sync, to
 * and from wherever that book's data goes. True when a sync took something in.
 */
export const syncBookAIData = async (bookKey: string): Promise<boolean> => {
  try {
    const bookHash = bookKey.split('-')[0];
    if (!bookHash) return false;
    const appService = await environmentConfig.getAppService();
    const { getBookDataDestinations } = await import('@/services/sync/bookData/destinationsFor');
    const destinations = await getBookDataDestinations(appService, bookHash);
    if (destinations.length === 0) return false;
    return await syncAIData(bookHash, destinations);
  } catch (err) {
    console.warn('AI data sync failed', err);
    return false;
  }
};
