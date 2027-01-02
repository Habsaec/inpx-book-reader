import {
  addReaderAnnotationApi,
  addReaderBookmarkApi,
  deleteReaderAnnotationApi,
  deleteReaderBookmarkApi,
  fetchReaderAnnotations,
  fetchReaderBookmarks,
  fetchReaderBookSyncMeta,
  fetchReaderActivitySyncMeta,
  fetchReadingPosition,
  isAuthError,
  isUnreachableServerError,
  ApiError,
  patchReaderAnnotationApi,
  patchReaderBookmarkApi,
  ReadingPositionConflictError,
} from './inpxClient';
import { ServerConfig } from '../types';
import { OfflineReaderData, applyNewerLocalPositionIfNeeded, primeReaderLocalStorage, readOfflineReaderData, writeOfflineReaderData } from './offlineReaderStore';
import {
  applyServerActivitySyncMeta,
  buildSyncActivityOptions,
  parseSyncTs,
  readReaderActivitySync,
} from './readerActivitySync';
import {
  applyServerPositionToLocal,
  localFractionFromData,
  serverFractionFromPos,
} from './positionApply';
import {
  localHasMeaningfulPosition,
  pushReadingPositionWithRecovery,
  serverPositionIsMeaningful,
  writePushSuccessFields,
} from './readingPositionPush';
import {
  fractionToProgress,
  isServerCollectionNewer,
  normalizeReadingFraction,
  progressToFraction,
  SYNC_EPOCH,
} from './syncMerge';
import {
  decidePositionOnOpen,
  positionsDiffer,
} from '../../public/inpx-reader/reader-shared/position-revision.js';

function localBookmarksRev(data: OfflineReaderData): string {
  // Only legacy records with bookmark edits can use the general store timestamp.
  return data.bookmarksChangedAt
    || ((data.bookmarks.length || data.deletedBookmarkPositions?.length) ? data.updatedAt : null)
    || SYNC_EPOCH;
}

function localAnnotationsRev(data: OfflineReaderData): string {
  return data.annotationsChangedAt
    || ((data.annotations.length || data.deletedAnnotationCfis?.length) ? data.updatedAt : null)
    || SYNC_EPOCH;
}

/** Local collection edits not yet known to be pushed to the server. */
function localCollectionHasUnpushedChanges(
  changedAt: string | null | undefined,
  serverRev: string | null | undefined,
): boolean {
  return parseSyncTs(changedAt) > parseSyncTs(serverRev);
}

async function fetchEnrichedServerPosition(
  config: ServerConfig,
  bookId: string,
): Promise<Awaited<ReturnType<typeof fetchReadingPosition>> | null> {
  let serverPos: Awaited<ReturnType<typeof fetchReadingPosition>>;
  let syncMeta: Awaited<ReturnType<typeof fetchReaderBookSyncMeta>> | null = null;
  try {
    [serverPos, syncMeta] = await Promise.all([
      fetchReadingPosition(config, bookId),
      fetchReaderBookSyncMeta(config, bookId).catch((e) => {
        if (isAuthError(e)) throw e;
        return null;
      }),
    ]);
  } catch (e) {
    if (isAuthError(e)) throw e;
    // Глотаем только ожидаемые сбои сети/API; программные ошибки (TypeError в
    // enrichServerPosition и т.п.) должны быть видны, а не маскироваться в 'noop'.
    if (isUnreachableServerError(e) || e instanceof ApiError) return null;
    throw e;
  }
  return enrichServerPosition(serverPos, syncMeta);
}

function isReadingPositionConflictError(
  error: unknown,
): error is ReadingPositionConflictError {
  if (error instanceof ReadingPositionConflictError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const current = (error as ReadingPositionConflictError).current;
  return current != null && typeof current === 'object';
}

export type CrossDevicePositionChoice = 'applied' | 'declined' | 'silent' | 'noop' | 'pending';

export function writeServerSnapshotForDeferredPrompt(
  local: OfflineReaderData,
  serverPos: Awaited<ReturnType<typeof fetchReadingPosition>>,
): OfflineReaderData {
  const serverFrac = serverFractionFromPos(serverPos);
  const serverProgress = fractionToProgress(serverFrac);
  return {
    ...local,
    serverPosition: serverPos.position || null,
    serverPositionUpdatedAt: serverPos.updatedAt || null,
    serverPositionProgress: serverProgress,
    serverPositionFraction: serverFrac,
    serverFb2Href: serverPos.fb2Href ? String(serverPos.fb2Href) : null,
    serverSectionIndex:
      serverPos.sectionIndex != null && Number.isFinite(Number(serverPos.sectionIndex))
        ? Number(serverPos.sectionIndex)
        : null,
    serverTextOffset:
      serverPos.textOffset != null && Number.isFinite(Number(serverPos.textOffset))
        ? Number(serverPos.textOffset)
        : null,
    serverTextQuote: typeof serverPos.textQuote === 'string' ? serverPos.textQuote : null,
    serverTextSectionLength:
      serverPos.textSectionLength != null && Number.isFinite(Number(serverPos.textSectionLength))
        ? Number(serverPos.textSectionLength)
        : null,
    serverSectionPageFraction:
      serverPos.sectionPageFraction != null && Number.isFinite(Number(serverPos.sectionPageFraction))
        ? Number(serverPos.sectionPageFraction)
        : null,
    serverPaginatorPage:
      serverPos.paginatorPage != null && Number.isFinite(Number(serverPos.paginatorPage))
        ? Number(serverPos.paginatorPage)
        : null,
    serverPaginatorPages:
      serverPos.paginatorPages != null && Number.isFinite(Number(serverPos.paginatorPages))
        ? Number(serverPos.paginatorPages)
        : null,
    serverLayoutMode: serverPos.layoutMode ? String(serverPos.layoutMode) : null,
    positionVersion: 4,
    serverRevision: serverPos.revision,
    pendingCrossDevicePrompt: true,
    crossDeviceResolvedAt: null,
    serverSessionId: serverPos.sessionId ? String(serverPos.sessionId) : '',
  };
}

function isDismissedServerSnapshot(
  local: OfflineReaderData,
  serverPos: { updatedAt?: string | null; revision?: number | null },
): boolean {
  const serverUpdatedAt = serverPos.updatedAt || '';
  if (serverUpdatedAt && serverUpdatedAt === (local.dismissedServerPositionUpdatedAt || '')) {
    return true;
  }
  if (local.dismissedServerRevision == null || serverPos.revision == null) return false;
  const dismissedRev = Number(local.dismissedServerRevision);
  const serverRev = Number(serverPos.revision);
  return Number.isInteger(dismissedRev) && Number.isInteger(serverRev) && dismissedRev === serverRev;
}

function updateServerPositionMetadata(
  local: OfflineReaderData,
  serverPos: Awaited<ReturnType<typeof fetchReadingPosition>>,
): OfflineReaderData {
  const serverRevision = serverPos.revision ?? 0;
  return {
    ...local,
    positionVersion: 4,
    serverRevision,
    serverPosition: serverPos.position || local.serverPosition || null,
    serverPositionUpdatedAt: serverPos.updatedAt || local.serverPositionUpdatedAt || null,
    serverPositionProgress: fractionToProgress(serverFractionFromPos(serverPos)),
    serverPositionFraction: serverFractionFromPos(serverPos),
    serverFb2Href: serverPos.fb2Href ? String(serverPos.fb2Href) : (local.serverFb2Href ?? null),
    serverSectionIndex:
      serverPos.sectionIndex != null && Number.isFinite(Number(serverPos.sectionIndex))
        ? Number(serverPos.sectionIndex)
        : null,
    serverTextOffset:
      serverPos.textOffset != null && Number.isFinite(Number(serverPos.textOffset))
        ? Number(serverPos.textOffset)
        : null,
    serverTextQuote: typeof serverPos.textQuote === 'string' ? serverPos.textQuote : null,
    serverTextSectionLength:
      serverPos.textSectionLength != null && Number.isFinite(Number(serverPos.textSectionLength))
        ? Number(serverPos.textSectionLength)
        : null,
    serverSectionPageFraction:
      serverPos.sectionPageFraction != null && Number.isFinite(Number(serverPos.sectionPageFraction))
        ? Number(serverPos.sectionPageFraction)
        : null,
    serverPaginatorPage:
      serverPos.paginatorPage != null && Number.isFinite(Number(serverPos.paginatorPage))
        ? Number(serverPos.paginatorPage)
        : null,
    serverPaginatorPages:
      serverPos.paginatorPages != null && Number.isFinite(Number(serverPos.paginatorPages))
        ? Number(serverPos.paginatorPages)
        : null,
    serverLayoutMode: serverPos.layoutMode ? String(serverPos.layoutMode) : null,
  };
}

function shouldApplyServerSilently(
  local: OfflineReaderData,
  serverPos: Awaited<ReturnType<typeof fetchReadingPosition>>,
): boolean {
  const baseRevision = local.baseRevision ?? 0;
  const serverRevision = serverPos.revision ?? 0;
  if (!serverPositionIsMeaningful(serverPos) && localHasMeaningfulPosition(local) && serverRevision === baseRevision) {
    return false;
  }
  return true;
}

// A reset server has no competing position. Keep unsent coordinates and
// use revision zero for the next conditional write, never a blind overwrite.
function recoverEmptyServerPosition(local: OfflineReaderData, remote: Awaited<ReturnType<typeof fetchReadingPosition>>) {
  if (!local.positionDirty || !localHasMeaningfulPosition(local)
    || remote.revision !== 0 || remote.updatedAt || remote.position || remote.progress || remote.fraction
    || remote.textQuote || remote.textOffset || remote.sectionIndex || remote.fb2Href
    || (!local.baseRevision && !local.pendingCrossDevicePrompt)) return local;
  return { ...local, baseRevision: 0, serverRevision: 0, pendingCrossDevicePrompt: false,
    dismissedServerRevision: null, serverPosition: null, serverPositionUpdatedAt: null };
}

/** Синхронизация позиции при открытии: deferred prompt в читалке после restore локальной позиции. */
export async function syncPositionOnBookOpen(
  config: ServerConfig,
  bookId: string,
): Promise<CrossDevicePositionChoice> {
  try {
    const serverPos = await fetchEnrichedServerPosition(config, bookId);
    if (!serverPos) return 'noop';

    const local = readOfflineReaderData(bookId);
    const recovered = recoverEmptyServerPosition(local, serverPos);
    if (recovered !== local) {
      writeOfflineReaderData(bookId, updateServerPositionMetadata(recovered, serverPos));
      primeReaderLocalStorage(bookId);
      return 'noop';
    }
    const decision = decidePositionOnOpen(local, serverPos);

    if (decision === 'prompt') {
      const draft = writeServerSnapshotForDeferredPrompt(local, serverPos);
      writeOfflineReaderData(bookId, applyNewerLocalPositionIfNeeded(bookId, draft, local));
      primeReaderLocalStorage(bookId);
      return 'pending';
    }

    if (decision === 'server') {
      if (!shouldApplyServerSilently(local, serverPos)) {
        writeOfflineReaderData(
          bookId,
          applyNewerLocalPositionIfNeeded(bookId, updateServerPositionMetadata(local, serverPos), local),
        );
        return 'noop';
      }
      applyServerPositionPull(bookId, local, serverPos);
      writeOfflineReaderData(bookId, {
        ...readOfflineReaderData(bookId),
        crossDeviceResolvedAt: serverPos.updatedAt || new Date().toISOString(),
      });
      return 'silent';
    }

    writeOfflineReaderData(
      bookId,
      applyNewerLocalPositionIfNeeded(bookId, updateServerPositionMetadata(local, serverPos), local),
    );
    return 'noop';
  } catch (e) {
    if (isAuthError(e)) throw e;
    return 'noop';
  }
}

function enrichServerPosition(
  serverPos: Awaited<ReturnType<typeof fetchReadingPosition>>,
  syncMeta: Awaited<ReturnType<typeof fetchReaderBookSyncMeta>> | null,
): Awaited<ReturnType<typeof fetchReadingPosition>> {
  const updatedAt = serverPos.updatedAt || syncMeta?.positionUpdatedAt || null;
  if (!updatedAt || updatedAt === serverPos.updatedAt) return serverPos;
  return { ...serverPos, updatedAt };
}

function applyServerPositionPull(
  bookId: string,
  local: OfflineReaderData,
  serverPos: Awaited<ReturnType<typeof fetchReadingPosition>>,
): void {
  const applied = applyServerPositionToLocal(local, serverPos);
  // Stamp from server clock so a clean local snapshot is not treated as "newer" than the pull.
  const stamped = {
    ...applied,
    positionChangedAt:
      serverPos.updatedAt
      || applied.positionChangedAt
      || local.positionChangedAt
      || new Date().toISOString(),
  };
  writeOfflineReaderData(bookId, applyNewerLocalPositionIfNeeded(bookId, stamped, local));
  primeReaderLocalStorage(bookId);
}

/** @deprecated Use syncPositionOnBookOpen on user open; kept for background pull without prompt. */
export async function pullServerPositionIfAhead(config: ServerConfig, bookId: string): Promise<boolean> {
  const serverPos = await fetchEnrichedServerPosition(config, bookId);
  if (!serverPos) return false;
  const local = readOfflineReaderData(bookId);
  if (local.positionDirty || serverPos.revision <= (local.baseRevision ?? 0)) return false;
  applyServerPositionPull(bookId, local, serverPos);
  return true;
}

/** On close: pull clean state or CAS-push dirty state against the observed server revision. */
export async function finalizeReadingPositionSync(
  config: ServerConfig,
  bookId: string,
  options?: { canPushRead?: boolean },
): Promise<'pulled' | 'pushed' | 'conflict' | 'noop'> {
  let serverPos: Awaited<ReturnType<typeof fetchReadingPosition>>;
  let syncMeta: Awaited<ReturnType<typeof fetchReaderBookSyncMeta>> | null = null;
  try {
    [serverPos, syncMeta] = await Promise.all([
      fetchReadingPosition(config, bookId),
      fetchReaderBookSyncMeta(config, bookId).catch((e) => {
        if (isAuthError(e)) throw e;
        return null;
      }),
    ]);
  } catch (e) {
    if (isAuthError(e)) throw e;
    return 'noop';
  }
  serverPos = enrichServerPosition(serverPos, syncMeta);
  const local = recoverEmptyServerPosition(readOfflineReaderData(bookId), serverPos);
  const baseRevision = local.baseRevision ?? 0;
  const serverRevision = serverPos.revision ?? 0;
  const meaningfulLocal = localHasMeaningfulPosition(local);

  if (local.pendingCrossDevicePrompt && !(local.positionDirty && meaningfulLocal)) {
    return 'noop';
  }

  if (!local.positionDirty && serverRevision > baseRevision) {
    applyServerPositionPull(bookId, local, serverPos);
    return 'pulled';
  }
  if (!local.positionDirty) return 'noop';

  if (serverRevision !== baseRevision && !positionsDiffer(local, serverPos)) {
    applyServerPositionPull(bookId, local, serverPos);
    return 'pulled';
  }
  if (serverRevision !== baseRevision) {
    writeOfflineReaderData(
      bookId,
      applyNewerLocalPositionIfNeeded(bookId, writeServerSnapshotForDeferredPrompt(local, serverPos), local),
    );
    primeReaderLocalStorage(bookId);
    return 'conflict';
  }

  if (!meaningfulLocal) return 'noop';

  if (local.progress >= 99 && options?.canPushRead === false) return 'noop';

  const localFrac = localFractionFromData(local);
  try {
    const pushResult = await pushReadingPositionWithRecovery(config, bookId, local, baseRevision);
    writeOfflineReaderData(
      bookId,
      applyNewerLocalPositionIfNeeded(bookId, {
        ...local,
        ...writePushSuccessFields(local, pushResult, localFrac),
      }, local),
    );
    return 'pushed';
  } catch (error) {
    if (isReadingPositionConflictError(error)) {
      const fresh = readOfflineReaderData(bookId);
      writeOfflineReaderData(
        bookId,
        applyNewerLocalPositionIfNeeded(
          bookId,
          writeServerSnapshotForDeferredPrompt(fresh, error.current),
          fresh,
        ),
      );
      primeReaderLocalStorage(bookId);
      return 'conflict';
    }
    if (isAuthError(error)) throw error;
    return 'noop';
  }
}

async function pushLocalBookmarks(
  config: ServerConfig,
  bookId: string,
  bookmarks: OfflineReaderData['bookmarks'],
  deletedPositions: Set<string>,
  serverBookmarks: Awaited<ReturnType<typeof fetchReaderBookmarks>>,
): Promise<{
  bookmarks: OfflineReaderData['bookmarks'];
  deletedPositions: string[];
  hadFailures: boolean;
}> {
  const next = bookmarks.map(item => ({ ...item }));
  const serverPositions = new Map(serverBookmarks.map(b => [b.position, b]));
  const remainingTombstones = new Set<string>();
  let hadFailures = false;

  for (const bm of serverBookmarks) {
    if (!deletedPositions.has(bm.position)) continue;
    try {
      await deleteReaderBookmarkApi(config, bookId, bm.id);
      serverPositions.delete(bm.position);
    } catch (e) {
      if (isAuthError(e)) throw e;
      remainingTombstones.add(bm.position);
      hadFailures = true;
    }
  }

  for (const bm of next) {
    if (!bm.position || deletedPositions.has(bm.position)) continue;
    const serverBm = serverPositions.get(bm.position);
    if (serverBm) {
      bm.id = serverBm.id;
      const title = bm.title || '';
      if (title !== (serverBm.title || '')) {
        try {
          await patchReaderBookmarkApi(config, bookId, serverBm.id, title);
        } catch (e) {
          if (isAuthError(e)) throw e;
          hadFailures = true;
        }
      }
      continue;
    }
    try {
      const serverId = await addReaderBookmarkApi(config, bookId, bm.position, bm.title || '');
      bm.id = serverId;
      serverPositions.set(bm.position, bm);
    } catch (e) {
      if (isAuthError(e)) throw e;
      hadFailures = true;
    }
  }

  return {
    bookmarks: next,
    deletedPositions: [...remainingTombstones],
    hadFailures,
  };
}

async function pushLocalAnnotations(
  config: ServerConfig,
  bookId: string,
  annotations: OfflineReaderData['annotations'],
  deletedCfis: Set<string>,
  serverAnnotations: Awaited<ReturnType<typeof fetchReaderAnnotations>>,
): Promise<{
  annotations: OfflineReaderData['annotations'];
  deletedCfis: string[];
  hadFailures: boolean;
}> {
  const next = annotations.map(item => ({ ...item }));
  const serverCfis = new Map(serverAnnotations.map(a => [a.cfi, a]));
  const remainingTombstones = new Set<string>();
  let hadFailures = false;

  for (const ann of serverAnnotations) {
    if (!deletedCfis.has(ann.cfi)) continue;
    try {
      await deleteReaderAnnotationApi(config, bookId, ann.id);
      serverCfis.delete(ann.cfi);
    } catch (e) {
      if (isAuthError(e)) throw e;
      remainingTombstones.add(ann.cfi);
      hadFailures = true;
    }
  }

  for (const ann of next) {
    if (!ann.cfi || deletedCfis.has(ann.cfi)) continue;
    const serverAnn = serverCfis.get(ann.cfi);
    if (serverAnn) {
      const note = ann.note || '';
      const color = ann.color || 'yellow';
      const serverNote = serverAnn.note || '';
      const serverColor = serverAnn.color || 'yellow';
      ann.id = serverAnn.id;
      if (note !== serverNote || color !== serverColor) {
        try {
          await patchReaderAnnotationApi(config, bookId, serverAnn.id, { note, color });
        } catch (e) {
          if (isAuthError(e)) throw e;
          hadFailures = true;
        }
      }
      continue;
    }
    try {
      const serverId = await addReaderAnnotationApi(
        config,
        bookId,
        ann.cfi,
        ann.text || '',
        ann.note || '',
        ann.color || 'yellow',
      );
      ann.id = serverId;
      serverCfis.set(ann.cfi, ann);
    } catch (e) {
      if (isAuthError(e)) throw e;
      hadFailures = true;
    }
  }

  return {
    annotations: next,
    deletedCfis: [...remainingTombstones],
    hadFailures,
  };
}

type SyncedCollectionState = Pick<
  OfflineReaderData,
  | 'bookmarks'
  | 'annotations'
  | 'deletedBookmarkPositions'
  | 'deletedAnnotationCfis'
  | 'bookmarksChangedAt'
  | 'annotationsChangedAt'
  | 'editedBookmarkPositions'
  | 'bookmarksDirty'
  | 'editedAnnotationCfis'
  | 'annotationsDirty'
>;

function mergeInFlightList<T extends { position?: string; cfi?: string }>(
  synced: T[],
  local: T[],
  fresh: T[],
  keyName: 'position' | 'cfi',
  changed: (before: T, after: T) => boolean,
  edited: string[] | undefined,
  pushFailed: boolean,
): { items: T[]; edited?: string[] } {
  const keyOf = (item: T) => String(item[keyName] || '');
  const original = new Map(local.map(item => [keyOf(item), item]));
  const freshByKey = new Map(fresh.map((item) => [keyOf(item), item]));
  const used = new Set<string>();
  const out: T[] = [];
  for (const item of synced) {
    const key = keyOf(item);
    const before = original.get(key);
    const after = freshByKey.get(key);
    if (after) {
      out.push(!before || changed(before, after) ? after : item);
      used.add(key);
    } else if (!before) {
      // Server-only entry added by another device during this sync: keep it.
      out.push(item);
    }
    // else: the user removed this local entry while the sync was in flight -> omit it.
  }
  // An unchanged local copy must not resurrect a deletion just received from the server.
  for (const [key, item] of freshByKey) {
    const before = original.get(key);
    if (!used.has(key) && (!before || changed(before, item))) out.push(item);
  }
  // Drop edits already acknowledged by this push, except when edited again in flight.
  const pending = pushFailed ? edited : edited?.filter(key => {
    const before = original.get(key);
    const after = freshByKey.get(key);
    return after && (!before || changed(before, after));
  });
  return { items: out, edited: pending };
}

function mergeInFlightTombstones(
  synced: string[] | null | undefined,
  local: string[] | null | undefined,
  fresh: string[] | null | undefined,
): string[] {
  const localSet = new Set(local || []);
  const freshSet = new Set(fresh || []);
  const merged = new Set(synced || []);
  // Undo in flight removed a tombstone.
  for (const item of localSet) if (!freshSet.has(item)) merged.delete(item);
  // Only newly added in-flight tombstones are added; old tombstones this sync already
  // confirmed deleted must not be resurrected when another tombstone is added.
  for (const item of freshSet) if (!localSet.has(item)) merged.add(item);
  // Keep any tombstones left over by failed deletes in this sync.
  return [...merged];
}

/**
 * The user can edit bookmarks / notes in My Books or the reader while a background sync is
 * awaiting the network. Keep such an in-flight local edit instead of overwriting it with the
 * snapshot taken at the start of sync. Same rule for skipPosition and full sync writes.
 *
 * Lists are merged over the sync result by position/CFI so server-only entries added by another
 * device during the sync survive, while fresh edits override local entries and in-flight deletes
 * remove only those entries. Tombstones are merged by delta (new in-flight additions minus
 * in-flight undos) so a tombstone this sync already cleared cannot be re-installed by an
 * unrelated in-flight delete. A kept edit marks the collection dirty so the next sync patches it
 * even when the refreshed server revision is newer than its edit stamp.
 */
function keepInFlightCollectionEdits(
  local: OfflineReaderData,
  fresh: OfflineReaderData,
  synced: SyncedCollectionState,
  pushFailed: { bookmarks: boolean; annotations: boolean },
): SyncedCollectionState {
  const keepFreshBookmarks =
    parseSyncTs(fresh.bookmarksChangedAt) > parseSyncTs(local.bookmarksChangedAt);
  const keepFreshAnnotations =
    parseSyncTs(fresh.annotationsChangedAt) > parseSyncTs(local.annotationsChangedAt);
  const bookmarks = keepFreshBookmarks
    ? mergeInFlightList(synced.bookmarks, local.bookmarks, fresh.bookmarks, 'position',
        (a, b) => a.title !== b.title, fresh.editedBookmarkPositions, pushFailed.bookmarks)
    : { items: synced.bookmarks, edited: pushFailed.bookmarks ? local.editedBookmarkPositions : undefined };
  const annotations = keepFreshAnnotations
    ? mergeInFlightList(synced.annotations, local.annotations, fresh.annotations, 'cfi',
        (a, b) => a.note !== b.note || a.color !== b.color || a.text !== b.text,
        fresh.editedAnnotationCfis, pushFailed.annotations)
    : { items: synced.annotations, edited: pushFailed.annotations ? local.editedAnnotationCfis : undefined };
  return {
    bookmarks: bookmarks.items,
    annotations: annotations.items,
    deletedBookmarkPositions: keepFreshBookmarks
      ? mergeInFlightTombstones(synced.deletedBookmarkPositions, local.deletedBookmarkPositions, fresh.deletedBookmarkPositions)
      : synced.deletedBookmarkPositions,
    deletedAnnotationCfis: keepFreshAnnotations
      ? mergeInFlightTombstones(synced.deletedAnnotationCfis, local.deletedAnnotationCfis, fresh.deletedAnnotationCfis)
      : synced.deletedAnnotationCfis,
    bookmarksChangedAt: keepFreshBookmarks ? fresh.bookmarksChangedAt : synced.bookmarksChangedAt,
    annotationsChangedAt: keepFreshAnnotations ? fresh.annotationsChangedAt : synced.annotationsChangedAt,
    editedBookmarkPositions: bookmarks.edited,
    bookmarksDirty: keepFreshBookmarks || pushFailed.bookmarks,
    editedAnnotationCfis: annotations.edited,
    annotationsDirty: keepFreshAnnotations || pushFailed.annotations,
  };
}

/**
 * Fields of a deferred cross-device prompt snapshot written by
 * writeServerSnapshotForDeferredPrompt. Applied as a whole so the prompt never mixes the old
 * serverPosition / serverFb2Href with fields from a newer server revision.
 */
function deferredPromptSnapshotFields(snapshot: OfflineReaderData): Partial<OfflineReaderData> {
  return {
    pendingCrossDevicePrompt: true,
    crossDeviceResolvedAt: snapshot.crossDeviceResolvedAt,
    serverSessionId: snapshot.serverSessionId,
    serverPosition: snapshot.serverPosition,
    serverPositionUpdatedAt: snapshot.serverPositionUpdatedAt,
    serverPositionProgress: snapshot.serverPositionProgress,
    serverPositionFraction: snapshot.serverPositionFraction,
    serverFb2Href: snapshot.serverFb2Href,
    serverSectionIndex: snapshot.serverSectionIndex,
    serverTextOffset: snapshot.serverTextOffset,
    serverTextQuote: snapshot.serverTextQuote,
    serverTextSectionLength: snapshot.serverTextSectionLength,
    serverSectionPageFraction: snapshot.serverSectionPageFraction,
    serverPaginatorPage: snapshot.serverPaginatorPage,
    serverPaginatorPages: snapshot.serverPaginatorPages,
    serverLayoutMode: snapshot.serverLayoutMode,
  };
}

function promptStateChangedInFlight(local: OfflineReaderData, fresh: OfflineReaderData): boolean {
  return Boolean(local.pendingCrossDevicePrompt) !== Boolean(fresh.pendingCrossDevicePrompt)
    || (local.crossDeviceResolvedAt ?? null) !== (fresh.crossDeviceResolvedAt ?? null)
    || (
      Boolean(local.pendingCrossDevicePrompt)
      && Boolean(fresh.pendingCrossDevicePrompt)
      && (
        (local.serverRevision ?? 0) !== (fresh.serverRevision ?? 0)
        || (local.serverPosition ?? null) !== (fresh.serverPosition ?? null)
        || (local.serverPositionUpdatedAt ?? null) !== (fresh.serverPositionUpdatedAt ?? null)
        || (local.serverSessionId ?? null) !== (fresh.serverSessionId ?? null)
      )
    );
}

export async function syncOfflineReaderForBook(
  config: ServerConfig,
  bookId: string,
  activity?: {
    shouldPushReadingHistory: boolean;
    shouldPushReadState: boolean;
  },
  options?: {
    /** When opening a book, keep local position — sync bookmarks/annotations only. */
    skipPosition?: boolean;
    /** Merge server→local on open without pushing stale local position to server. */
    neverPushPosition?: boolean;
  },
): Promise<void> {
  let local = readOfflineReaderData(bookId);
  const deletedBmPositions = new Set(local.deletedBookmarkPositions || []);
  const deletedAnnCfis = new Set(local.deletedAnnotationCfis || []);

  let serverPos: Awaited<ReturnType<typeof fetchReadingPosition>> = {
    position: '',
    progress: 0,
    positionVersion: 4,
    revision: 0,
  };
  let serverBookmarks: Awaited<ReturnType<typeof fetchReaderBookmarks>> = [];
  let serverAnnotations: Awaited<ReturnType<typeof fetchReaderAnnotations>> = [];
  let syncMeta = await fetchReaderBookSyncMeta(config, bookId);

  let positionFetchOk = false;
  try {
    serverPos = await fetchReadingPosition(config, bookId);
    positionFetchOk = true;
  } catch (e) {
    if (isAuthError(e)) throw e;
    // Network/timeout: do not invent revision 0 (false conflict prompts).
    // Bookmarks and annotations still sync; position is left untouched.
  }

  try {
    [serverBookmarks, serverAnnotations] = await Promise.all([
      fetchReaderBookmarks(config, bookId),
      fetchReaderAnnotations(config, bookId),
    ]);
  } catch (e) {
    if (isAuthError(e)) throw e;
    // Failed collection fetch must not fall through as empty arrays (would wipe local).
    return;
  }

  if (!syncMeta) {
    syncMeta = {
      bookmarksRev: SYNC_EPOCH,
      annotationsRev: SYNC_EPOCH,
      positionUpdatedAt: serverPos.updatedAt || null,
      positionProgress: serverPos.progress || 0,
      bookmarkCount: serverBookmarks.length,
      annotationCount: serverAnnotations.length,
    };
  }

  const prevBmCount = local.serverBookmarkCount ?? -1;
  const prevAnnCount = local.serverAnnotationCount ?? -1;

  // A known set of edits can merge over the server even when our edit clock is newer.
  const editedBookmarks = local.bookmarksDirty && local.editedBookmarkPositions?.length
    && local.bookmarks.length <= (local.serverBookmarkCount ?? -1)
    ? new Set(local.editedBookmarkPositions) : null;
  const serverBookmarksNewer = editedBookmarks !== null || isServerCollectionNewer(
    syncMeta.bookmarksRev,
    localBookmarksRev(local),
    syncMeta.bookmarkCount,
    prevBmCount,
    local.bookmarks.length,
  );
  // A known set of edits can merge over the server even when our edit clock is newer.
  const editedAnnotations = local.annotationsDirty && local.editedAnnotationCfis?.length
    && local.annotations.length <= (local.serverAnnotationCount ?? -1)
    ? new Set(local.editedAnnotationCfis) : null;
  const serverAnnotationsNewer = editedAnnotations !== null || isServerCollectionNewer(
    syncMeta.annotationsRev,
    localAnnotationsRev(local),
    syncMeta.annotationCount,
    prevAnnCount,
    local.annotations.length,
  );

  let bookmarks = [...local.bookmarks];
  let annotations = [...local.annotations];
  let deletedBookmarkPositions = [...deletedBmPositions];
  let deletedAnnotationCfis = [...deletedAnnCfis];
  let bookmarksPushFailed = false;
  let annotationsPushFailed = false;
  let position = local.position;
  let progress = local.progress || 0;
  let fb2Href = local.fb2Href ?? null;
  let fraction = local.fraction != null && Number.isFinite(Number(local.fraction))
    ? normalizeReadingFraction(Number(local.fraction))
    : progressToFraction(progress);
  progress = fractionToProgress(fraction);

  if (serverBookmarksNewer) {
    const serverPositions = new Set(serverBookmarks.map((bm) => bm.position));
    // Prefer tracked edits. Older dirty snapshots can lack individual keys.
    const localPending = local.bookmarksDirty
      ? (editedBookmarks ? bookmarks.filter(item => editedBookmarks.has(item.position)) : bookmarks)
      : localCollectionHasUnpushedChanges(local.bookmarksChangedAt, local.serverBookmarksRev)
        ? bookmarks.filter((bm) => bm.position && !serverPositions.has(bm.position))
        : [];
    const pushed = await pushLocalBookmarks(
      config,
      bookId,
      localPending,
      deletedBmPositions,
      serverBookmarks,
    );
    const pushedByPosition = local.bookmarksDirty
      ? new Map(pushed.bookmarks.filter((bm) => bm.position).map((bm) => [bm.position, bm]))
      : null;
    const kept = serverBookmarks
      .filter((bm) => !deletedBmPositions.has(bm.position))
      .map((bm) => {
        const localBm = pushedByPosition?.get(bm.position);
        return {
          id: localBm?.id ?? bm.id,
          position: bm.position,
          title: localBm ? localBm.title : bm.title,
          createdAt: localBm?.createdAt ?? bm.createdAt,
        };
      });
    const extras = pushed.bookmarks.filter((bm) => (
      bm.position
      && !deletedBmPositions.has(bm.position)
      && !serverPositions.has(bm.position)
    ));
    bookmarks = [...kept, ...extras];
    deletedBookmarkPositions = pushed.deletedPositions;
    bookmarksPushFailed = pushed.hadFailures;
  } else {
    const pushed = await pushLocalBookmarks(
      config,
      bookId,
      bookmarks,
      deletedBmPositions,
      serverBookmarks,
    );
    bookmarks = pushed.bookmarks;
    deletedBookmarkPositions = pushed.deletedPositions;
    bookmarksPushFailed = pushed.hadFailures;
  }

  if (serverAnnotationsNewer) {
    const serverCfis = new Set(serverAnnotations.map((ann) => ann.cfi));
    const localPending = local.annotationsDirty
      ? (editedAnnotations ? annotations.filter(item => editedAnnotations.has(item.cfi)) : annotations)
      : localCollectionHasUnpushedChanges(local.annotationsChangedAt, local.serverAnnotationsRev)
        ? annotations.filter((ann) => ann.cfi && !serverCfis.has(ann.cfi))
        : [];
    const pushed = await pushLocalAnnotations(
      config,
      bookId,
      localPending,
      deletedAnnCfis,
      serverAnnotations,
    );
    const pushedByCfi = local.annotationsDirty
      ? new Map(pushed.annotations.filter((ann) => ann.cfi).map((ann) => [ann.cfi, ann]))
      : null;
    const kept = serverAnnotations
      .filter((ann) => !deletedAnnCfis.has(ann.cfi))
      .map((ann) => {
        const localAnn = pushedByCfi?.get(ann.cfi);
        return {
          id: localAnn?.id ?? ann.id,
          cfi: ann.cfi,
          text: localAnn?.text ?? ann.text,
          note: localAnn ? localAnn.note : ann.note,
          color: localAnn ? localAnn.color : ann.color,
          createdAt: localAnn?.createdAt ?? ann.createdAt,
        };
      });
    const extras = pushed.annotations.filter((ann) => (
      ann.cfi
      && !deletedAnnCfis.has(ann.cfi)
      && !serverCfis.has(ann.cfi)
    ));
    annotations = [...kept, ...extras];
    deletedAnnotationCfis = pushed.deletedCfis;
    annotationsPushFailed = pushed.hadFailures;
  } else {
    const pushed = await pushLocalAnnotations(
      config,
      bookId,
      annotations,
      deletedAnnCfis,
      serverAnnotations,
    );
    annotations = pushed.annotations;
    deletedAnnotationCfis = pushed.deletedCfis;
    annotationsPushFailed = pushed.hadFailures;
  }

  // После push локальных закладок/заметок meta до push устаревает (часто EPOCH).
  // Иначе badges считают localChangedAt > serverRev вечно.
  let bookmarksRevStored = syncMeta.bookmarksRev;
  let annotationsRevStored = syncMeta.annotationsRev;
  let bookmarkCountStored = serverBookmarksNewer
    ? Math.max(syncMeta.bookmarkCount, bookmarks.length)
    : bookmarks.length;
  let annotationCountStored = serverAnnotationsNewer
    ? Math.max(syncMeta.annotationCount, annotations.length)
    : annotations.length;
  if ((!serverBookmarksNewer && !bookmarksPushFailed) || (!serverAnnotationsNewer && !annotationsPushFailed)) {
    const refreshed = await fetchReaderBookSyncMeta(config, bookId).catch((e) => {
      if (isAuthError(e)) throw e;
      return null;
    });
    if (refreshed) {
      if (!serverBookmarksNewer && !bookmarksPushFailed) {
        bookmarksRevStored = refreshed.bookmarksRev || bookmarksRevStored;
        bookmarkCountStored = refreshed.bookmarkCount;
      }
      if (!serverAnnotationsNewer && !annotationsPushFailed) {
        annotationsRevStored = refreshed.annotationsRev || annotationsRevStored;
        annotationCountStored = refreshed.annotationCount;
      }
    } else {
      if (!serverBookmarksNewer && !bookmarksPushFailed) {
        bookmarksRevStored = localBookmarksRev({ ...local, bookmarksChangedAt: local.bookmarksChangedAt });
      }
      if (!serverAnnotationsNewer && !annotationsPushFailed) {
        annotationsRevStored = localAnnotationsRev({ ...local, annotationsChangedAt: local.annotationsChangedAt });
      }
    }
  }
  // Failed pushes: keep local changedAt so the next sync retries,
  // including when the server collection was newer and a local-only push failed.
  if (bookmarksPushFailed) bookmarksRevStored = localBookmarksRev(local);
  if (annotationsPushFailed) annotationsRevStored = localAnnotationsRev(local);

  const serverProgress = serverPos.progress || 0;
  const serverPosUpdatedAt = serverPos.updatedAt || syncMeta.positionUpdatedAt || null;
  const serverFrac = serverPos.fraction != null && Number.isFinite(Number(serverPos.fraction))
    ? normalizeReadingFraction(Number(serverPos.fraction))
    : progressToFraction(serverProgress);
  // A deferred-prompt snapshot keeps the same updatedAt fallback as the normal position
  // path: older servers may omit updatedAt from the position payload but have it in sync meta.
  const serverPosForSnapshot = serverPos.updatedAt
    ? serverPos
    : { ...serverPos, updatedAt: serverPosUpdatedAt };

  if (options?.skipPosition || !positionFetchOk) {
    const fresh = readOfflineReaderData(bookId);
    const collections = keepInFlightCollectionEdits(local, fresh, {
      bookmarks,
      annotations,
      deletedBookmarkPositions,
      deletedAnnotationCfis,
      bookmarksChangedAt: bookmarksRevStored,
      annotationsChangedAt: annotationsRevStored,
    }, {
      bookmarks: bookmarksPushFailed,
      annotations: annotationsPushFailed,
    });
    const promptChanged = promptStateChangedInFlight(local, fresh);
    const pendingPromptSnapshot =
      positionFetchOk
      && !promptChanged
      && Boolean(fresh.pendingCrossDevicePrompt)
      && !isDismissedServerSnapshot(fresh, serverPos)
      && (serverPos.revision ?? 0) !== (fresh.serverRevision ?? 0)
        ? writeServerSnapshotForDeferredPrompt(fresh, serverPosForSnapshot)
        : null;
    writeOfflineReaderData(bookId, {
      ...fresh,
      ...collections,
      ...(pendingPromptSnapshot
        ? {
            ...deferredPromptSnapshotFields(pendingPromptSnapshot),
            serverRevision: serverPos.revision ?? 0,
          }
        : {}),
      // Always stamp real server rev — do not mark unsynced in-flight edits as synced.
      serverBookmarksRev: bookmarksRevStored,
      serverAnnotationsRev: annotationsRevStored,
      serverBookmarkCount: bookmarkCountStored,
      serverAnnotationCount: annotationCountStored,
      ...(positionFetchOk && !pendingPromptSnapshot && !promptChanged
        ? {
            serverPositionUpdatedAt: serverPosUpdatedAt,
            serverPositionProgress: serverProgress,
            serverPositionFraction: serverFrac,
          }
        : {}),
      positionVersion: 4,
    });
    return;
  }

  local = recoverEmptyServerPosition(local, serverPosForSnapshot);
  const baseRevision = local.baseRevision ?? 0;
  const serverRevision = serverPos.revision ?? 0;
  const dismissedSnapshot = isDismissedServerSnapshot(local, serverPos);
  const waitingForPrompt = Boolean(local.pendingCrossDevicePrompt) && !dismissedSnapshot;
  const revisionConflict =
    Boolean(local.positionDirty)
    && serverRevision !== baseRevision
    && positionsDiffer(local, serverPos);
  // Same rule as finalizeReadingPositionSync: a deferred prompt must keep
  // local coordinates until the user answers — after-close sync must not pull.
  const deferPendingPrompt =
    waitingForPrompt
    && !(local.positionDirty && localHasMeaningfulPosition(local));
  const useServerPosition =
    !deferPendingPrompt
    && (
      (
        !local.positionDirty
        && local.dismissedServerRevision !== serverRevision
        && serverRevision > baseRevision
      )
      || (
        Boolean(local.positionDirty)
        && serverRevision !== baseRevision
        && !positionsDiffer(local, serverPos)
      )
    );

  let sectionIndex = local.sectionIndex ?? null;
  let textOffset = local.textOffset ?? null;
  let textQuote = local.textQuote ?? null;
  let textSectionLength = local.textSectionLength ?? null;
  let sectionPageFraction = local.sectionPageFraction ?? null;
  let paginatorPage = local.paginatorPage ?? null;
  let paginatorPages = local.paginatorPages ?? null;
  let layoutModeStored = local.layoutMode ?? null;

  let serverPosUpdatedAtStored = serverPosUpdatedAt;
  let serverProgressStored = serverProgress;
  let serverFractionStored = serverFrac;
  let serverRevisionStored = serverRevision;
  let serverSectionIndexStored = serverPos.sectionIndex ?? null;
  let serverTextOffsetStored = serverPos.textOffset ?? null;
  let serverTextQuoteStored = serverPos.textQuote ?? null;
  let serverTextSectionLengthStored = serverPos.textSectionLength ?? null;
  let baseRevisionStored = baseRevision;
  let positionDirtyStored = Boolean(local.positionDirty);
  let dismissedServerRevisionStored = local.dismissedServerRevision ?? null;
  let conflictSnapshot: OfflineReaderData | null =
    revisionConflict && !dismissedSnapshot
      ? writeServerSnapshotForDeferredPrompt(local, serverPosForSnapshot)
      : null;

  if (useServerPosition) {
    position = serverPos.position || null;
    if (serverPos.fraction != null && Number.isFinite(Number(serverPos.fraction))) {
      fraction = normalizeReadingFraction(Number(serverPos.fraction));
      progress = fractionToProgress(fraction);
    } else {
      progress = serverPos.progress || 0;
      fraction = progressToFraction(progress);
    }
    fb2Href = serverPos.fb2Href ? String(serverPos.fb2Href) : null;
    sectionIndex =
      serverPos.sectionIndex != null && Number.isFinite(Number(serverPos.sectionIndex))
        ? Number(serverPos.sectionIndex)
        : null;
    textOffset =
      serverPos.textOffset != null && Number.isFinite(Number(serverPos.textOffset))
        ? Number(serverPos.textOffset)
        : null;
    textQuote = typeof serverPos.textQuote === 'string' ? serverPos.textQuote : null;
    textSectionLength =
      serverPos.textSectionLength != null && Number.isFinite(Number(serverPos.textSectionLength))
        ? Number(serverPos.textSectionLength)
        : null;
    sectionPageFraction =
      serverPos.sectionPageFraction != null && Number.isFinite(Number(serverPos.sectionPageFraction))
        ? Number(serverPos.sectionPageFraction)
        : null;
    paginatorPage =
      serverPos.paginatorPage != null && Number.isFinite(Number(serverPos.paginatorPage))
        ? Number(serverPos.paginatorPage)
        : null;
    paginatorPages =
      serverPos.paginatorPages != null && Number.isFinite(Number(serverPos.paginatorPages))
        ? Number(serverPos.paginatorPages)
        : null;
    layoutModeStored = serverPos.layoutMode ? String(serverPos.layoutMode) : null;
    serverFractionStored = fraction;
    serverRevisionStored = serverRevision;
    serverSectionIndexStored = sectionIndex;
    serverTextOffsetStored = textOffset;
    serverTextQuoteStored = textQuote;
    serverTextSectionLengthStored = textSectionLength;
    baseRevisionStored = serverRevision;
    positionDirtyStored = false;
    dismissedServerRevisionStored = null;
  } else if (
    !waitingForPrompt
    && !options?.neverPushPosition
    && local.positionDirty
    && !revisionConflict
    && (progress < 99 || activity?.shouldPushReadState !== false)
  ) {
    try {
      const pushResult = await pushReadingPositionWithRecovery(config, bookId, local, baseRevision);
      const pushedFrac = localFractionFromData(local);
      serverPosUpdatedAtStored = pushResult.updatedAt || new Date().toISOString();
      serverProgressStored = fractionToProgress(pushedFrac);
      serverFractionStored = pushedFrac;
      serverRevisionStored = pushResult.revision;
      serverSectionIndexStored = sectionIndex;
      serverTextOffsetStored = textOffset;
      serverTextQuoteStored = textQuote;
      serverTextSectionLengthStored = textSectionLength;
      baseRevisionStored = pushResult.revision;
      positionDirtyStored = false;
      dismissedServerRevisionStored = null;
    } catch (error) {
      if (isReadingPositionConflictError(error)) {
        if (!isDismissedServerSnapshot(local, error.current)) {
          conflictSnapshot = writeServerSnapshotForDeferredPrompt(local, error.current);
          serverRevisionStored = error.current.revision ?? serverRevisionStored;
        }
      } else if (isAuthError(error)) {
        throw error;
      }
      /* keep local */
    }
  }

  const fresh = readOfflineReaderData(bookId);
  const collections = keepInFlightCollectionEdits(local, fresh, {
    bookmarks,
    annotations,
    deletedBookmarkPositions,
    deletedAnnotationCfis,
    bookmarksChangedAt: bookmarksRevStored,
    annotationsChangedAt: annotationsRevStored,
  }, {
    bookmarks: bookmarksPushFailed,
    annotations: annotationsPushFailed,
  });
  if (promptStateChangedInFlight(local, fresh)) {
    /* The user accepted/declined the live prompt (or a new prompt arrived) after this sync
       captured `local`. That in-reader resolution is newer than the deferred snapshot we
       computed from `local`; keep its coordinates, CAS revisions and dismissal fields. */
    writeOfflineReaderData(bookId, {
      ...fresh,
      ...collections,
      serverBookmarksRev: bookmarksRevStored,
      serverAnnotationsRev: annotationsRevStored,
      serverBookmarkCount: bookmarkCountStored,
      serverAnnotationCount: annotationCountStored,
      positionVersion: 4,
    });
    return;
  }
  const deferredPromptSnapshot = conflictSnapshot
    ?? (
      waitingForPrompt && serverRevision !== (local.serverRevision ?? 0)
        ? writeServerSnapshotForDeferredPrompt(local, serverPosForSnapshot)
        : null
    );

  writeOfflineReaderData(
    bookId,
    applyNewerLocalPositionIfNeeded(bookId, {
      ...fresh,
      position,
      progress,
      fraction,
      fb2Href,
      sectionIndex,
      textOffset,
      textQuote,
      textSectionLength,
      sectionPageFraction,
      paginatorPage,
      paginatorPages,
      layoutMode: layoutModeStored,
      ...collections,
      positionChangedAt: useServerPosition
        ? serverPosUpdatedAtStored || local.positionChangedAt
        : local.positionChangedAt,
      serverBookmarksRev: bookmarksRevStored,
      serverAnnotationsRev: annotationsRevStored,
      serverPositionUpdatedAt: serverPosUpdatedAtStored,
      serverBookmarkCount: bookmarkCountStored,
      serverAnnotationCount: annotationCountStored,
      serverPositionProgress: serverProgressStored,
      serverPositionFraction: serverFractionStored,
      serverSectionIndex: serverSectionIndexStored,
      serverTextOffset: serverTextOffsetStored,
      serverTextQuote: serverTextQuoteStored,
      serverTextSectionLength: serverTextSectionLengthStored,
      positionVersion: 4,
      serverRevision: serverRevisionStored,
      baseRevision: baseRevisionStored,
      positionDirty: positionDirtyStored,
      dismissedServerRevision: dismissedServerRevisionStored,
      dismissedServerSessionId: dismissedServerRevisionStored === null ? null : (local.dismissedServerSessionId ?? null),
      pendingCrossDevicePrompt: deferredPromptSnapshot
        ? true
        : (dismissedSnapshot ? false : Boolean(local.pendingCrossDevicePrompt)),
      ...(deferredPromptSnapshot ? deferredPromptSnapshotFields(deferredPromptSnapshot) : {}),
    }, local),
  );
}

export async function syncAllOfflineReaders(
  config: ServerConfig,
  bookIds: string[],
  activity?: {
    shouldPushReadingHistory: boolean;
    shouldPushReadState: boolean;
  },
): Promise<void> {
  for (const bookId of bookIds) {
    try {
      await syncOfflineReaderForBook(config, bookId, activity);
    } catch (e) {
      if (isAuthError(e)) throw e;
      /* next book */
    }
  }
}

export async function syncDownloadedBooksOnline(
  config: ServerConfig,
  bookIds: string[],
): Promise<void> {
  if (bookIds.length === 0) return;
  const activityState = readReaderActivitySync();
  const activityMeta = await fetchReaderActivitySyncMeta(config);
  if (activityMeta) applyServerActivitySyncMeta(activityMeta);
  const activityOpts = buildSyncActivityOptions(activityState, activityMeta);
  await syncAllOfflineReaders(config, bookIds, activityOpts);
}

export { applyServerPositionToLocal };
