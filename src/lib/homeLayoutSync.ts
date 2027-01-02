import { personalOwnerFor as accountKeyFor } from './accounts';
import type { ServerConfig } from '../types';
import { saveUserPreferences } from './inpxClient';
import {
  clearPendingHomeLayout,
  getHomeLayout,
  getPendingHomeLayout,
  normalizeHomeLayout,
  sameHomeLayout,
  setHomeLayout,
  setPendingHomeLayout,
  type HomeLayout,
} from './homeLayout';

export type SaveHomeLayoutStatus = 'synced' | 'queued' | 'failed' | 'superseded';

export interface SaveHomeLayoutResult {
  status: SaveHomeLayoutStatus;
  layout: HomeLayout;
}

type LayoutConfig = Pick<ServerConfig, 'username' | 'url' | 'localUrl'>;

export function getPendingHomeLayoutFor(config: LayoutConfig): HomeLayout | null {
  return getPendingHomeLayout(accountKeyFor(config));
}

/**
 * Applies a Home-layout edit locally, marks it pending for this account, and pushes it when
 * online. A failed push keeps the local edit pending for the next reconnect/refresh.
 */
export async function saveHomeLayoutChange(
  config: ServerConfig,
  next: unknown,
  canSync: boolean,
): Promise<SaveHomeLayoutResult> {
  const layout = normalizeHomeLayout(next);
  const account = accountKeyFor(config);
  setPendingHomeLayout(account, layout);
  if (!sameHomeLayout(getHomeLayout(), layout)) setHomeLayout(layout);
  if (!canSync) return { status: 'queued', layout };
  try {
    const prefs = await saveUserPreferences(config, { homeLayout: layout });
    const stillCurrent = clearPendingHomeLayout(account, layout);
    const serverLayout = prefs?.homeLayout !== undefined ? normalizeHomeLayout(prefs.homeLayout) : layout;
    if (stillCurrent && sameHomeLayout(getHomeLayout(), layout)) {
      if (!sameHomeLayout(getHomeLayout(), serverLayout)) setHomeLayout(serverLayout);
    }
    return { status: stillCurrent ? 'synced' : 'superseded', layout: stillCurrent ? serverLayout : layout };
  } catch {
    const pending = getPendingHomeLayout(account);
    if (pending && sameHomeLayout(pending, layout)) return { status: 'failed', layout };
    return { status: 'superseded', layout };
  }
}

/**
 * Pushes this account's pending Home layout before a profile refresh applies the server value.
 * Works only with the account's own pending entry; failures keep it for the next retry.
 */
export async function pushPendingHomeLayout(
  config: ServerConfig,
): Promise<{ pushed: boolean; layout: HomeLayout | null }> {
  const account = accountKeyFor(config);
  const pending = getPendingHomeLayout(account);
  if (!pending) return { pushed: false, layout: null };
  try {
    const prefs = await saveUserPreferences(config, { homeLayout: pending });
    const stillCurrent = clearPendingHomeLayout(account, pending);
    const serverLayout = prefs?.homeLayout !== undefined ? normalizeHomeLayout(prefs.homeLayout) : pending;
    if (stillCurrent && sameHomeLayout(getHomeLayout(), pending)) {
      if (!sameHomeLayout(getHomeLayout(), serverLayout)) setHomeLayout(serverLayout);
    }
    return { pushed: stillCurrent, layout: stillCurrent ? serverLayout : pending };
  } catch {
    return { pushed: false, layout: pending };
  }
}
