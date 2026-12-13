import { describe, it, expect } from 'vitest';
import {
  MAX_CONCURRENT_DOWNLOADS,
  downloadQueueServerKey,
  readPersistedDownloadQueue,
  statusLabel,
} from '../downloadQueue';
import type { ServerConfig } from '../../types';

describe('downloadQueue', () => {
  it('allows two parallel downloads', () => {
    expect(MAX_CONCURRENT_DOWNLOADS).toBe(2);
  });

  it('labels download statuses in Russian', () => {
    expect(statusLabel('queued')).toBe('В очереди');
    expect(statusLabel('downloading')).toBe('Скачивается');
  });

  it('keeps the queue across URL/token changes of one library', () => {
    const base: ServerConfig = {
      url: 'http://192.168.1.10:3000',
      username: 'reader',
      connectionStatus: 'connected',
      localUrl: 'http://192.168.1.10:3000',
      alternateUrls: ['https://lib.example.com'],
      deviceToken: 'old-token',
    };
    const switched: ServerConfig = {
      ...base,
      url: 'https://lib.example.com',
      deviceToken: 'rotated-token',
    };
    expect(downloadQueueServerKey(switched)).toBe(downloadQueueServerKey(base));
    expect(downloadQueueServerKey({ ...base, username: 'other' })).not.toBe(downloadQueueServerKey(base));
    expect(downloadQueueServerKey({ ...base, localUrl: 'http://other:3000' }))
      .not.toBe(downloadQueueServerKey(base));
  });

  it('drops an identity-less or foreign persisted queue', () => {
    const job = { id: 'b1', book: { id: 'b1', title: 'x' }, status: 'queued' };
    expect(readPersistedDownloadQueue([job])).toBeNull();
    expect(readPersistedDownloadQueue({ serverKey: 'other', jobs: [job] }, 'mine')).toBeNull();
    expect(readPersistedDownloadQueue({ serverKey: 'mine', jobs: [job] }, 'mine')?.jobs).toHaveLength(1);
  });
});
