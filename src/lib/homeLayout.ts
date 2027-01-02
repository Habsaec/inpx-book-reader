import React from 'react';
import { t } from '../i18n';

/**
 * Home layout of the account — shared with the web «Профиль → Вид → Главная страница»
 * (`/api/preferences.homeLayout`): `order` lists every section, `hidden` the switched-off ones.
 * `recent` («Недавно читали») exists only in the app; the web keeps its place in `order`.
 * `collections` = pinned collections (Каталог → Подборки, server 2.13+).
 * Cached in localStorage so the home renders in the right order offline and before the profile loads.
 */
export const HOME_SECTION_IDS = ['continue', 'recent', 'novinki', 'recommended', 'following', 'shelves', 'collections'] as const;
export type HomeSectionId = (typeof HOME_SECTION_IDS)[number];

export const HOME_SECTION_LABELS: Record<HomeSectionId, string> = {
  continue: t('common.continueReading'),
  recent: t('common.recentlyRead'),
  novinki: t('common.newBooks'),
  recommended: t('common.recommendations'),
  following: t('common.newFromFavorites'),
  shelves: t('homeLayout.pinnedShelves'),
  collections: t('homeLayout.pinnedCollections'),
};

export interface HomeLayout {
  order: HomeSectionId[];
  hidden: HomeSectionId[];
  /** Pinned shelves inside «Закреплённые полки»: `shelf:<id>` / `smart:<id>`; unlisted ones follow. */
  shelfOrder: string[];
  /** Collection slugs in the user's order (Каталог → Подборки and «Закреплённые подборки»); unlisted ones follow. */
  collectionOrder: string[];
}

const STORAGE_KEY = 'inpx_home_layout';
const PENDING_STORAGE_KEY = 'inpx_home_layout_pending';
const KNOWN = new Set<string>(HOME_SECTION_IDS);

function idList(value: unknown): HomeSectionId[] {
  if (!Array.isArray(value)) return [];
  const out: HomeSectionId[] = [];
  for (const item of value) {
    const id = String(item || '');
    if (KNOWN.has(id) && !out.includes(id as HomeSectionId)) out.push(id as HomeSectionId);
  }
  return out;
}

const SHELF_KEY_RE = /^(shelf|smart):\d{1,12}$/;

function shelfKeyList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const key = String(item || '').trim();
    if (SHELF_KEY_RE.test(key) && !out.includes(key)) out.push(key);
    if (out.length >= 100) break;
  }
  return out;
}

const COLLECTION_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function collectionSlugList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const slug = String(item || '').trim().toLowerCase();
    if (COLLECTION_SLUG_RE.test(slug) && !out.includes(slug)) out.push(slug);
    if (out.length >= 100) break;
  }
  return out;
}

/** Same rules as the server's `normalizeHomeLayout` (missing sections return to their default place). */
export function normalizeHomeLayout(raw: unknown): HomeLayout {
  const input = (raw && typeof raw === 'object' ? raw : {}) as {
    order?: unknown; hidden?: unknown; shelfOrder?: unknown; collectionOrder?: unknown;
  };
  const order = idList(input.order);
  HOME_SECTION_IDS.forEach((id, index) => {
    if (order.includes(id)) return;
    const before = HOME_SECTION_IDS.slice(0, index).reverse().find((prev) => order.includes(prev));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
  return {
    order,
    hidden: idList(input.hidden),
    shelfOrder: shelfKeyList(input.shelfOrder),
    collectionOrder: collectionSlugList(input.collectionOrder),
  };
}

function readStored(): HomeLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeHomeLayout(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeHomeLayout(null);
  }
}

let value = readStored();
const listeners = new Set<() => void>();

export function getHomeLayout(): HomeLayout {
  return value;
}

export function setHomeLayout(next: unknown): void {
  const normalized = normalizeHomeLayout(next);
  if (JSON.stringify(normalized) === JSON.stringify(value)) return;
  value = normalized;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    /* storage unavailable — keep the in-memory value */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useHomeLayout(): HomeLayout {
  return React.useSyncExternalStore(subscribe, () => value, () => value);
}

export function sameHomeLayout(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeHomeLayout(a)) === JSON.stringify(normalizeHomeLayout(b));
}

function readPendingMap(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(PENDING_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function writePendingMap(map: Record<string, unknown>): void {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(PENDING_STORAGE_KEY);
    else localStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable — keep the in-memory layout */
  }
}

/** Unpushed local home-layout edit of an account (`username@server`), if any. */
export function getPendingHomeLayout(account: string): HomeLayout | null {
  if (!account) return null;
  const map = readPendingMap();
  if (!Object.prototype.hasOwnProperty.call(map, account)) return null;
  return normalizeHomeLayout(map[account]);
}

export function setPendingHomeLayout(account: string, layout: unknown): void {
  if (!account) return;
  const map = readPendingMap();
  map[account] = normalizeHomeLayout(layout);
  writePendingMap(map);
}

/** Clears the pending edit; with `expected`, only when it is still the same layout. */
export function clearPendingHomeLayout(account: string, expected?: unknown): boolean {
  if (!account) return false;
  const map = readPendingMap();
  if (!Object.prototype.hasOwnProperty.call(map, account)) return false;
  if (expected !== undefined && !sameHomeLayout(map[account], expected)) return false;
  delete map[account];
  writePendingMap(map);
  return true;
}

export function isHomeSectionVisible(layout: HomeLayout, id: HomeSectionId): boolean {
  return !layout.hidden.includes(id);
}

export function toggleHomeSection(layout: HomeLayout, id: HomeSectionId, visible: boolean): HomeLayout {
  const hidden = layout.hidden.filter((item) => item !== id);
  return { ...layout, order: layout.order.slice(), hidden: visible ? hidden : [...hidden, id] };
}

export function moveHomeSection(layout: HomeLayout, id: HomeSectionId, direction: 'up' | 'down'): HomeLayout {
  const order = layout.order.slice();
  const pos = order.indexOf(id);
  const target = direction === 'up' ? pos - 1 : pos + 1;
  if (pos < 0 || target < 0 || target >= order.length) return layout;
  [order[pos], order[target]] = [order[target], order[pos]];
  return { ...layout, order, hidden: layout.hidden.slice() };
}

export function shelfOrderKey(shelf: { id: number | string; kind?: 'shelf' | 'smart' }): string {
  return `${shelf.kind === 'smart' ? 'smart' : 'shelf'}:${shelf.id}`;
}

/** Shelves in the account order (server `orderShelves`): listed keys first, the rest as given. */
export function orderShelves<T extends { key: string }>(shelves: T[], shelfOrder: string[]): T[] {
  const rank = new Map(shelfOrder.map((key, i) => [key, i]));
  return shelves
    .map((shelf, i) => ({ shelf, i, r: rank.get(shelf.key) ?? Infinity }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.shelf);
}

/** Collections in the account order (server `orderCollections`): listed slugs first, the rest as given. */
export function orderCollections<T extends { slug: string }>(collections: T[], collectionOrder: string[]): T[] {
  const rank = new Map(collectionOrder.map((slug, i) => [slug, i]));
  return collections
    .map((c, i) => ({ c, i, r: rank.get(c.slug) ?? Infinity }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
}

/**
 * Drag in the shelves list (server `reorderShelfGroup`): `groupKeys` is all shelves in the new
 * order (one mixed list), or the new order of one kind — then the other kind keeps its slots.
 */
export function reorderShelfGroup(layout: HomeLayout, allKeys: string[], groupKeys: string[]): HomeLayout {
  if (groupKeys.length === allKeys.length && allKeys.every((key) => groupKeys.includes(key))) {
    return { ...layout, shelfOrder: groupKeys.slice() };
  }
  const kind = groupKeys[0]?.split(':')[0];
  const slots = allKeys.filter((key) => key.split(':')[0] === kind);
  if (!kind || groupKeys.length !== slots.length || !slots.every((key) => groupKeys.includes(key))) return layout;
  let next = 0;
  return { ...layout, shelfOrder: allKeys.map((key) => (key.split(':')[0] === kind ? groupKeys[next++] : key)) };
}
