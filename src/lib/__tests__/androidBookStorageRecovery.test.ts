import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bookMimeType, isAppReaderFormat } from '../bookFormats';

const JAVA_PATH = fileURLToPath(
  new URL('../../../android/app/src/main/java/ru/inpx/bookreader/BookStorageAccess.java', import.meta.url),
);
const java = fs.readFileSync(JAVA_PATH, 'utf8');

function javaMethod(name: string): string {
  const start = java.indexOf(` ${name}(`);
  expect(start, `missing Java method ${name}`).toBeGreaterThanOrEqual(0);
  const open = java.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < java.length; i++) {
    if (java[i] === '{') depth += 1;
    else if (java[i] === '}') {
      depth -= 1;
      if (depth === 0) return java.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed Java method ${name}`);
}

describe('Android stored-books recovery formats', () => {
  it('recognises every book format supported by the app, not only fb2/epub/pdf/txt', () => {
    const method = javaMethod('isBookFileName');
    // bookFormats.ts: APP_READER_FORMATS plus MIME_BY_EXT (bookMimeType), and the bare zip
    // that extFromFileName maps to fb2. Stored-book recovery must find all of them.
    const appFormats = [
      'epub', 'fb2', 'fb2.zip', 'fbz', 'mobi', 'azw3', 'azw', 'kf8',
      'cbz', 'pdf', 'txt', 'djvu', 'djv', 'cbr', 'rtf', 'docx',
    ];
    for (const ext of appFormats) {
      expect(
        isAppReaderFormat(ext) || bookMimeType(ext) !== 'application/octet-stream',
        `${ext} is an app-supported book format`,
      ).toBe(true);
      expect(method, `isBookFileName misses .${ext}`).toContain(`lower.endsWith(".${ext}")`);
    }
    const javaExts = [...method.matchAll(/lower\.endsWith\("\.([a-z0-9.]+)"\)/g)].map((match) => match[1]);
    expect(new Set(javaExts)).toEqual(new Set([...appFormats, 'zip']));
    expect(method).toContain('name.toLowerCase(Locale.US)');
  });

  it('uses isBookFileName for both folder listing and stored-book recovery walks', () => {
    expect(java).toContain('boolean book = isBookFileName(name);');
    expect(java).toContain('else if (isBookFileName(name)) out.add(rel);');
  });
});

describe('Android VIEW import file names', () => {
  it('checks existing copies before numbering and never overwrites the last slot', () => {
    const method = javaMethod('importContentUri');
    expect(method).toContain('sameImportContent(existing, bytes)) return relativePath;');
    expect(method).toContain('if (n > 200) throw');
    expect(method).not.toContain('if (n > 200) break');
    expect(java).toContain('return existing.read() == -1;');
  });

  it('starts from the decoded URI last path segment, prefers DISPLAY_NAME, then falls back', () => {
    const method = javaMethod('importContentUri');
    const segmentAt = method.indexOf('uri.getLastPathSegment()');
    const queryAt = method.indexOf('resolver.query(');
    const displayNameAt = method.indexOf('displayName = name');
    const fallbackAt = method.indexOf('if (displayName.isEmpty()) displayName = "imported-book.fb2";');

    expect(method).toContain('String displayName = "";');
    expect(segmentAt).toBeGreaterThan(-1);
    // The fallback must not be the initial value: file:// VIEW intents have no DISPLAY_NAME row.
    expect(queryAt).toBeGreaterThan(segmentAt);
    expect(displayNameAt).toBeGreaterThan(queryAt);
    expect(fallbackAt).toBeGreaterThan(displayNameAt);
    expect(method).not.toContain('String displayName = "imported-book.fb2"');
    expect(method).not.toContain('Uri.decode(lastPathSegment)');
  });
});

it('filters SystemUI file replays without a read grant before capturing launch intents', () => {
  const activity = fs.readFileSync(JAVA_PATH.replace('BookStorageAccess.java', 'MainActivity.java'), 'utf8');
  expect(activity).toContain('"com.android.systemui".equals(referrer.getHost())');
  expect(activity).toContain('Intent.FLAG_ACTIVITY_CLEAR_TASK');
  expect(activity).toContain('Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0) return false');
  expect(activity).toMatch(/if \(isReplayedFileAfterUpdate\(intent\)\) return;\s+LaunchIntentPlugin\.capture/);
});

it('resolves renamed MediaStore downloads after a process restart and protects the original', () => {
  expect(java.match(/rememberPublishedDownload\(context, baseFolder, relativePath, uri\);/g)).toHaveLength(2);
  expect(java).toContain('alias.substring(slash + 1).equals(publishedPath(context, saved))');
  expect(java).toContain('if (uri == null && hasDownloadAlias(context, baseFolder, relativePath)) return;');
  expect(java).toMatch(/prefs\.edit\(\)\.remove\(key\)\.apply\(\);\s+return;[^}]*\}\s+\}\s+File disk/);
  const probe = java.slice(java.indexOf('private static Uri ensureOpenableUri('), java.indexOf('private static Uri resolveDownloadsUri('));
  expect(probe).toContain('openInputStream');
  expect(probe).not.toContain('.delete(');
  expect(java).toContain('if (active.contains(child.getCanonicalPath().toLowerCase(Locale.ROOT))) continue;');
});
