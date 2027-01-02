/**
 * Локальная БД: Capacitor SQLite на Android, IndexedDB в dev-браузере.
 * Версионированные миграции + импорт из legacy localStorage.
 */
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite';
import { get, set, del, keys } from 'idb-keyval';
import { isNativeApp } from './platform';
import type { Book, ReadingProgress, Bookmark, Highlight, Shelf } from '../types';

const DB_NAME = 'inpx_reader';
const META_KEY = 'inpx_db_meta';
const IDB_PREFIX = 'inpx_idb_';

export const LOCAL_DB_VERSION = 3;

interface DbMeta {
  version: number;
  migratedFromLocalStorage: boolean;
}

let sqliteConn: SQLiteDBConnection | null = null;
let useIndexedDb = false;
let initPromise: Promise<void> | null = null;
let syncQueueIdSeq = 0;
let syncConflictIdSeq = 0;
let favoriteWriteChain: Promise<void> = Promise.resolve();

async function openSqlite(): Promise<SQLiteDBConnection | null> {
  if (!isNativeApp()) return null;
  try {
    const sqlite = new SQLiteConnection(CapacitorSQLite);
    // A page reload (account switch, error boundary) keeps the native plugin and its open
    // connection while this fresh page knows none: createConnection failed with «already exists»
    // and the app silently ran on the IndexedDB fallback until a restart. With an empty JS
    // registry this closes the stale native connections.
    await sqlite.checkConnectionsConsistency().catch(() => undefined);
    const isConn = (await sqlite.isConnection(DB_NAME, false)).result ?? false;
    const db = isConn
      ? await sqlite.retrieveConnection(DB_NAME, false)
      : await sqlite.createConnection(DB_NAME, false, 'no-encryption', LOCAL_DB_VERSION, false);
    await db.open();
    return db;
  } catch (err) {
    // @capacitor-community/sqlite ^7.x targets Capacitor 7; fallback keeps dev/browser working.
    console.warn('[localDb] SQLite open failed, using IndexedDB fallback:', err);
    return null;
  }
}

/**
 * Set while switching accounts (`src/lib/accounts.ts`): the old account's in-memory state must not
 * write back into the DB between the personal-data swap and the page reload.
 */
let writesFrozen = false;

export function freezeLocalWrites(): void {
  writesFrozen = true;
}

export function unfreezeLocalWrites(): void {
  writesFrozen = false;
}

async function execSql(sql: string, values: unknown[] = []): Promise<void> {
  if (writesFrozen) return;
  if (sqliteConn) {
    await sqliteConn.run(sql, values);
  }
}

async function guardedSet(key: string, value: unknown): Promise<void> {
  if (!writesFrozen) await set(key, value);
}

async function guardedDel(key: string): Promise<void> {
  if (!writesFrozen) await del(key);
}

async function querySql<T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T[]> {
  if (sqliteConn) {
    const res = await sqliteConn.query(sql, values);
    return (res.values ?? []) as T[];
  }
  return [];
}

async function idbGet<T>(table: string, id: string): Promise<T | null> {
  return (await get(`${IDB_PREFIX}${table}:${id}`)) ?? null;
}

async function idbSet(table: string, id: string, value: unknown): Promise<void> {
  await guardedSet(`${IDB_PREFIX}${table}:${id}`, value);
}

async function idbDelete(table: string, id: string): Promise<void> {
  await guardedDel(`${IDB_PREFIX}${table}:${id}`);
}

async function idbGetAll<T>(table: string): Promise<T[]> {
  const allKeys = await keys();
  const prefix = `${IDB_PREFIX}${table}:`;
  const out: T[] = [];
  for (const k of allKeys) {
    if (typeof k === 'string' && k.startsWith(prefix)) {
      const v = await get(k);
      if (v != null) out.push(v as T);
    }
  }
  return out;
}

async function createSchema(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY NOT NULL,
      json TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS progress (
      book_id TEXT PRIMARY KEY NOT NULL,
      json TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS bookmarks (
      id TEXT PRIMARY KEY NOT NULL,
      json TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS highlights (
      id TEXT PRIMARY KEY NOT NULL,
      json TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS shelves (
      id TEXT PRIMARY KEY NOT NULL,
      json TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS favorites_authors (
      name TEXT PRIMARY KEY NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS favorites_series (
      name TEXT PRIMARY KEY NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sync_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      op_type TEXT NOT NULL,
      book_id TEXT,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS reader_data (
      book_id TEXT PRIMARY KEY NOT NULL,
      json TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sync_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL,
      conflict_type TEXT NOT NULL,
      local_json TEXT NOT NULL,
      server_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
  ];

  if (sqliteConn) {
    for (const sql of statements) {
      await sqliteConn.execute(sql);
    }
  }
}

async function runSchemaMigrations(meta: DbMeta): Promise<DbMeta> {
  let version = meta.version || 0;
  if (version < 1) version = 1;
  if (version < 2) version = 2;
  if (version < 3) version = 3;
  if (version < LOCAL_DB_VERSION) version = LOCAL_DB_VERSION;
  const next = { ...meta, version };
  if (next.version !== meta.version) await setMeta(next);
  return next;
}

async function recoverCorruptedDb(): Promise<void> {
  if (sqliteConn) {
    try {
      await sqliteConn.close();
    } catch { /* */ }
    sqliteConn = null;
  }
  useIndexedDb = true;
  await createSchema();
}

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function getMeta(): Promise<DbMeta> {
  if (sqliteConn) {
    const rows = await querySql<{ value: string }>(
      'SELECT value FROM app_meta WHERE key = ?',
      ['db_meta'],
    );
    if (rows[0]?.value) return JSON.parse(rows[0].value) as DbMeta;
  } else {
    const stored = await get(`${IDB_PREFIX}meta:db_meta`);
    if (stored) return stored as DbMeta;
  }
  return { version: 0, migratedFromLocalStorage: false };
}

async function setMeta(meta: DbMeta): Promise<void> {
  const json = JSON.stringify(meta);
  if (sqliteConn) {
    await execSql(
      'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)',
      ['db_meta', json],
    );
  } else {
    await set(`${IDB_PREFIX}meta:db_meta`, meta);
  }
}

async function migrateFromLocalStorage(): Promise<void> {
  const meta = await getMeta();
  if (meta.migratedFromLocalStorage) return;

  const books = readJsonStorage<Book[]>('inpx_downloaded_books_v2', []);
  const progress = readJsonStorage<ReadingProgress[]>('inpx_progress_list_v2', []);
  const bookmarks = readJsonStorage<Bookmark[]>('inpx_bookmarks_v2', []);
  const highlights = readJsonStorage<Highlight[]>('inpx_highlights_v2', []);
  const shelves = readJsonStorage<Shelf[]>('inpx_shelves_v2', []);
  const favAuthors = readJsonStorage<string[]>('inpx_favorite_authors_v2', []);
  const favSeries = readJsonStorage<string[]>('inpx_favorite_series_v2', []);

  for (const b of books) await upsertBook(b);
  for (const p of progress) await upsertProgress(p);
  for (const bm of bookmarks) await upsertBookmark(bm);
  for (const h of highlights) await upsertHighlight(h);
  for (const s of shelves) await upsertShelf(s);
  for (const name of favAuthors) await addFavoriteAuthor(name);
  for (const name of favSeries) await addFavoriteSeries(name);

  await setMeta({ version: LOCAL_DB_VERSION, migratedFromLocalStorage: true });
}

const READER_LS_PREFIX = 'inpx_offline_reader_';

async function migrateReaderDataFromLocalStorage(): Promise<void> {
  if (typeof localStorage === 'undefined') return;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(READER_LS_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    const bookId = key.slice(READER_LS_PREFIX.length);
    const raw = localStorage.getItem(key);
    if (!bookId || !raw) continue;
    /* An existing reader_data row may be newer (host bookmarks/annotations sync, position push,
       delete panel writes) than a leftover iframe snapshot. Keep both sources for hydrate's
       timestamp-aware merge instead of overwriting the DB row with the stale LS snapshot. */
    if ((await getReaderDataJson(bookId)) != null) continue;
    await upsertReaderData(bookId, raw);
    localStorage.removeItem(key);
  }
}

export async function upsertReaderData(bookId: string, json: string): Promise<void> {
  if (sqliteConn) {
    await execSql('INSERT OR REPLACE INTO reader_data (book_id, json) VALUES (?, ?)', [bookId, json]);
  } else {
    await idbSet('reader_data', bookId, json);
  }
}

export async function getReaderDataJson(bookId: string): Promise<string | null> {
  if (sqliteConn) {
    const rows = await querySql<{ json: string }>(
      'SELECT json FROM reader_data WHERE book_id = ?',
      [bookId],
    );
    return rows[0]?.json ?? null;
  }
  return (await idbGet<string>('reader_data', bookId)) ?? null;
}

// ── App settings (key-value in app_meta) ──

export async function getAppSetting(key: string): Promise<string | null> {
  if (sqliteConn) {
    const rows = await querySql<{ value: string }>(
      'SELECT value FROM app_meta WHERE key = ?',
      [key],
    );
    return rows[0]?.value ?? null;
  }
  return (await get(`${IDB_PREFIX}app_setting:${key}`)) ?? null;
}

export async function setAppSetting(key: string, value: string): Promise<void> {
  if (sqliteConn) {
    await execSql('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)', [key, value]);
  } else {
    await guardedSet(`${IDB_PREFIX}app_setting:${key}`, value);
  }
}

export async function deleteAppSetting(key: string): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM app_meta WHERE key = ?', [key]);
  } else {
    await guardedDel(`${IDB_PREFIX}app_setting:${key}`);
  }
}

export async function getAllAppSettingKeys(): Promise<string[]> {
  if (sqliteConn) {
    const rows = await querySql<{ key: string }>('SELECT key FROM app_meta WHERE key != ?', ['db_meta']);
    return rows.map((r) => r.key);
  }
  const allKeys = await keys();
  const prefix = `${IDB_PREFIX}app_setting:`;
  return allKeys
    .filter((k): k is string => typeof k === 'string' && k.startsWith(prefix))
    .map((k) => k.slice(prefix.length));
}

export async function deleteReaderData(bookId: string): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM reader_data WHERE book_id = ?', [bookId]);
  } else {
    await idbDelete('reader_data', bookId);
  }
}

export async function getAllReaderDataEntries(): Promise<Array<{ bookId: string; json: string }>> {
  if (sqliteConn) {
    const rows = await querySql<{ book_id: string; json: string }>('SELECT book_id, json FROM reader_data');
    return rows.map((r) => ({ bookId: r.book_id, json: r.json }));
  }
  const allKeys = await keys();
  const prefix = `${IDB_PREFIX}reader_data:`;
  const out: Array<{ bookId: string; json: string }> = [];
  for (const k of allKeys) {
    if (typeof k === 'string' && k.startsWith(prefix)) {
      const bookId = k.slice(prefix.length);
      const json = await get(k);
      if (typeof json === 'string') out.push({ bookId, json });
    }
  }
  return out;
}

export async function initLocalDb(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      sqliteConn = await openSqlite();
      useIndexedDb = !sqliteConn;
      if (useIndexedDb && isNativeApp()) {
        console.warn('[localDb] Running on native Android with IndexedDB fallback (SQLite unavailable)');
      }
      await createSchema();
      let meta = await getMeta();
      meta = await runSchemaMigrations(meta);
      await purgeLegacyPositionConflicts();
      await migrateFromLocalStorage();
      await migrateReaderDataFromLocalStorage();
      try {
        await getAllBooks();
      } catch {
        await recoverCorruptedDb();
        await migrateFromLocalStorage();
        await migrateReaderDataFromLocalStorage();
      }
    } catch (err) {
      // Деструктивное восстановление — только при реальном признаке коррупции
      // (БД не открылась или probe-запрос не проходит). Сбой миграции/миграционного
      // шага — не повод затирать данные: пробрасываем ошибку, boot повторится.
      let probeOk = false;
      if (sqliteConn) {
        try {
          await getAllBooks();
          probeOk = true;
        } catch {
          probeOk = false;
        }
      }
      if (!sqliteConn || !probeOk) {
        await recoverCorruptedDb();
        await migrateFromLocalStorage();
        await migrateReaderDataFromLocalStorage();
      } else {
        console.warn('[localDb] init step failed, existing data kept:', err);
        throw err;
      }
    }
  })();
  // A transient migration/step failure must not poison every retry until the process restarts.
  initPromise.catch(() => {
    initPromise = null;
  });
  return initPromise;
}

export function isUsingIndexedDbFallback(): boolean {
  return useIndexedDb;
}

// ── Books ──

export async function getAllBooks(): Promise<Book[]> {
  if (sqliteConn) {
    const rows = await querySql<{ json: string }>('SELECT json FROM books');
    return rows.map((r) => JSON.parse(r.json) as Book);
  }
  return idbGetAll<Book>('books');
}

export async function upsertBook(book: Book): Promise<void> {
  const json = JSON.stringify(book);
  persistedLibrary?.books.set(book.id, json);
  if (sqliteConn) {
    await execSql('INSERT OR REPLACE INTO books (id, json) VALUES (?, ?)', [book.id, json]);
  } else {
    await idbSet('books', book.id, book);
  }
}

export async function deleteBook(id: string): Promise<void> {
  persistedLibrary?.books.delete(id);
  if (sqliteConn) {
    await execSql('DELETE FROM books WHERE id = ?', [id]);
  } else {
    await idbDelete('books', id);
  }
}

// ── Progress ──

export async function getAllProgress(): Promise<ReadingProgress[]> {
  if (sqliteConn) {
    const rows = await querySql<{ json: string }>('SELECT json FROM progress');
    return rows.map((r) => JSON.parse(r.json) as ReadingProgress);
  }
  return idbGetAll<ReadingProgress>('progress');
}

export async function upsertProgress(p: ReadingProgress): Promise<void> {
  const json = JSON.stringify(p);
  if (sqliteConn) {
    await execSql('INSERT OR REPLACE INTO progress (book_id, json) VALUES (?, ?)', [p.bookId, json]);
  } else {
    await idbSet('progress', p.bookId, p);
  }
}

export async function deleteProgress(bookId: string): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM progress WHERE book_id = ?', [bookId]);
  } else {
    await idbDelete('progress', bookId);
  }
}

// ── Bookmarks / Highlights / Shelves ──

export async function getAllBookmarks(): Promise<Bookmark[]> {
  if (sqliteConn) {
    const rows = await querySql<{ json: string }>('SELECT json FROM bookmarks');
    return rows.map((r) => JSON.parse(r.json) as Bookmark);
  }
  return idbGetAll<Bookmark>('bookmarks');
}

export async function upsertBookmark(bm: Bookmark): Promise<void> {
  const json = JSON.stringify(bm);
  if (sqliteConn) {
    await execSql('INSERT OR REPLACE INTO bookmarks (id, json) VALUES (?, ?)', [bm.id, json]);
  } else {
    await idbSet('bookmarks', bm.id, bm);
  }
}

export async function deleteBookmark(id: string): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM bookmarks WHERE id = ?', [id]);
  } else {
    await idbDelete('bookmarks', id);
  }
}

export async function getAllHighlights(): Promise<Highlight[]> {
  if (sqliteConn) {
    const rows = await querySql<{ json: string }>('SELECT json FROM highlights');
    return rows.map((r) => JSON.parse(r.json) as Highlight);
  }
  return idbGetAll<Highlight>('highlights');
}

export async function upsertHighlight(h: Highlight): Promise<void> {
  const json = JSON.stringify(h);
  if (sqliteConn) {
    await execSql('INSERT OR REPLACE INTO highlights (id, json) VALUES (?, ?)', [h.id, json]);
  } else {
    await idbSet('highlights', h.id, h);
  }
}

export async function deleteHighlight(id: string): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM highlights WHERE id = ?', [id]);
  } else {
    await idbDelete('highlights', id);
  }
}

export async function getAllShelves(): Promise<Shelf[]> {
  if (sqliteConn) {
    const rows = await querySql<{ json: string }>('SELECT json FROM shelves');
    return rows.map((r) => JSON.parse(r.json) as Shelf);
  }
  return idbGetAll<Shelf>('shelves');
}

export async function upsertShelf(s: Shelf): Promise<void> {
  const json = JSON.stringify(s);
  if (sqliteConn) {
    await execSql('INSERT OR REPLACE INTO shelves (id, json) VALUES (?, ?)', [s.id, json]);
  } else {
    await idbSet('shelves', s.id, s);
  }
}

export async function deleteShelf(id: string): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM shelves WHERE id = ?', [id]);
  } else {
    await idbDelete('shelves', id);
  }
}

// ── Favorites ──

function replaceFavoritesInSqlite(statements: Array<{ statement: string; values: unknown[] }>): Promise<void> {
  const next = favoriteWriteChain.then(async () => {
    if (writesFrozen || !sqliteConn) return;
    await sqliteConn.executeSet(statements, true);
  });
  favoriteWriteChain = next.catch(() => undefined);
  return next;
}

export async function getFavoriteAuthors(): Promise<string[]> {
  if (sqliteConn) {
    const rows = await querySql<{ name: string }>('SELECT name FROM favorites_authors');
    return rows.map((r) => r.name);
  }
  return (await get(`${IDB_PREFIX}lists:fav_authors`)) ?? [];
}

export async function setFavoriteAuthors(names: string[]): Promise<void> {
  if (sqliteConn) {
    await replaceFavoritesInSqlite([
      { statement: 'DELETE FROM favorites_authors', values: [] },
      ...names.map((name) => ({
        statement: 'INSERT OR IGNORE INTO favorites_authors (name) VALUES (?)',
        values: [name],
      })),
    ]);
  } else {
    await guardedSet(`${IDB_PREFIX}lists:fav_authors`, names);
  }
}

async function addFavoriteAuthor(name: string): Promise<void> {
  if (sqliteConn) {
    await execSql('INSERT OR IGNORE INTO favorites_authors (name) VALUES (?)', [name]);
  } else {
    const cur: string[] = (await get(`${IDB_PREFIX}lists:fav_authors`)) ?? [];
    if (!cur.includes(name)) await guardedSet(`${IDB_PREFIX}lists:fav_authors`, [...cur, name]);
  }
}

export async function getFavoriteSeries(): Promise<string[]> {
  if (sqliteConn) {
    const rows = await querySql<{ name: string }>('SELECT name FROM favorites_series');
    return rows.map((r) => r.name);
  }
  return (await get(`${IDB_PREFIX}lists:fav_series`)) ?? [];
}

export async function setFavoriteSeries(names: string[]): Promise<void> {
  if (sqliteConn) {
    await replaceFavoritesInSqlite([
      { statement: 'DELETE FROM favorites_series', values: [] },
      ...names.map((name) => ({
        statement: 'INSERT OR IGNORE INTO favorites_series (name) VALUES (?)',
        values: [name],
      })),
    ]);
  } else {
    await guardedSet(`${IDB_PREFIX}lists:fav_series`, names);
  }
}

async function addFavoriteSeries(name: string): Promise<void> {
  if (sqliteConn) {
    await execSql('INSERT OR IGNORE INTO favorites_series (name) VALUES (?)', [name]);
  } else {
    const cur: string[] = (await get(`${IDB_PREFIX}lists:fav_series`)) ?? [];
    if (!cur.includes(name)) await guardedSet(`${IDB_PREFIX}lists:fav_series`, [...cur, name]);
  }
}

// ── Sync queue ──

export interface SyncQueueItem {
  id: number;
  opType: string;
  bookId: string | null;
  payload: string;
  createdAt: number;
  attempts: number;
}

export async function enqueueSyncOp(
  opType: string,
  bookId: string | null,
  payload: Record<string, unknown>,
): Promise<void> {
  const json = JSON.stringify(payload);
  const now = Date.now();
  if (sqliteConn) {
    await execSql(
      'INSERT INTO sync_queue (op_type, book_id, payload, created_at, attempts) VALUES (?, ?, ?, ?, 0)',
      [opType, bookId, json, now],
    );
  } else {
    // Date.now() alone collides when two ops enqueue in the same ms.
    const id = now * 1000 + (syncQueueIdSeq++ % 1000);
    await idbSet('sync_queue', String(id), {
      id,
      opType,
      bookId,
      payload: json,
      createdAt: now,
      attempts: 0,
    });
  }
}

export async function getPendingSyncOps(): Promise<SyncQueueItem[]> {
  if (sqliteConn) {
    const rows = await querySql<{
      id: number;
      op_type: string;
      book_id: string | null;
      payload: string;
      created_at: number;
      attempts: number;
      // id ASC: две операции в одну миллисекунду должны идти в порядке вставки.
    }>('SELECT * FROM sync_queue ORDER BY created_at ASC, id ASC');
    return rows.map((r) => ({
      id: r.id,
      opType: r.op_type,
      bookId: r.book_id,
      payload: r.payload,
      createdAt: r.created_at,
      attempts: r.attempts,
    }));
  }
  const items = await idbGetAll<SyncQueueItem>('sync_queue');
  return items.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
}

export async function getPendingSyncCount(): Promise<number> {
  const ops = await getPendingSyncOps();
  return ops.length;
}

export async function removeSyncOp(id: number): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM sync_queue WHERE id = ?', [id]);
  } else {
    await idbDelete('sync_queue', String(id));
  }
}

export async function rekeySyncOpBookId(id: number, bookId: string): Promise<void> {
  if (sqliteConn) {
    await execSql('UPDATE sync_queue SET book_id = ? WHERE id = ?', [bookId, id]);
    return;
  }
  const item = await idbGet<SyncQueueItem>('sync_queue', String(id));
  if (item) await idbSet('sync_queue', String(id), { ...item, bookId });
}

export async function incrementSyncOpAttempts(id: number): Promise<void> {
  if (sqliteConn) {
    await execSql('UPDATE sync_queue SET attempts = attempts + 1 WHERE id = ?', [id]);
  } else {
    const item = await idbGet<SyncQueueItem>('sync_queue', String(id));
    if (item) {
      await idbSet('sync_queue', String(id), { ...item, attempts: item.attempts + 1 });
    }
  }
}

export async function getFailedSyncOps(minAttempts = 3): Promise<SyncQueueItem[]> {
  const ops = await getPendingSyncOps();
  return ops.filter((o) => o.attempts >= minAttempts);
}

export interface SyncConflictRecord {
  id: number;
  bookId: string;
  conflictType: string;
  localJson: string;
  serverJson: string;
  createdAt: number;
}

export async function listSyncConflicts(): Promise<SyncConflictRecord[]> {
  if (sqliteConn) {
    const rows = await querySql<{
      id: number;
      book_id: string;
      conflict_type: string;
      local_json: string;
      server_json: string;
      created_at: number;
    }>('SELECT * FROM sync_conflicts ORDER BY created_at DESC');
    return rows.map((r) => ({
      id: r.id,
      bookId: r.book_id,
      conflictType: r.conflict_type,
      localJson: r.local_json,
      serverJson: r.server_json,
      createdAt: r.created_at,
    }));
  }
  return idbGetAll<SyncConflictRecord>('sync_conflicts');
}

export async function addSyncConflict(
  bookId: string,
  conflictType: string,
  localPayload: Record<string, unknown>,
  serverPayload: Record<string, unknown>,
): Promise<void> {
  const now = Date.now();
  const localJson = JSON.stringify(localPayload);
  const serverJson = JSON.stringify(serverPayload);
  if (sqliteConn) {
    await execSql(
      'INSERT INTO sync_conflicts (book_id, conflict_type, local_json, server_json, created_at) VALUES (?, ?, ?, ?, ?)',
      [bookId, conflictType, localJson, serverJson, now],
    );
  } else {
    // Date.now() коллидирует при двух конфликтах в одну миллисекунду — как в sync_queue.
    const id = now * 1000 + (syncConflictIdSeq++ % 1000);
    await idbSet('sync_conflicts', String(id), {
      id,
      bookId,
      conflictType,
      localJson,
      serverJson,
      createdAt: now,
    });
  }
}

export async function removeSyncConflict(id: number): Promise<void> {
  if (sqliteConn) {
    await execSql('DELETE FROM sync_conflicts WHERE id = ?', [id]);
  } else {
    await idbDelete('sync_conflicts', String(id));
  }
}

/** One-time cleanup of legacy position conflicts from the pre-revision sync UI. */
export async function purgeLegacyPositionConflicts(): Promise<void> {
  if (sqliteConn) {
    await execSql("DELETE FROM sync_conflicts WHERE conflict_type = 'position'");
    return;
  }
  const all = await idbGetAll<{ id: number; conflictType: string }>('sync_conflicts');
  await Promise.all(
    all
      .filter((row) => row.conflictType === 'position')
      .map((row) => idbDelete('sync_conflicts', String(row.id))),
  );
}

/** Persist full library snapshot (replace missing rows — books deleted in UI must leave DB). */
let persistLibraryChain: Promise<void> = Promise.resolve();

/**
 * What the last `persistLibrarySnapshot` left in the tables (id → JSON). The next call writes
 * only the rows that differ: the old «read five tables, upsert every row» pass was one bridge
 * call per row on every change of the library (hundreds for a few hundred books).
 * null = unknown (first call after start, account swap) → one full pass.
 */
interface PersistedLibrary {
  books: Map<string, string>;
  progress: Map<string, string>;
  bookmarks: Map<string, string>;
  highlights: Map<string, string>;
  shelves: Map<string, string>;
}
let persistedLibrary: PersistedLibrary | null = null;

async function syncLibraryTable<T>(
  prev: Map<string, string>,
  rows: T[],
  idOf: (row: T) => string,
  upsert: (row: T) => Promise<void>,
  remove: (id: string) => Promise<void>,
  keepMissing?: (id: string) => boolean,
): Promise<Map<string, string>> {
  const next = new Map<string, string>();
  for (const row of rows) {
    const id = idOf(row);
    const json = JSON.stringify(row);
    next.set(id, json);
    if (prev.get(id) !== json) await upsert(row);
  }
  for (const id of prev.keys()) {
    if (next.has(id)) continue;
    if (keepMissing?.(id)) continue;
    await remove(id);
  }
  return next;
}

export async function persistLibrarySnapshot(data: {
  books: Book[];
  progress: ReadingProgress[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  shelves: Shelf[];
}): Promise<void> {
  const run = async () => {
    let prev = persistedLibrary;
    if (!prev) {
      const [existingBooks, existingProgress, existingBookmarks, existingHighlights, existingShelves] =
        await Promise.all([
          getAllBooks(),
          getAllProgress(),
          getAllBookmarks(),
          getAllHighlights(),
          getAllShelves(),
        ]);
      const toMap = <T,>(rows: T[], idOf: (row: T) => string) =>
        new Map(rows.map((row) => [idOf(row), JSON.stringify(row)] as [string, string]));
      prev = {
        books: toMap(existingBooks, (b) => b.id),
        progress: toMap(existingProgress, (p) => p.bookId),
        bookmarks: toMap(existingBookmarks, (bm) => bm.id),
        highlights: toMap(existingHighlights, (h) => h.id),
        shelves: toMap(existingShelves, (sh) => sh.id),
      };
    }
    // A failed write leaves the map unknown: the next call compares with the tables again.
    persistedLibrary = null;
    // local:* пишется отдельно (папка/ZIP) и может не успеть попасть в React-снимок.
    const isLocalOnly = (id: string) => String(id).startsWith('local:');
    // Imported copies enter through React. Only folder/ZIP rows are written independently.
    const keepFolderBook = (id: string) => isLocalOnly(id) && !id.startsWith('local:import:');
    const next: PersistedLibrary = {
      books: await syncLibraryTable(prev.books, data.books, (b) => b.id, upsertBook, deleteBook, keepFolderBook),
      progress: await syncLibraryTable(prev.progress, data.progress, (p) => p.bookId, upsertProgress, deleteProgress, isLocalOnly),
      bookmarks: await syncLibraryTable(prev.bookmarks, data.bookmarks, (bm) => bm.id, upsertBookmark, deleteBookmark),
      highlights: await syncLibraryTable(prev.highlights, data.highlights, (h) => h.id, upsertHighlight, deleteHighlight),
      shelves: await syncLibraryTable(prev.shelves, data.shelves, (sh) => sh.id, upsertShelf, deleteShelf),
    };
    // Rows kept although missing from the snapshot (local:*) stay known.
    for (const [id, json] of prev.books) if (!next.books.has(id) && keepFolderBook(id)) next.books.set(id, json);
    for (const [id, json] of prev.progress) if (!next.progress.has(id) && isLocalOnly(id)) next.progress.set(id, json);
    if (!writesFrozen) persistedLibrary = next;
  };

  const next = persistLibraryChain.then(run, run);
  persistLibraryChain = next.catch(() => {});
  await next;
}

export async function loadLibrarySnapshot(): Promise<{
  books: Book[];
  progress: ReadingProgress[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  shelves: Shelf[];
  favoriteAuthors: string[];
  favoriteSeries: string[];
}> {
  const [books, progress, bookmarks, highlights, shelves, favoriteAuthors, favoriteSeries] =
    await Promise.all([
      getAllBooks(),
      getAllProgress(),
      getAllBookmarks(),
      getAllHighlights(),
      getAllShelves(),
      getFavoriteAuthors(),
      getFavoriteSeries(),
    ]);
  return { books, progress, bookmarks, highlights, shelves, favoriteAuthors, favoriteSeries };
}

// ── Per-account personal data (quick account switching) ──

/** Tables that belong to one account; `books` (downloaded files) is shared by everyone on the device. */
const PERSONAL_TABLES = [
  'progress',
  'bookmarks',
  'highlights',
  'shelves',
  'favorites_authors',
  'favorites_series',
  'sync_queue',
  'reader_data',
  'sync_conflicts',
] as const;

/** app_meta keys of one account (sync revisions, search history, home «Новинки» mode). */
const PERSONAL_APP_META_KEYS = ['reader_activity_sync', 'search_history', 'home_recent'];

const PERSONAL_IDB_PREFIXES = [
  ...PERSONAL_TABLES.map((table) => `${IDB_PREFIX}${table}:`),
  `${IDB_PREFIX}lists:fav_`,
  ...PERSONAL_APP_META_KEYS.map((key) => `${IDB_PREFIX}app_setting:${key}`),
];

export interface PersonalDataSnapshot {
  version: 1;
  /** SQLite: table → rows (`app_meta` holds only the personal keys). */
  sqlite?: Record<string, Array<Record<string, unknown>>>;
  /** IndexedDB fallback: raw key → value. */
  idb?: Record<string, unknown>;
}

function isPersonalIdbKey(key: unknown): key is string {
  return typeof key === 'string' && PERSONAL_IDB_PREFIXES.some((prefix) => key.startsWith(prefix));
}

const metaKeyPlaceholders = PERSONAL_APP_META_KEYS.map(() => '?').join(', ');

export async function exportPersonalData(): Promise<PersonalDataSnapshot> {
  await initLocalDb();
  await favoriteWriteChain;
  if (sqliteConn) {
    const out: Record<string, Array<Record<string, unknown>>> = {};
    for (const table of PERSONAL_TABLES) {
      out[table] = await querySql(`SELECT * FROM ${table}`);
    }
    out.app_meta = await querySql(`SELECT key, value FROM app_meta WHERE key IN (${metaKeyPlaceholders})`, PERSONAL_APP_META_KEYS);
    return { version: 1, sqlite: out };
  }
  const idb: Record<string, unknown> = {};
  for (const key of await keys()) {
    if (isPersonalIdbKey(key)) idb[key] = await get(key);
  }
  return { version: 1, idb };
}

/** Wipes the personal tables (ignores the write freeze — used only by the account swap). */
export async function clearPersonalData(): Promise<void> {
  await initLocalDb();
  persistedLibrary = null;
  if (sqliteConn) {
    const set = PERSONAL_TABLES.map((table) => ({ statement: `DELETE FROM ${table}`, values: [] as unknown[] }));
    set.push({ statement: `DELETE FROM app_meta WHERE key IN (${metaKeyPlaceholders})`, values: PERSONAL_APP_META_KEYS });
    await sqliteConn.executeSet(set, true);
    return;
  }
  for (const key of await keys()) {
    if (isPersonalIdbKey(key)) await del(key);
  }
}

export async function importPersonalData(snapshot: PersonalDataSnapshot | null | undefined): Promise<void> {
  if (!snapshot) return;
  await initLocalDb();
  persistedLibrary = null;
  if (sqliteConn && snapshot.sqlite) {
    const allowed = new Set<string>([...PERSONAL_TABLES, 'app_meta']);
    const statements: Array<{ statement: string; values: unknown[] }> = [];
    for (const [table, rows] of Object.entries(snapshot.sqlite)) {
      if (!allowed.has(table)) continue;
      for (const row of rows) {
        const columns = Object.keys(row).filter((c) => /^[a-z_]+$/.test(c));
        if (!columns.length) continue;
        if (table === 'app_meta' && !PERSONAL_APP_META_KEYS.includes(String(row.key))) continue;
        statements.push({
          statement: `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          values: columns.map((c) => row[c]),
        });
      }
    }
    for (let i = 0; i < statements.length; i += 500) {
      await sqliteConn.executeSet(statements.slice(i, i + 500), true);
    }
    return;
  }
  if (!sqliteConn && snapshot.idb) {
    for (const [key, value] of Object.entries(snapshot.idb)) {
      if (isPersonalIdbKey(key)) await set(key, value);
    }
  }
}

/** Сброс состояния БД — только для vitest. */
export async function __resetLocalDbForTests(): Promise<void> {
  initPromise = null;
  sqliteConn = null;
  useIndexedDb = false;
  writesFrozen = false;
  favoriteWriteChain = Promise.resolve();
  persistedLibrary = null;
  persistLibraryChain = Promise.resolve();
  try {
    const allKeys = await keys();
    for (const k of allKeys) {
      if (typeof k === 'string' && k.startsWith(IDB_PREFIX)) {
        await del(k);
      }
    }
  } catch {
    /* indexedDB недоступен (node без DOM) */
  }
}
