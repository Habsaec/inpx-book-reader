import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const JAVA_DIR = 'android/app/src/main/java/ru/inpx/bookreader/';

function read(relativePath: string): string {
  return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

function javaMethod(source: string, name: string): string {
  let start = -1;
  let offset = 0;
  for (const line of source.split('\n')) {
    const marker = ` ${name}(`;
    const at = line.indexOf(marker);
    if (at > 0) {
      const before = line.slice(0, at).trim();
      if (
        before
        && !before.includes('(')
        && !before.includes('=')
        && !before.endsWith('.')
        && !/\b(?:return|throw|new)\b/.test(before)
      ) {
        start = offset + at;
        break;
      }
    }
    offset += line.length + 1;
  }
  expect(start, `missing Java method ${name}`).toBeGreaterThanOrEqual(0);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed Java method ${name}`);
}

const access = read(`../../../${JAVA_DIR}BookStorageAccess.java`);
const plugin = read(`../../../${JAVA_DIR}BookStoragePlugin.java`);
const nativeDownload = read('../nativeDownload.ts');
const downloadQueue = read('../downloadQueue.ts');

describe('native download hardening', () => {
  it('rejects 206 partial responses instead of saving fragments', () => {
    expect(javaMethod(access, 'downloadUrlToAppCache')).toContain('if (code == 206)');
    expect((access.match(/if \(code == 206\)/g) || []).length).toBe(2);
    expect(access).toContain('HTTP 206 Partial Content');
  });

  it('fails truncated bodies before committing staged files', () => {
    const copy = javaMethod(access, 'copyStreamDigestProgressDual');
    expect(copy).toContain('if (totalHint >= 0 && written != totalHint)');
    expect(copy.indexOf('written != totalHint')).toBeLessThan(copy.indexOf('primaryOut.flush()'));
  });

  it('stages downloads before touching an existing book', () => {
    const downloads = javaMethod(access, 'writeDownloadsFromStream');
    expect(downloads).toContain('.inpx-tmp-');
    expect(downloads.indexOf('resolver.openOutputStream(tempUri)')).toBeGreaterThan(-1);
    expect(downloads.indexOf('resolver.openOutputStream(existing, "wt")'))
      .toBeGreaterThan(downloads.indexOf('resolver.openOutputStream(tempUri)'));

    const legacy = javaMethod(access, 'writeLegacyFromStream');
    expect(legacy).toContain('.inpx-tmp-');
    expect(legacy).toContain('tmp.renameTo(file)');
    expect(legacy.indexOf('copyStreamDigestProgress')).toBeLessThan(legacy.indexOf('tmp.renameTo(file)'));

    const saf = javaMethod(access, 'writeSafFromStream');
    expect(saf).toContain('tempSiblingPath(safe)');
    expect(saf.indexOf('copyStreamDigestProgress')).toBeLessThan(
      saf.indexOf('resolveSafPath(root, safe, false)'),
    );
  });

  it('never replays a consumed HTTP stream into the MediaStore fallback', () => {
    const write = javaMethod(access, 'writeStorageFromStream');
    expect(write).toContain('CountingInputStream counted = new CountingInputStream(in);');
    expect(write).toContain('if (counted.count > 0) throw safErr;');
    expect(access).toContain('private static final class CountingInputStream extends InputStream');
  });

  it('maps every supported book format to a real MIME type', () => {
    const mime = javaMethod(access, 'mimeForPath');
    expect(mime).toContain('application/x-mobipocket-ebook');
    expect(mime).toContain('application/vnd.amazon.ebook');
    expect(mime).toContain('application/vnd.comicbook+zip');
    expect(mime).toContain('application/vnd.comicbook-rar');
    expect(mime).toContain('image/vnd.djvu');
    expect(mime).toContain('application/rtf');
    expect(mime).toContain('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(mime).toContain('if (name.endsWith(".fb2.zip"))');
  });

  it('recovers only writable SAF trees rooted at Download or the exact library folder', () => {
    const recover = javaMethod(access, 'findPersistedDownloadsTree');
    expect(recover).toContain('if (!perm.isReadPermission() || !perm.isWritePermission()) continue;');
    expect(recover).not.toContain('folder.startsWith(baseFolder + "/")');
    expect(recover).toContain('if (root.isEmpty() || root.equals(folder) || folder.startsWith(root + "/"))');
    expect(javaMethod(access, 'downloadsTreeSubpath')).toContain('docId.equalsIgnoreCase(downloads)');
  });

  it('propagates job cancellation through the plugin before and during writes', () => {
    expect(plugin).toContain('activeDownloadTokens');
    expect(plugin).toContain('token.cancel();');
    expect(plugin).toContain('BookStorageAccess.DownloadCancelToken cancelToken');
    expect(plugin).toContain('activeDownloadTokens.remove(effectiveJobId, cancelToken);');
    expect(javaMethod(access, 'writeSafFromStream')).toContain('checkNotCancelled(cancelToken)');
    expect(javaMethod(access, 'writeLegacyFromStream')).toContain('checkNotCancelled(cancelToken)');
  });

  it('does not start a native transfer after the caller aborted', () => {
    const start = nativeDownload.indexOf('export async function downloadBookToStorageNative');
    const body = nativeDownload.slice(start);
    expect(body).toContain('const throwIfAborted = () => {');
    expect(body.indexOf('throwIfAborted();')).toBeLessThan(body.indexOf('BookStorage.downloadUrlToStorage'));
    expect((body.match(/new DOMException\('Aborted', 'AbortError'\)/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it('runs as many native downloads concurrently as the JS queue allows', () => {
    const maxMatch = downloadQueue.match(/export const MAX_CONCURRENT_DOWNLOADS\s*=\s*(\d+)/);
    expect(maxMatch).not.toBeNull();
    const maxConcurrent = Number(maxMatch![1]);
    expect(maxConcurrent).toBeGreaterThan(1);

    expect(plugin).not.toMatch(/downloadExecutor\s*=\s*Executors\.newSingleThreadExecutor/);
    const poolMatch = plugin.match(/downloadExecutor\s*=\s*Executors\.newFixedThreadPool\(\s*(\d+)\s*,/);
    expect(poolMatch).not.toBeNull();
    expect(Number(poolMatch![1])).toBe(maxConcurrent);
    expect(plugin).toContain('inpx-download');
  });
});
