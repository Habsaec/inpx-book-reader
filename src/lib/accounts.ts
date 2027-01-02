/**
 * Quick account switching (one e-reader shared by a family, each with a server account).
 *
 * - Saved accounts: non-secret list in localStorage, secrets in the Android Keystore per account.
 * - Downloaded books (the `books` table, files, covers) are shared by everyone on the device.
 * - Personal data (positions, bookmarks, notes, shelves, favorites, sync queue, reader data,
 *   a few settings) belongs to one account: the current account's set lives in the regular
 *   tables, every other account's set is a snapshot in IndexedDB. A switch snapshots the
 *   current set, restores the target's and reloads the app.
 * - `inpx_personal_owner` names the account that owns the live set. Sync never pushes it
 *   under another account (`isPersonalDataOwner`), and logging in as somebody else swaps
 *   the sets first (`ensurePersonalDataOwner`).
 */
import { get, set, del } from 'idb-keyval';
import type { ServerConfig } from '../types';
import { normalizeBaseUrl } from './inpxClient';
import {
  clearPersonalData,
  exportPersonalData,
  freezeLocalWrites,
  importPersonalData,
  initLocalDb,
  isUsingIndexedDbFallback,
  unfreezeLocalWrites,
  type PersonalDataSnapshot,
} from './localDb';
import { flushOfflineReaderStore } from './offlineReaderStore';
import { isNativeApp } from './platform';
import {
  activateAccountCredentials,
  deleteAccountCredentials,
  loadAccountCredentials,
  saveAccountCredentials,
} from './secureServerConfig';
import { t } from '../i18n';

export interface SavedAccount {
  /** `username@server` (lower-cased username, server URL at login). */
  key: string;
  username: string;
  url: string;
  autoSwitch?: boolean;
  localSsid?: string;
  localUrl?: string;
  alternateUrls?: string[];
  lastUsedAt: number;
}

const ACCOUNTS_KEY = 'inpx_accounts_v1';
const OWNER_KEY = 'inpx_personal_owner';
const SNAPSHOT_PREFIX = 'inpx_account_snapshot:';

/** localStorage keys that belong to one account (shelf id map, browse history, account prefs). */
const PERSONAL_LS_KEYS = [
  'inpx-shelf-server-ids',
  'inpx_recent_browse_v1',
  'inpx_download_format',
  'inpx_home_layout',
  'inpx_home_layout_pending',
];

const LEGACY_READER_LS_PREFIX = 'inpx_offline_reader_';

/** Transient iframe snapshots must not leak across accounts (reader_data itself is in the DB snapshot). */
export function clearLegacyReaderLocalStorageSnapshots(): void {
  if (typeof localStorage === 'undefined') return;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(LEGACY_READER_LS_PREFIX)) keys.push(key);
  }
  for (const key of keys) localStorage.removeItem(key);
}

interface StoredSnapshot extends PersonalDataSnapshot {
  localStorage?: Record<string, string>;
}

type AccountIdentity = Pick<ServerConfig, 'username'>
  & Partial<Pick<ServerConfig, 'url' | 'localUrl' | 'alternateUrls'>>;

function usernameKeyFor(config: Pick<ServerConfig, 'username'>): string {
  return String(config.username || '').trim().toLowerCase();
}

/**
 * Stable server identity for personal data. Configured LAN / alternate addresses survive active
 * URL auto-switching; the current URL is only a fallback. Same username on another server gets
 * another owner/snapshot instead of mixing personal data.
 */
function serverIdentityFor(config: Partial<Pick<ServerConfig, 'url' | 'localUrl' | 'alternateUrls'>>): string {
  const configured = [config.localUrl, ...(config.alternateUrls || [])]
    .map((url) => normalizeBaseUrl(String(url || '')))
    .filter(Boolean);
  if (configured.length) return [...new Set(configured)].sort().join(',');
  return normalizeBaseUrl(String(config.url || ''));
}

/** Owner of the personal data: username @ stable server identity (not the active LAN/remote URL). */
export function personalOwnerFor(config: AccountIdentity): string {
  const username = usernameKeyFor(config);
  if (!username) return '';
  const server = serverIdentityFor(config);
  return server ? `${username}@${server}` : username;
}

export function accountKeyFor(config: Pick<ServerConfig, 'username' | 'url' | 'localUrl'>): string {
  const server = normalizeBaseUrl(config.localUrl || config.url) || normalizeBaseUrl(config.url);
  const username = usernameKeyFor(config);
  return server ? `${username}@${server}` : username;
}

/** Old builds stored only the username in `inpx_personal_owner`; adopt it only for its own server. */
function legacyOwnerMatches(owner: string, config: AccountIdentity): boolean {
  const username = usernameKeyFor(config);
  if (!username || owner !== username) return false;
  const me = personalOwnerFor(config);
  if (!me || me === owner) return true;
  const saved = listSavedAccounts().filter((a) => usernameKeyFor(a) === username);
  return saved.length === 1 && personalOwnerFor(saved[0]) === me;
}

export function bindLegacyPersonalOwner(stored: AccountIdentity): void {
  const owner = getPersonalOwner();
  if (!owner || owner !== usernameKeyFor(stored) || !stored.url) return;
  if (listSavedAccounts().some(a => usernameKeyFor(a) === owner)) return;
  setPersonalOwner(personalOwnerFor(stored));
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function listSavedAccounts(): SavedAccount[] {
  const list = readJson<SavedAccount[]>(ACCOUNTS_KEY, []);
  return Array.isArray(list) ? list.filter((a) => a && a.key && a.username) : [];
}

function writeSavedAccounts(list: SavedAccount[]): boolean {
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event('inpx-accounts'));
  return true;
}

export function getPersonalOwner(): string {
  try {
    return localStorage.getItem(OWNER_KEY) || '';
  } catch {
    return '';
  }
}

function setPersonalOwner(owner: string): void {
  try {
    localStorage.setItem(OWNER_KEY, owner);
  } catch {
    /* storage unavailable */
  }
}

/**
 * True when the live personal data may be synced under `config`. An unclaimed set (first run,
 * upgrade from a single-account build) is adopted by whoever connects first.
 */
export function isPersonalDataOwner(config: AccountIdentity): boolean {
  const owner = getPersonalOwner();
  const me = personalOwnerFor(config);
  if (!owner || !me || owner === me) return true;
  if (legacyOwnerMatches(owner, config)) return true;
  // Changing the LAN/alternate list while connected keeps the live account.
  return Boolean(config.url) && listSavedAccounts().some((a) =>
    personalOwnerFor(a) === owner && usernameKeyFor(a) === usernameKeyFor(config)
    && normalizeBaseUrl(a.url) === normalizeBaseUrl(config.url || ''));

}

/** Remembers a connected account (list + Keystore secrets) for the switcher. */
export async function rememberAccount(config: ServerConfig): Promise<void> {
  const owner = personalOwnerFor(config);
  if (!owner || !config.url) return;
  if (!config.deviceToken && !config.password) return;
  const ownsLive = isPersonalDataOwner(config);
  const key = accountKeyFor(config);
  await saveAccountCredentials(key, config);
  const entry: SavedAccount = {
    key,
    username: String(config.username || '').trim(),
    url: normalizeBaseUrl(config.url),
    autoSwitch: config.autoSwitch,
    localSsid: config.localSsid,
    localUrl: config.localUrl,
    alternateUrls: config.alternateUrls,
    lastUsedAt: Date.now(),
  };
  // Editing LAN aliases changes the credential key, but keeps the same login at the primary URL.
  const others = listSavedAccounts().filter((a) => a.key !== key);
  const obsolete = others.filter((a) =>
    normalizeBaseUrl(a.url) === entry.url && usernameKeyFor(a) === usernameKeyFor(entry));
  if (!writeSavedAccounts([entry, ...others.filter((a) => !obsolete.includes(a))])) return;
  if (ownsLive) setPersonalOwner(owner);
  for (const previous of obsolete) {
    await deleteAccountCredentials(previous.key).catch(() => undefined);
  }
}

/** Forgets a saved account: its secrets and its personal-data snapshot (not the current one's data). */
export async function forgetSavedAccount(account: SavedAccount): Promise<void> {
  writeSavedAccounts(listSavedAccounts().filter((a) => a.key !== account.key));
  await deleteAccountCredentials(account.key).catch(() => undefined);
  const currentOwner = getPersonalOwner();
  const snapshotOwner = personalOwnerFor(account);
  const snapshotKeys = new Set([snapshotOwner, accountKeyFor(account)].filter(Boolean));
  for (const key of snapshotKeys) {
    if (key !== currentOwner) await del(`${SNAPSHOT_PREFIX}${key}`).catch(() => undefined);
  }
  const legacyOwner = usernameKeyFor(account);
  const stillUsed = listSavedAccounts().some((a) => usernameKeyFor(a) === legacyOwner);
  if (!stillUsed && legacyOwner && legacyOwner !== currentOwner) {
    await del(`${SNAPSHOT_PREFIX}${legacyOwner}`).catch(() => undefined);
  }
}

export async function forgetAccountForConfig(config: ServerConfig): Promise<void> {
  const key = accountKeyFor(config);
  const account = listSavedAccounts().find((a) => a.key === key);
  if (account) await forgetSavedAccount(account);
}

/**
 * Moves the live personal data into the snapshot of `fromOwner` and loads `toOwner`'s snapshot.
 * Local writes stay frozen until the caller commits (reloads the app) or rolls back on failure.
 */
interface PersonalDataSwap {
  restoreLocalStorage: () => void;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}

async function swapPersonalData(fromOwner: string, toOwner: string, targetConfig: ServerConfig): Promise<PersonalDataSwap> {
  await initLocalDb();
  // On the IndexedDB fallback the live set is not the one in SQLite: a swap would store the
  // wrong data as `fromOwner` and drop `toOwner`'s SQLite snapshot without importing it.
  if (isNativeApp() && isUsingIndexedDbFallback()) {
    throw new Error(t('accounts.theAppDatabaseIsUnavailable'));
  }
  await flushOfflineReaderStore();
  freezeLocalWrites();
  const sourceSnapshotKey = fromOwner ? `${SNAPSHOT_PREFIX}${fromOwner}` : '';
  let targetSnapshotKey = `${SNAPSHOT_PREFIX}${toOwner}`;
  let current: PersonalDataSnapshot | null = null;
  let sourceWritten = false;
  let liveDataTouched = false;
  try {
    current = await exportPersonalData();
    const localPart: Record<string, string> = {};
    for (const key of PERSONAL_LS_KEYS) {
      const value = localStorage.getItem(key);
      if (value != null) localPart[key] = value;
    }
    let target = ((await get(targetSnapshotKey)) ?? null) as StoredSnapshot | null;
    // Older builds stored one snapshot per username. Never guess between two servers.
    const legacy = usernameKeyFor(targetConfig);
    const candidates = listSavedAccounts().filter(a => usernameKeyFor(a) === legacy);
    if (!target && legacy && legacy !== fromOwner && !fromOwner.startsWith(legacy + '@')
        && candidates.length === 1 && personalOwnerFor(candidates[0]) === toOwner) {
      targetSnapshotKey = SNAPSHOT_PREFIX + legacy;
      target = (await get(targetSnapshotKey)) ?? null;
    }
    const applyPreferences = (values: Record<string, string>, owner: string) => {
      for (const key of PERSONAL_LS_KEYS) localStorage.removeItem(key);
      for (const key of PERSONAL_LS_KEYS) {
        if (typeof values[key] === 'string') localStorage.setItem(key, values[key]);
      }
      if (owner) localStorage.setItem(OWNER_KEY, owner);
      else localStorage.removeItem(OWNER_KEY);
    };
    // Detect quota errors before touching the live DB or activating the new credentials.
    // Restore synchronously so no old-account timer observes the target settings.
    const previousOwner = getPersonalOwner();
    try {
      applyPreferences(target?.localStorage ?? {}, toOwner);
    } finally {
      applyPreferences(localPart, previousOwner);
    }
    if (sourceSnapshotKey) {
      await set(sourceSnapshotKey, { ...current, localStorage: localPart } satisfies StoredSnapshot);
      sourceWritten = true;
    }
    liveDataTouched = true;
    await clearPersonalData();
    await importPersonalData(target);
    let done = false;
    return {
      // localStorage last and synchronously right before the reload: no timer of the old state runs in between.
      restoreLocalStorage: () => {
        clearLegacyReaderLocalStorageSnapshots();
        applyPreferences(target?.localStorage ?? {}, toOwner);
      },
      commit: async () => {
        if (done) return;
        done = true;
        // Keep the target snapshot until activation succeeds.
        await del(targetSnapshotKey);
      },
      rollback: async () => {
        if (done) return;
        done = true;
        try {
          await clearPersonalData();
          await importPersonalData(current);
          if (sourceWritten) await del(sourceSnapshotKey).catch(() => undefined);
        } finally {
          unfreezeLocalWrites();
          await flushOfflineReaderStore().catch(() => undefined);
        }
      },
    };
  } catch (err) {
    let restored = false;
    try {
      if (liveDataTouched && current) {
        await clearPersonalData();
        await importPersonalData(current);
        restored = true;
      }
    } catch {
      /* keep the source snapshot below for recovery */
    } finally {
      unfreezeLocalWrites();
    }
    if (sourceWritten && restored) await del(sourceSnapshotKey).catch(() => undefined);
    throw err;
  }
}

function reloadApp(): void {
  window.location.reload();
}

async function activateSwapAndReload(swap: PersonalDataSwap | null, config: ServerConfig): Promise<void> {
  try {
    await activateAccountCredentials(config);
  } catch (err) {
    await swap?.rollback().catch(() => undefined);
    throw err;
  }
  if (swap) {
    await swap.commit().catch(() => undefined);
    swap.restoreLocalStorage();
  }
  reloadApp();
}

/**
 * Switches to a saved account: snapshot → restore → its credentials become active → reload.
 * Throws when the account's secrets are gone (re-login needed).
 */
export async function switchToAccount(account: SavedAccount, current: ServerConfig): Promise<void> {
  const creds = await loadAccountCredentials(account.key);
  if (!creds || (!creds.deviceToken && !creds.password)) {
    throw new Error(t('accounts.theSignInDataOf'));
  }
  const target: ServerConfig = {
    url: account.url,
    username: account.username,
    password: creds.password,
    deviceToken: creds.deviceToken,
    deviceTokenId: creds.deviceTokenId,
    connectionStatus: 'testing',
    autoSwitch: account.autoSwitch,
    localSsid: account.localSsid,
    localUrl: account.localUrl,
    alternateUrls: account.alternateUrls,
  };
  const storedOwner = getPersonalOwner();
  const currentOwner = legacyOwnerMatches(storedOwner, current)
    ? personalOwnerFor(current)
    : storedOwner || personalOwnerFor(current);
  const toOwner = personalOwnerFor(target);
  writeSavedAccounts(listSavedAccounts().map((a) => (a.key === account.key ? { ...a, lastUsedAt: Date.now() } : a)));
  const swap = currentOwner === toOwner ? null : await swapPersonalData(currentOwner, toOwner, target);
  await activateSwapAndReload(swap, target);
}

/**
 * Safety net for «Выйти» → login as somebody else (login form / QR): before anything syncs,
 * the live personal data of the previous owner is swapped out. Returns true when the app reloads.
 */
export async function ensurePersonalDataOwner(config: ServerConfig): Promise<boolean> {
  const me = personalOwnerFor(config);
  const owner = getPersonalOwner();
  if (!me) return false;
  if (!owner) {
    setPersonalOwner(me);
    return false;
  }
  if (owner === me) return false;
  if (isPersonalDataOwner(config)) {
    setPersonalOwner(me);
    return false;
  }
  const swap = await swapPersonalData(owner, me, config);
  await activateSwapAndReload(swap, config);
  return true;
}
