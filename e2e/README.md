# Cross-device reader sync

Run this test on a dedicated Android emulator with the debug APK and a local test server using an isolated `DATA_DIR`.

1. From the server repository, run `node scripts/reader-sync-fixtures.mjs <empty-fixture-directory>`. Add that directory as a folder source and index it. It contains Cross Device FB2 and Cross Device EPUB, each with three checkpoints.
2. On the emulator, connect the app to the host through `10.0.2.2`, such as `http://10.0.2.2:3139` if the server listens on port 3139. Download both books in their original formats using the test account. Leave the app open on the screen that lists the downloaded books.
3. Set `E2E_SERVER_URL` to the server address on the host, such as `http://127.0.0.1:3139`. Set `E2E_USERNAME`, `E2E_PASSWORD`, `E2E_FB2_ID`, `E2E_FB2_TITLE`, `E2E_EPUB_ID` and `E2E_EPUB_TITLE`. The server book URLs contain the IDs. Use a fresh account for each run. Set `ADB` to the executable path if it is outside PATH, and `ANDROID_SERIAL` to select the emulator if more than one device is connected.
4. Run `npm run test:e2e:cross-device` with Playwright Chromium installed. Set `E2E_FORMAT` to `fb2` or `epub` to run only that format.

The browser saves a position and bookmark, then the APK opens the same paragraph and receives the bookmark. The test disconnects the emulator, advances to another chapter and adds a second bookmark. It reconnects the emulator and checks that the server receives both changes and that the browser reopens the saved paragraph.
