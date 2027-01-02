import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, _android } from 'playwright-core';

const { E2E_SERVER_URL, E2E_USERNAME, E2E_PASSWORD, E2E_FB2_ID, E2E_FB2_TITLE, E2E_EPUB_ID, E2E_EPUB_TITLE } = process.env;
assert.ok(E2E_SERVER_URL && E2E_USERNAME && E2E_PASSWORD && E2E_FB2_ID && E2E_FB2_TITLE && E2E_EPUB_ID && E2E_EPUB_TITLE,
  'Set the server URL, test credentials and ID/title for each downloaded fixture book (see e2e/README.md)');
const server = new URL(E2E_SERVER_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(server.hostname) && server.port, 'Use a local isolated test server with an explicit port');
const format = process.env.E2E_FORMAT;
assert.ok(!format || ['fb2', 'epub'].includes(format), 'E2E_FORMAT must be fb2 or epub');

const adb = (...args) => execFileSync(process.env.ADB || 'adb', args, { encoding: 'utf8', timeout: 15_000 }).trim();
assert.equal(adb('shell', 'getprop', 'ro.kernel.qemu'), '1', 'Run on a dedicated Android emulator');
function emulatorCanReachServer() {
  try {
    return adb('shell', `(printf "GET /health HTTP/1.0\\r\\n\\r\\n"; sleep 1) | nc -w 2 10.0.2.2 ${server.port} 2>/dev/null`).startsWith('HTTP/');
  } catch {
    return false;
  }
}
assert.ok(emulatorCanReachServer(), 'Android emulator can reach the isolated host server through 10.0.2.2');
const appPid = adb('shell', 'pidof', 'ru.inpx.bookreader').split(/\s+/)[0];
assert.match(appPid, /^\d+$/, 'Open the Android debug app before running the test');
const serial = adb('get-serialno');
const wifiWasOn = adb('shell', 'settings', 'get', 'global', 'wifi_on') === '1';
const dataWasOn = adb('shell', 'settings', 'get', 'global', 'mobile_data') === '1';

async function expectEventually(check, message, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(300);
  }
  assert.fail(message);
}

async function visibleChapter(reader) {
  return reader.locator('foliate-view').evaluate((view) => view.lastLocation?.tocItem?.label?.trim());
}

function paragraphMarker(position) {
  const marker = position.textQuote?.match(/Checkpoint \d+, paragraph \d+\./)?.[0];
  assert.ok(marker, 'Saved position must identify a fixture paragraph');
  return marker;
}

function showsParagraph(reader, marker) {
  return reader.locator('foliate-view').evaluate((view, text) =>
    view.lastLocation?.range?.toString().includes(text) ?? false, marker);
}

async function jumpTo(reader, index) {
  const expected = await reader.locator('foliate-view').evaluate((view, chapter) => {
    const entry = view.book?.toc?.[chapter];
    if (!entry?.href) throw new Error('Fixture must have three top-level chapters');
    return entry.label.trim();
  }, index);
  await reader.locator('#btn-toc').evaluate((button) => button.click());
  await reader.locator('#toc-content').getByText(expected, { exact: true }).click();
  await expectEventually(async () => await visibleChapter(reader) === expected, `Could not reach chapter ${index + 1}`);
  // Advance into the chapter. The page containing the TOC anchor can start in the preceding chapter.
  await reader.locator('body').press('ArrowRight');
  await expectEventually(async () => await visibleChapter(reader) === expected, `Could not turn a page in chapter ${index + 1}`);
  return expected;
}

const frameSelector = 'iframe[src*="inpx-reader/"]';
async function closeAndroidReader(reader, page) {
  await reader.locator('body').evaluate(() => window.parent.postMessage({ type: 'inpx-reader-close' }, '*'));
  await page.locator(frameSelector).waitFor({ state: 'detached' });
}

let browser;
let devices = [];
let disconnected = false;
function reconnect() {
  if (wifiWasOn) adb('shell', 'svc', 'wifi', 'enable');
  if (dataWasOn) adb('shell', 'svc', 'data', 'enable');
  disconnected = false;
}

try {
  browser = await chromium.launch({ headless: true });
  const web = await browser.newPage();
  const login = await web.request.post(new URL('/login', server).href, {
    form: { username: E2E_USERNAME, password: E2E_PASSWORD },
    maxRedirects: 0
  });
  assert.equal(login.status(), 302, 'Web login');

  devices = await _android.devices();
  const android = devices.find(device => device.serial() === serial);
  assert.ok(android, 'Selected Android emulator found');
  const view = await android.webView({ pkg: 'ru.inpx.bookreader' }, { timeout: 20_000 });
  const mobile = await view.page();
  await mobile.locator('#root > *:visible').first().waitFor();
  if (await mobile.locator(frameSelector).isVisible()) {
    await closeAndroidReader(mobile.frameLocator(frameSelector), mobile);
  }

  const books = [
    { ext: 'fb2', id: E2E_FB2_ID, title: E2E_FB2_TITLE },
    { ext: 'epub', id: E2E_EPUB_ID, title: E2E_EPUB_TITLE }
  ];
  for (const { id, title } of books.filter(({ ext }) => !format || ext === format)) {
    const readerUrl = new URL(`/read/${encodeURIComponent(id)}`, server).href;
    const api = (name) => web.request.get(new URL(`/api/books/${encodeURIComponent(id)}/${name}`, server).href);
    const readApi = async (name) => {
      const res = await api(name);
      assert.ok(res.ok(), `${name} API returned ${res.status()}`);
      return res.json();
    };

    await web.goto(readerUrl);
    await web.locator('foliate-view').waitFor();
    // The reader suppresses position saves while its startup layout settles.
    await delay(2400);
    const initial = await readApi('position');
    const oldBookmarks = await readApi('bookmarks');
    const webChapter = await jumpTo(web, 1);
    await web.locator('#btn-bookmark-add').evaluate((button) => button.click());
    await expectEventually(async () => (await readApi('bookmarks')).length > oldBookmarks.length, 'Web bookmark saved');
    await expectEventually(async () => (await readApi('position')).revision !== initial.revision, 'Web position saved');
    const webPosition = await readApi('position');
    await web.goto(new URL('/catalog', server).href);
    console.log(`Web position and bookmark saved: ${title}`);

    const read = mobile.getByRole('button', { name: /^(читать|read|продолжить|continue(?: reading)?)$/i }).filter({ visible: true });
    const localBook = mobile.getByText(title, { exact: true }).filter({ visible: true }).first();
    if (await read.last().isVisible() && !await localBook.isVisible()) {
      await mobile.getByRole('button', { name: /^(back|назад)$/i }).filter({ visible: true }).last().click();
    }
    if (!await localBook.isVisible()) {
      const search = mobile.getByPlaceholder(/найти в моих книгах|find in my books/i).filter({ visible: true }).first();
      if (!await search.isVisible()) {
        await mobile.getByRole('button', { name: /^(my books|мои книги)$/i }).click();
        const downloaded = mobile.getByRole('button', { name: /^(downloaded|скачанные)/i }).first();
        await downloaded.or(search).first().waitFor();
        if (!await search.isVisible()) await downloaded.click();
      }
      await search.fill(title);
      await localBook.waitFor();
    }
    if (!await read.last().isVisible()) await localBook.evaluate((element) => element.click());
    await mobile.locator(frameSelector).or(read.last()).first().waitFor({ timeout: 20_000 });
    if (await read.last().isVisible() && !await mobile.locator(frameSelector).count()) await read.last().click();
    const reader = mobile.frameLocator(frameSelector);
    await reader.locator('foliate-view').waitFor();
    const prompt = mobile.getByRole('button', { name: /^(перейти|go)$/i });
    const browserParagraph = paragraphMarker(webPosition);
    await expectEventually(async () => {
      if (await prompt.isVisible()) await prompt.click();
      return await visibleChapter(reader) === webChapter && await showsParagraph(reader, browserParagraph);
    }, 'Android did not resume the web paragraph');

    await reader.locator('#btn-toc').evaluate((button) => button.click());
    await reader.locator('button[data-tab="bookmarks"]').evaluate((button) => button.click());
    await expectEventually(async () => (await reader.locator('#bookmarks-content .bm-item-title').allTextContents()).includes(webChapter),
      'Android did not receive the web bookmark');
    await reader.locator('#panel-close').evaluate((button) => button.click());

    const revisionBeforeOffline = (await readApi('position')).revision;
    disconnected = true;
    adb('shell', 'svc', 'wifi', 'disable');
    adb('shell', 'svc', 'data', 'disable');
    await expectEventually(() => !emulatorCanReachServer(), 'Android server is unreachable while offline', 10_000);
    const offlineChapter = await jumpTo(reader, 2);
    // Even an empty anchor can keep the detached reader document alive on WebView 83.
    assert.equal(await reader.locator('button#finish-next-link, button#finish-to-book-link').count(), 2);
    assert.equal(await reader.locator('.toc-tree a').count(), 0);
    const offlineBookmark = reader.locator('#bookmarks-content .bm-item-title').filter({ hasText: offlineChapter });
    const bookmarksBeforeOffline = await readApi('bookmarks');
    await reader.locator('#btn-bookmark-add').evaluate((button) => button.click());
    await reader.locator('#btn-toc').evaluate((button) => button.click());
    await reader.locator('button[data-tab="bookmarks"]').evaluate((button) => button.click());
    await offlineBookmark.first().waitFor();
    await reader.locator('#panel-close').evaluate((button) => button.click());
    await closeAndroidReader(reader, mobile);
    assert.equal((await readApi('position')).revision, revisionBeforeOffline, 'Offline Android position must remain local');
    assert.deepEqual(await readApi('bookmarks'), bookmarksBeforeOffline, 'Offline bookmark must remain local');

    // A second client adds a bookmark while the phone still has unsent changes.
    const postFromWeb = (name, body) => web.evaluate(async ({ id, name, body }) => {
      const response = await fetch('/api/books/' + encodeURIComponent(id) + '/' + name, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': document.querySelector('meta[name="csrf-token"]')?.content || '',
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    }, { id, name, body });
    const concurrent = await postFromWeb('bookmarks', {
      position: bookmarksBeforeOffline.at(-1).position, title: 'Concurrent web bookmark',
    });
    assert.equal(concurrent.status, 200);
    const concurrentId = concurrent.data.id;
    assert.ok(concurrentId);
    reconnect();
    await expectEventually(emulatorCanReachServer, 'Android server is reachable after reconnect', 20_000);
    await expectEventually(async () => (await readApi('position')).revision !== revisionBeforeOffline, 'Android position did not sync after reconnect', 90_000);
    await expectEventually(async () => (await readApi('bookmarks')).some((item) =>
      item.title === offlineChapter && !bookmarksBeforeOffline.some(({ id }) => id === item.id)),
      'Android bookmark did not sync after reconnect', 90_000);
    assert.ok((await readApi('bookmarks')).some((item) => String(item.id) === String(concurrentId)),
      'Android sync lost the concurrent web bookmark');
    const synced = await readApi('position');
    const stale = await postFromWeb('position', {
      positionVersion: 4, baseRevision: revisionBeforeOffline,
      position: webPosition.position, fraction: webPosition.fraction,
    });
    assert.equal(stale.status, 409, 'Stale web write should conflict with the Android save');
    assert.equal((await readApi('position')).revision, synced.revision);
    const androidParagraph = paragraphMarker(synced);
    await web.goto(readerUrl);
    await web.locator('foliate-view').waitFor();
    const webPrompt = web.locator('.reader-cross-device-accept');
    await expectEventually(async () => {
      if (await webPrompt.isVisible()) await webPrompt.click();
      return await visibleChapter(web) === offlineChapter && await showsParagraph(web, androidParagraph);
    }, 'Web reader did not resume the Android paragraph');
    console.log(`Cross-device position and bookmarks passed: ${title}`);
  }
} finally {
  if (disconnected) reconnect();
  await Promise.all([browser?.close(), ...devices.map(device => device.close())]);
}
