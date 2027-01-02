package ru.inpx.bookreader;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import androidx.annotation.RequiresApi;
import androidx.documentfile.provider.DocumentFile;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import android.os.ParcelFileDescriptor;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;

public final class BookStorageAccess {

    public static final String DEFAULT_LABEL = "Download/INPXLibraryReader";
    private static final String DOWNLOADS_SCHEME = "downloads://";

    private BookStorageAccess() {}

    public static String ensureDefaultStorageUri(Context context) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                ensureDownloadsPlaceholder(context, "INPXLibraryReader");
            } catch (Exception ignored) {
                // Placeholder is optional; writes create files via MediaStore anyway.
            }
            return DOWNLOADS_SCHEME + "INPXLibraryReader";
        }

        File dir = getLegacyDownloadsDir();
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new Exception("Could not create storage directory");
        }
        return "file://" + dir.getAbsolutePath();
    }

    /**
     * Whether the app still has usable access to the storage URI.
     * For content:// trees: require persistable read+write permission and a live DocumentFile root.
     * Download/* SAF trees on Q+ are served via MediaStore and do not need a live SAF grant.
     */
    public static boolean hasStorageAccess(Context context, String storageUri) {
        if (storageUri == null || storageUri.trim().isEmpty()) {
            return false;
        }
        try {
            if (isDownloadsUri(storageUri)) {
                return true;
            }
            if (isFileUri(storageUri)) {
                File dir = new File(Uri.parse(storageUri).getPath());
                return dir.isDirectory() && dir.canRead() && dir.canWrite();
            }
            if (!storageUri.startsWith("content://")) {
                return false;
            }
            Uri uri = Uri.parse(storageUri);
            if (!hasPersistedTreePermission(context, uri)) {
                return false;
            }
            DocumentFile root = DocumentFile.fromTreeUri(context, uri);
            return root != null && root.exists() && root.canRead() && root.canWrite();
        } catch (SecurityException se) {
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    /** Match persisted grant for tree URI, document URI, or shared tree document id. */
    private static boolean hasPersistedTreePermission(Context context, Uri uri) {
        String wantTreeId = null;
        try {
            wantTreeId = DocumentsContract.getTreeDocumentId(uri);
        } catch (Exception ignored) {
            /* not a tree URI */
        }
        for (android.content.UriPermission perm : context.getContentResolver().getPersistedUriPermissions()) {
            if (!perm.isReadPermission() || !perm.isWritePermission()) continue;
            Uri permUri = perm.getUri();
            if (permUri.equals(uri)) return true;
            // Tree document id equality only — never string prefix (Download vs Downloads).
            if (wantTreeId != null) {
                try {
                    if (wantTreeId.equals(DocumentsContract.getTreeDocumentId(permUri))) return true;
                } catch (Exception ignored) {
                    /* perm not a tree URI */
                }
            }
        }
        return false;
    }

    private static Exception permissionRevokedError() {
        return new Exception("PERMISSION_REVOKED: folder access was revoked. Choose the folder in the settings.");
    }

    private static Exception asStorageError(Exception e) {
        if (e instanceof SecurityException) {
            return permissionRevokedError();
        }
        String msg = e.getMessage();
        if (msg != null && (msg.startsWith("PERMISSION_REVOKED") || msg.contains("Permission Denial"))) {
            return permissionRevokedError();
        }
        return e;
    }

    /** Список папки не должен открывать DocumentFile: на большой папке exists/canRead сами по себе долгие. */
    private static void requireStorageGrant(Context context, String storageUri) throws Exception {
        if (storageUri == null || storageUri.trim().isEmpty()) return;
        if (isDownloadsUri(storageUri) || isFileUri(storageUri)) return;
        if (storageUri.startsWith("content://") && !hasPersistedTreePermission(context, Uri.parse(storageUri))) {
            throw permissionRevokedError();
        }
    }

    /** Fail fast when Android revoked a persisted SAF tree grant. */
    private static void requireStorageAccess(Context context, String storageUri) throws Exception {
        if (storageUri == null || storageUri.trim().isEmpty()) {
            return;
        }
        if (isDownloadsUri(storageUri) || isFileUri(storageUri)) {
            return;
        }
        if (storageUri.startsWith("content://") && !hasStorageAccess(context, storageUri)) {
            throw permissionRevokedError();
        }
    }

    private static File getLegacyDownloadsDir() {
        File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        return new File(downloads, "INPXLibraryReader");
    }

    private static boolean canUseDownloadsVolume(String storageUri) {
        return isDownloadsUri(storageUri) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static void ensureDownloadsPlaceholder(Context context, String folderName) throws Exception {
        String relativePath = Environment.DIRECTORY_DOWNLOADS + "/" + folderName + "/";
        ContentResolver resolver = context.getContentResolver();
        String selection =
            MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
                + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
        String[] args = new String[] { relativePath, ".inpx-reader" };

        try (Cursor cursor = resolver.query(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            new String[] { MediaStore.MediaColumns._ID },
            selection,
            args,
            null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                return;
            }
        }

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, ".inpx-reader");
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
        values.put(MediaStore.MediaColumns.IS_PENDING, 0);

        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            throw new Exception("Could not initialize storage directory");
        }
    }

    public static boolean fileExists(Context context, String storageUri, String path) throws Exception {
        requireStorageAccess(context, storageUri);
        // Prefer DocumentsContract for SAF trees — DocumentFile.findFile is flaky on some OEMs/emulators.
        if (storageUri != null && storageUri.startsWith("content://")) {
            if (safDocumentExists(context, storageUri, path)) {
                return true;
            }
        }
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            if (resolveDownloadsUri(context, downloadsFolder, path) != null) {
                return true;
            }
            if (hasDownloadAlias(context, downloadsFolder, path)) return false;
            if (persistedDownloadsFileExists(context, downloadsFolder, path)) {
                return true;
            }
            File disk = resolveDownloadsDiskFile(downloadsFolder, path);
            return canReadDownloadsDiskFile(disk);
        }
        if (isFileUri(storageUri)) {
            File file = resolveLegacyFile(storageUri, path, false);
            return file.exists();
        }
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(storageUri));
        DocumentFile file = resolveSafPath(root, path, false);
        return file != null && file.exists();
    }

    public static byte[] readBinaryFile(Context context, String storageUri, String path) throws Exception {
        requireStorageAccess(context, storageUri);
        Exception last = null;
        if (storageUri != null && storageUri.startsWith("content://")) {
            try {
                Uri doc = buildSafChildUri(storageUri, path);
                if (doc != null) {
                    try (InputStream in = context.getContentResolver().openInputStream(doc)) {
                        if (in != null) {
                            return readStreamBytes(in);
                        }
                    }
                }
            } catch (Exception e) {
                last = asStorageError(e);
            }
            try {
                return readSafBinary(context, storageUri, path);
            } catch (Exception e) {
                last = asStorageError(e);
            }
        }
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            try {
                return readDownloadsBinary(context, downloadsFolder, path);
            } catch (Exception e) {
                if (last != null) e.addSuppressed(last);
                throw e;
            }
        }
        if (isFileUri(storageUri)) {
            return readLegacyBinary(storageUri, path);
        }
        if (last != null) throw last;
        throw new Exception("File not found");
    }

    public static String readTextFile(Context context, String storageUri, String path) throws Exception {
        requireStorageAccess(context, storageUri);
        Exception last = null;
        if (storageUri != null && storageUri.startsWith("content://")) {
            try {
                Uri doc = buildSafChildUri(storageUri, path);
                if (doc != null) {
                    InputStream raw = context.getContentResolver().openInputStream(doc);
                    if (raw != null) {
                        return readUtf8Stream(raw);
                    }
                }
            } catch (Exception e) {
                last = asStorageError(e);
            }
            try {
                return readSafText(context, storageUri, path);
            } catch (Exception e) {
                last = asStorageError(e);
            }
        }
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            try {
                return readDownloadsText(context, downloadsFolder, path);
            } catch (Exception e) {
                if (last != null) e.addSuppressed(last);
                throw asStorageError(e);
            }
        }
        if (isFileUri(storageUri)) {
            return readLegacyText(storageUri, path);
        }
        if (last != null) throw last;
        throw new Exception("File not found");
    }

    public static void writeBinaryFile(Context context, String storageUri, String path, byte[] bytes)
        throws Exception {
        requireStorageAccess(context, storageUri);
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            writeDownloadsFile(context, downloadsFolder, path, bytes, mimeForPath(path));
            return;
        }
        if (isFileUri(storageUri)) {
            writeLegacyFile(storageUri, path, bytes);
            return;
        }
        try {
            writeSafBinaryFile(context, storageUri, path, bytes);
        } catch (SecurityException se) {
            throw permissionRevokedError();
        } catch (Exception safErr) {
            // Only fall back to MediaStore for trees that map under Download/*.
            String fallbackFolder = downloadsFolderFromSafUri(storageUri);
            if (fallbackFolder != null) {
                writeDownloadsFile(context, fallbackFolder, path, bytes, mimeForPath(path));
                return;
            }
            if (!hasStorageAccess(context, storageUri)) {
                throw permissionRevokedError();
            }
            throw safErr;
        }
    }

    public static void writeTextFile(Context context, String storageUri, String path, String content)
        throws Exception {
        requireStorageAccess(context, storageUri);
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            writeDownloadsFile(context, downloadsFolder, path, bytes, mimeForPath(path));
            return;
        }
        if (isFileUri(storageUri)) {
            writeLegacyFile(storageUri, path, bytes);
            return;
        }
        try {
            writeSafTextFile(context, storageUri, path, bytes);
        } catch (SecurityException se) {
            throw permissionRevokedError();
        } catch (Exception safErr) {
            String fallbackFolder = downloadsFolderFromSafUri(storageUri);
            if (fallbackFolder != null) {
                writeDownloadsFile(context, fallbackFolder, path, bytes, mimeForPath(path));
                return;
            }
            if (!hasStorageAccess(context, storageUri)) {
                throw permissionRevokedError();
            }
            throw safErr;
        }
    }

    public static void deleteFile(Context context, String storageUri, String path) throws Exception {
        requireStorageAccess(context, storageUri);
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            deleteDownloadsFile(context, downloadsFolder, path);
            return;
        }
        if (isFileUri(storageUri)) {
            deleteLegacyFile(storageUri, path);
            return;
        }
        try {
            deleteSafFile(context, storageUri, path);
        } catch (SecurityException se) {
            throw permissionRevokedError();
        } catch (java.io.IOException rejected) {
            throw rejected;
        } catch (Exception safErr) {
            // Only MediaStore-delete when this tree maps under Download/* — never nuke default library.
            String fallbackFolder = downloadsFolderFromSafUri(storageUri);
            if (fallbackFolder != null) {
                deleteDownloadsFile(context, fallbackFolder, path);
                return;
            }
            if (!hasStorageAccess(context, storageUri)) {
                throw permissionRevokedError();
            }
            throw safErr;
        }
    }

    private static boolean isDownloadsUri(String storageUri) {
        return storageUri != null && storageUri.startsWith(DOWNLOADS_SCHEME);
    }

    private static boolean isFileUri(String storageUri) {
        return storageUri != null && storageUri.startsWith("file://");
    }

    private static String baseFolder(String storageUri) {
        return storageUri.substring(DOWNLOADS_SCHEME.length());
    }

    /**
     * SAF tree under Download/&lt;folder&gt; → folder name for MediaStore/disk path.
     * Example: content://.../tree/primary%3ADownload%2FINPXLibraryReader
     */
    private static String downloadsFolderFromSafUri(String storageUri) {
        if (storageUri == null || !storageUri.startsWith("content://")) {
            return null;
        }
        try {
            Uri uri = Uri.parse(storageUri);
            String last = uri.getLastPathSegment();
            if (last == null || last.isEmpty()) {
                return null;
            }
            String docId = Uri.decode(last);
            if (docId.startsWith("primary:")) {
                docId = docId.substring("primary:".length());
            }
            while (docId.endsWith("/")) {
                docId = docId.substring(0, docId.length() - 1);
            }
            String downloads = Environment.DIRECTORY_DOWNLOADS;
            if (docId.equals(downloads) || docId.equalsIgnoreCase("Download")) {
                return "INPXLibraryReader";
            }
            String prefix = downloads + "/";
            if (docId.startsWith(prefix)) {
                return docId.substring(prefix.length());
            }
            if (docId.toLowerCase(Locale.US).startsWith("download/")) {
                return docId.substring("download/".length());
            }
        } catch (Exception ignored) {
            /* not a Downloads tree */
        }
        return null;
    }

    static String effectiveDownloadsFolder(String storageUri) {
        if (canUseDownloadsVolume(storageUri)) {
            return baseFolder(storageUri);
        }
        // A content:// Download tree carries a persisted SAF grant. Keep using
        // that URI; mapping it back to MediaStore discards the granted access
        // and fails with EACCES after reinstall / ownership changes.
        return null;
    }

    /**
     * Tree root relative to Download: "" for Download itself, or "Folder/..." for a subtree.
     * null when the tree is not under Download at all.
     */
    private static String downloadsTreeSubpath(String treeUri) {
        if (treeUri == null || !treeUri.startsWith("content://")) return null;
        try {
            String docId = Uri.decode(DocumentsContract.getTreeDocumentId(Uri.parse(treeUri)));
            if (docId.startsWith("primary:")) {
                docId = docId.substring("primary:".length());
            }
            while (docId.endsWith("/")) {
                docId = docId.substring(0, docId.length() - 1);
            }
            String downloads = Environment.DIRECTORY_DOWNLOADS;
            if (docId.equalsIgnoreCase(downloads)) return "";
            String prefix = downloads + "/";
            if (docId.length() > prefix.length()
                    && docId.regionMatches(true, 0, prefix, 0, prefix.length())) {
                return docId.substring(prefix.length());
            }
        } catch (Exception ignored) {
            /* not a tree URI */
        }
        return null;
    }

    /** Persisted SAF tree that covers Download/&lt;baseFolder&gt; — survives reinstall ownership loss. */
    static String findPersistedDownloadsTree(Context context, String baseFolder) {
        if (context == null || baseFolder == null || baseFolder.isEmpty()) return null;
        String folder = baseFolder;
        while (folder.startsWith("/")) folder = folder.substring(1);
        while (folder.endsWith("/")) folder = folder.substring(0, folder.length() - 1);
        if (folder.isEmpty()) return null;
        for (android.content.UriPermission perm : context.getContentResolver().getPersistedUriPermissions()) {
            // A read-only grant cannot be used for downloads; writing would fail.
            if (!perm.isReadPermission() || !perm.isWritePermission()) continue;
            Uri uri = perm.getUri();
            if (uri == null) continue;
            String tree = uri.toString();
            String root = downloadsTreeSubpath(tree);
            if (root == null) continue;
            // Only the Download root, the exact folder, or an ancestor covers it — never a child.
            if (root.isEmpty() || root.equals(folder) || folder.startsWith(root + "/")) {
                return tree;
            }
        }
        return null;
    }

    /**
     * Relative path under a persisted Download tree. Picking {@code Download} itself
     * (not the library subfolder) requires prefixing {@code INPXLibraryReader/}.
     */
    private static String safRelativePathForDownloadsTree(
        String treeUri,
        String baseFolder,
        String relativePath
    ) {
        String root = downloadsTreeSubpath(treeUri);
        if (root == null) return relativePath;
        if (root.isEmpty()) {
            return baseFolder + "/" + relativePath;
        }
        if (baseFolder.startsWith(root + "/")) {
            return baseFolder.substring(root.length() + 1) + "/" + relativePath;
        }
        return relativePath;
    }

    private static InputStream openPersistedDownloadsStream(
        Context context,
        String baseFolder,
        String relativePath
    ) throws Exception {
        String tree = findPersistedDownloadsTree(context, baseFolder);
        if (tree == null) return null;
        String safPath = safRelativePathForDownloadsTree(tree, baseFolder, relativePath);
        Uri doc = buildSafChildUri(tree, safPath);
        if (doc != null) {
            try {
                InputStream in = context.getContentResolver().openInputStream(doc);
                if (in != null) return in;
            } catch (SecurityException ignored) {
                /* try DocumentFile walk */
            }
        }
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(tree));
        DocumentFile file = resolveSafPath(root, safPath, false);
        if (file == null || !file.exists()) return null;
        return context.getContentResolver().openInputStream(file.getUri());
    }

    private static boolean persistedDownloadsFileExists(
        Context context,
        String baseFolder,
        String relativePath
    ) {
        String tree = findPersistedDownloadsTree(context, baseFolder);
        if (tree == null) return false;
        String safPath = safRelativePathForDownloadsTree(tree, baseFolder, relativePath);
        if (safDocumentExists(context, tree, safPath)) return true;
        try {
            DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(tree));
            DocumentFile file = resolveSafPath(root, safPath, false);
            return file != null && file.exists();
        } catch (Exception ignored) {
            return false;
        }
    }

    /** Probe whether a public Downloads file is actually readable (not just visible). */
    static boolean canReadDownloadsDiskFile(File disk) {
        if (disk == null || !disk.isFile() || disk.length() <= 0) return false;
        try (FileInputStream in = new FileInputStream(disk)) {
            return in.read() >= -1;
        } catch (Exception e) {
            return false;
        }
    }

    /** Direct child URI under a persisted SAF tree (avoids DocumentFile.findFile). */
    private static Uri buildSafChildUri(String treeUriStr, String relativePath) {
        try {
            String safe = normalizeRelativePath(relativePath);
            Uri tree = Uri.parse(treeUriStr);
            String treeId = DocumentsContract.getTreeDocumentId(tree);
            StringBuilder docId = new StringBuilder(treeId);
            for (String part : splitPath(safe)) {
                docId.append('/').append(part);
            }
            return DocumentsContract.buildDocumentUriUsingTree(tree, docId.toString());
        } catch (Exception ignored) {
            return null;
        }
    }

    private static boolean safDocumentExists(Context context, String treeUri, String relativePath) {
        try {
            Uri doc = buildSafChildUri(treeUri, relativePath);
            if (doc == null) return false;
            try (
                Cursor c = context.getContentResolver().query(
                    doc,
                    new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID },
                    null,
                    null,
                    null
                )
            ) {
                return c != null && c.moveToFirst();
            }
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String readUtf8Stream(InputStream raw) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (
            InputStream in = raw;
            BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))
        ) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (sb.length() > 0) {
                    sb.append('\n');
                }
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static String downloadsRelativeDir(String baseFolder, String relativePath) throws Exception {
        String safe = normalizeRelativePath(relativePath);
        String[] parts = splitPath(safe);
        StringBuilder dir = new StringBuilder(Environment.DIRECTORY_DOWNLOADS).append('/').append(baseFolder);
        for (int i = 0; i < parts.length - 1; i++) {
            dir.append('/').append(parts[i]);
        }
        dir.append('/');
        return dir.toString();
    }

    private static String fileNameFromPath(String relativePath) throws Exception {
        String[] parts = splitPath(normalizeRelativePath(relativePath));
        return parts[parts.length - 1];
    }

    private static String[] splitPath(String relativePath) {
        return relativePath.split("/");
    }

    /** Reject empty / "." / ".." segments so paths cannot escape the library root. */
    private static String normalizeRelativePath(String relativePath) throws Exception {
        if (relativePath == null || relativePath.isEmpty() || relativePath.indexOf('\0') >= 0) {
            throw new Exception("Invalid storage path");
        }
        String normalized = relativePath.replace('\\', '/');
        while (normalized.startsWith("/")) {
            normalized = normalized.substring(1);
        }
        if (normalized.isEmpty()) {
            throw new Exception("Invalid storage path");
        }
        for (String part : splitPath(normalized)) {
            if (part == null || part.isEmpty() || ".".equals(part) || "..".equals(part)) {
                throw new Exception("Invalid storage path");
            }
        }
        return normalized;
    }

    /** Prefer real book MIME — octet-stream often becomes `*.fb2.bin` on OEM MediaStore. */
    private static String mimeForPath(String relativePath) {
        String n = relativePath == null ? "" : relativePath.replace('\\', '/');
        int slash = n.lastIndexOf('/');
        String name = (slash >= 0 ? n.substring(slash + 1) : n).toLowerCase(Locale.US);
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".fb2.zip")) return "application/x-fictionbook+xml";
        if (name.endsWith(".epub")) return "application/epub+zip";
        if (name.endsWith(".fb2") || name.endsWith(".fbz")) return "application/x-fictionbook+xml";
        if (name.endsWith(".mobi")) return "application/x-mobipocket-ebook";
        if (name.endsWith(".azw") || name.endsWith(".azw3") || name.endsWith(".kf8")) {
            return "application/vnd.amazon.ebook";
        }
        if (name.endsWith(".cbz")) return "application/vnd.comicbook+zip";
        if (name.endsWith(".cbr")) return "application/vnd.comicbook-rar";
        if (name.endsWith(".djvu") || name.endsWith(".djv")) return "image/vnd.djvu";
        if (name.endsWith(".rtf")) return "application/rtf";
        if (name.endsWith(".docx")) {
            return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        }
        if (name.endsWith(".txt")) return "text/plain";
        if (name.endsWith(".pdf")) return "application/pdf";
        if (name.endsWith(".zip")) return "application/zip";
        if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".webp")) return "image/webp";
        return "application/octet-stream";
    }

    static File resolveDownloadsDiskFile(String baseFolder, String relativePath)
        throws Exception {
        String safe = normalizeRelativePath(relativePath);
        File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        File root = new File(downloads, baseFolder);
        File file = new File(root, safe.replace('/', File.separatorChar));
        String rootPath = root.getCanonicalPath();
        String filePath = file.getCanonicalPath();
        if (!filePath.equals(rootPath) && !filePath.startsWith(rootPath + File.separator)) {
            throw new Exception("Invalid storage path");
        }
        return file;
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static Uri queryDownloadsByNameAndDir(
        ContentResolver resolver,
        Uri collection,
        String relativeDir,
        String displayName
    ) {
        String selection =
            MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
                + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
        String[] args = new String[] { relativeDir, displayName };
        try (Cursor cursor = resolver.query(
            collection,
            new String[] { MediaStore.MediaColumns._ID },
            selection,
            args,
            null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                long id = cursor.getLong(0);
                return ContentUris.withAppendedId(collection, id);
            }
        }
        return null;
    }

    // MediaStore may publish a different name (e.g. "Book (1).epub" after a reinstall)
    // or sanitize a hidden folder. Keep the logical library path, including the format.
    private static final String DOWNLOAD_ALIASES = "inpx_download_aliases";

    private static boolean hasDownloadAlias(Context context, String folder, String path) throws Exception {
        return context.getSharedPreferences(DOWNLOAD_ALIASES, Context.MODE_PRIVATE)
            .contains(downloadsRelativeDir(folder, path) + fileNameFromPath(path));
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static String publishedPath(Context context, Uri uri) {
        try (Cursor row = context.getContentResolver().query(uri, new String[] {
            MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.DISPLAY_NAME
        }, null, null, null)) {
            if (row != null && row.moveToFirst()) return row.getString(0) + row.getString(1);
        }
        return null;
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static void rememberPublishedDownload(Context context, String folder, String path, Uri uri)
        throws Exception {
        String key = downloadsRelativeDir(folder, path) + fileNameFromPath(path);
        String actual = publishedPath(context, uri);
        if (actual == null) throw new Exception("Cannot resolve published download");
        android.content.SharedPreferences prefs = context.getSharedPreferences(DOWNLOAD_ALIASES, Context.MODE_PRIVATE);
        if (!key.equals(actual)) {
            prefs.edit().putString(key, ContentUris.parseId(uri) + "/" + actual).apply();
        } else if (prefs.contains(key)) {
            prefs.edit().remove(key).apply();
        }
        rememberDownloadsUri(folder, path, uri);
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static Uri findDownloadsUri(Context context, String baseFolder, String relativePath)
        throws Exception {
        ContentResolver resolver = context.getContentResolver();
        String relativeDir = downloadsRelativeDir(baseFolder, relativePath);
        String relativeDirNoSlash =
            relativeDir.endsWith("/") ? relativeDir.substring(0, relativeDir.length() - 1) : relativeDir;
        String displayName = fileNameFromPath(relativePath);

        String alias = context.getSharedPreferences(DOWNLOAD_ALIASES, Context.MODE_PRIVATE)
            .getString(relativeDir + displayName, null);
        if (alias != null && alias.indexOf('/') > 0) {
            int slash = alias.indexOf('/');
            Uri saved = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                Long.parseLong(alias.substring(0, slash)));
            // A MediaStore ID can be reused. Never open or delete a different file by ID.
            if (alias.substring(slash + 1).equals(publishedPath(context, saved))) {
                return ensureOpenableUri(context, saved);
            }
            // The renamed file vanished. Never fall through to the original by name.
            return null;
        }

        Uri cached = cachedDownloadsUri(baseFolder, relativePath);
        if (cached != null) {
            Uri openable = ensureOpenableUri(context, cached);
            if (openable != null) return openable;
            DOWNLOADS_URI_CACHE.remove(downloadsCacheKey(baseFolder, relativePath));
        }

        Uri[] collections = new Uri[] {
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            MediaStore.Files.getContentUri("external"),
        };

        for (Uri collection : collections) {
            Uri hit = queryDownloadsByNameAndDir(resolver, collection, relativeDir, displayName);
            if (hit != null) return hit;
            hit = queryDownloadsByNameAndDir(resolver, collection, relativeDirNoSlash, displayName);
            if (hit != null) return hit;
            hit = queryDownloadsByNameAndDir(resolver, collection, relativeDir, displayName + ".bin");
            if (hit != null) return hit;
            hit = queryDownloadsByNameAndDir(resolver, collection, relativeDirNoSlash, displayName + ".bin");
            if (hit != null) return hit;
        }

        // Fallback: nested Cyrillic paths — match by folder prefix + display name.
        String pathPrefix = Environment.DIRECTORY_DOWNLOADS + "/" + baseFolder + "/";
        String selection =
            MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ? AND "
                + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
        String[] args = new String[] { pathPrefix + "%", displayName };
        for (Uri collection : collections) {
            try (Cursor cursor = resolver.query(
                collection,
                new String[] { MediaStore.MediaColumns._ID },
                selection,
                args,
                MediaStore.MediaColumns.DATE_MODIFIED + " DESC"
            )) {
                if (cursor != null && cursor.moveToFirst()) {
                    long id = cursor.getLong(0);
                    Uri hit = ContentUris.withAppendedId(collection, id);
                    Uri openable = ensureOpenableUri(context, hit);
                    if (openable != null) return openable;
                }
            }
        }

        // Dot-диры (напр. `.inpx-reader`) MediaStore не индексирует вовсе —
        // ищем файл напрямую на диске, иначе каждая запись создаёт дубликат « (1)».
        File disk = resolveDownloadsDiskFile(baseFolder, relativePath);
        if (disk.isFile()) {
            Uri fileUri = Uri.fromFile(disk);
            if (ensureOpenableUri(context, fileUri) != null) return fileUri;
        }
        return null;
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static void writeDownloadsFile(
        Context context,
        String baseFolder,
        String relativePath,
        byte[] bytes,
        String mimeType
    ) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        Uri existing = findDownloadsUri(context, baseFolder, relativePath);

        // Перезапись существующего файла на месте. insert+delete при том же имени
        // даёт дедуп MediaStore « (1)» и потерю канонического имени — файл потом
        // не находится при проверке после перезапуска.
        if (existing != null) {
            try (OutputStream out = resolver.openOutputStream(existing, "wt")) {
                if (out == null) {
                    throw new Exception("Could not open output stream");
                }
                out.write(bytes);
            }
            rememberDownloadsUri(baseFolder, relativePath, existing);
            return;
        }

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileNameFromPath(relativePath));
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, downloadsRelativeDir(baseFolder, relativePath));
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            throw new Exception("Could not create file");
        }

        try {
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) {
                    throw new Exception("Could not open output stream");
                }
                out.write(bytes);
            }
            ContentValues publish = new ContentValues();
            publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, publish, null, null);
            rememberPublishedDownload(context, baseFolder, relativePath, uri);
        } catch (Exception writeErr) {
            try {
                resolver.delete(uri, null, null);
            } catch (Exception ignored) { /* best-effort */ }
            throw writeErr;
        }

        File disk = resolveDownloadsDiskFile(baseFolder, relativePath);
        File parent = disk.getParentFile();
        if (parent != null) {
            File binTwin = new File(parent, disk.getName() + ".bin");
            // Old disk twin may remain if MediaStore pointed elsewhere — leave primary to MediaStore.
            if (binTwin.isFile()) {
                //noinspection ResultOfMethodCallIgnored
                binTwin.delete();
            }
        }
    }

    /**
     * MediaScanner can index Download orphans the app cannot open (SecurityException).
     * Only return URIs we can actually read.
     */
    private static Uri ensureOpenableUri(Context context, Uri uri) {
        if (uri == null) return null;
        try (InputStream in = context.getContentResolver().openInputStream(uri)) {
            if (in != null) return uri;
        } catch (Exception ignored) {
            /* not readable */
        }
        return null;
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static Uri resolveDownloadsUri(Context context, String baseFolder, String relativePath)
        throws Exception {
        Uri uri = ensureOpenableUri(context, findDownloadsUri(context, baseFolder, relativePath));
        if (uri != null) return uri;
        // Do not MediaScanner-index foreign/SAF orphans — that yields unreadable MediaStore rows.
        return null;
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static String readDownloadsText(Context context, String baseFolder, String relativePath)
        throws Exception {
        InputStream raw = openDownloadsInputStream(context, baseFolder, relativePath);
        if (raw == null) {
            throw new Exception("File not found");
        }

        StringBuilder sb = new StringBuilder();
        try (
            InputStream in = raw;
            BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))
        ) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (sb.length() > 0) {
                    sb.append('\n');
                }
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static byte[] readStreamBytes(InputStream in) throws Exception {
        if (in == null) {
            throw new Exception("Could not open input stream");
        }
        try (InputStream input = in) {
            byte[] buffer = new byte[8192];
            int read;
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            while ((read = input.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static InputStream openDownloadsInputStream(
        Context context,
        String baseFolder,
        String relativePath
    ) throws Exception {
        Uri uri = resolveDownloadsUri(context, baseFolder, relativePath);
        if (uri != null) {
            InputStream in = context.getContentResolver().openInputStream(uri);
            if (in != null) return in;
        }
        if (hasDownloadAlias(context, baseFolder, relativePath)) return null;
        InputStream saf = openPersistedDownloadsStream(context, baseFolder, relativePath);
        if (saf != null) return saf;
        File disk = resolveDownloadsDiskFile(baseFolder, relativePath);
        if (canReadDownloadsDiskFile(disk)) {
            return new FileInputStream(disk);
        }
        return null;
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static byte[] readDownloadsBinary(Context context, String baseFolder, String relativePath)
        throws Exception {
        InputStream in = openDownloadsInputStream(context, baseFolder, relativePath);
        if (in == null) {
            throw new Exception("File not found");
        }
        return readStreamBytes(in);
    }

    private static byte[] readLegacyBinary(String storageUri, String relativePath) throws Exception {
        File file = resolveLegacyFile(storageUri, relativePath, false);
        if (!file.exists()) {
            throw new Exception("File not found");
        }
        try (FileInputStream in = new FileInputStream(file)) {
            return readStreamBytes(in);
        }
    }

    private static byte[] readSafBinary(Context context, String treeUri, String path) throws Exception {
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(treeUri));
        DocumentFile file = resolveSafPath(root, path, false);
        if (file == null || !file.exists()) {
            throw new Exception("File not found");
        }
        try (InputStream in = context.getContentResolver().openInputStream(file.getUri())) {
            return readStreamBytes(in);
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static void deleteDownloadsFile(Context context, String baseFolder, String relativePath)
        throws Exception {
        Uri uri = findDownloadsUri(context, baseFolder, relativePath);
        if (uri == null && hasDownloadAlias(context, baseFolder, relativePath)) return;
        if (uri != null && !"file".equals(uri.getScheme())) {
            int deleted = context.getContentResolver().delete(uri, null, null);
            if (deleted <= 0) {
                throw new Exception("Could not delete file");
            }
            DOWNLOADS_URI_CACHE.remove(downloadsCacheKey(baseFolder, relativePath));
            String key = downloadsRelativeDir(baseFolder, relativePath) + fileNameFromPath(relativePath);
            android.content.SharedPreferences prefs = context.getSharedPreferences(DOWNLOAD_ALIASES, Context.MODE_PRIVATE);
            if (prefs.contains(key)) {
                prefs.edit().remove(key).apply();
                return; // The unsuffixed path may belong to a previous installation.
            }
        }
        File disk = resolveDownloadsDiskFile(baseFolder, relativePath);
        if (disk.isFile() && !disk.delete()) {
            throw new Exception("Could not delete file");
        }
        File parent = disk.getParentFile();
        if (parent != null) {
            File binTwin = new File(parent, disk.getName() + ".bin");
            if (binTwin.isFile() && !binTwin.delete()) {
                throw new Exception("Could not delete file");
            }
        }
        File libraryRoot = new File(android.os.Environment.getExternalStoragePublicDirectory(
            android.os.Environment.DIRECTORY_DOWNLOADS), baseFolder);
        pruneEmptyFileParents(libraryRoot, parent);
    }

    private static File resolveLegacyFile(String storageUri, String relativePath, boolean createParents)
        throws Exception {
        String safe = normalizeRelativePath(relativePath);
        File root = new File(storageUri.substring("file://".length()));
        File file = new File(root, safe.replace('/', File.separatorChar));
        String rootPath = root.getCanonicalPath();
        String filePath = file.getCanonicalPath();
        if (!filePath.equals(rootPath) && !filePath.startsWith(rootPath + File.separator)) {
            throw new Exception("Invalid storage path");
        }
        if (createParents) {
            File parent = file.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
                throw new Exception("Could not create directory");
            }
        }
        return file;
    }

    private static void writeLegacyFile(String storageUri, String relativePath, byte[] bytes) throws Exception {
        File file = resolveLegacyFile(storageUri, relativePath, true);
        try (FileOutputStream out = new FileOutputStream(file, false)) {
            out.write(bytes);
        }
    }

    private static String readLegacyText(String storageUri, String relativePath) throws Exception {
        File file = resolveLegacyFile(storageUri, relativePath, false);
        if (!file.exists()) {
            throw new Exception("File not found");
        }

        StringBuilder sb = new StringBuilder();
        try (
            FileInputStream in = new FileInputStream(file);
            BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))
        ) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (sb.length() > 0) {
                    sb.append('\n');
                }
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static void deleteLegacyFile(String storageUri, String relativePath) throws Exception {
        File file;
        try {
            file = resolveLegacyFile(storageUri, relativePath, false);
        } catch (Exception invalid) {
            /* invalid path — nothing to delete */
            return;
        }
        if (file.exists() && !file.delete()) {
            throw new Exception("Could not delete file");
        }
        File root = new File(storageUri.substring("file://".length()));
        pruneEmptyFileParents(root, file.getParentFile());
    }

    private static synchronized DocumentFile resolveSafPath(DocumentFile root, String relativePath, boolean create) {
        if (root == null || relativePath == null || relativePath.isEmpty()) {
            return null;
        }

        final String safe;
        try {
            safe = normalizeRelativePath(relativePath);
        } catch (Exception invalid) {
            return null;
        }

        String[] parts = safe.split("/");
        DocumentFile current = root;

        for (int i = 0; i < parts.length; i++) {
            String part = parts[i];
            if (part == null || part.isEmpty()) {
                continue;
            }

            boolean isLast = i == parts.length - 1;
            if (isLast) {
                if (!create) {
                    DocumentFile found = findChild(current, part);
                    return found;
                }
                DocumentFile existing = findChild(current, part);
                if (existing != null) {
                    // Reuse existing doc — delete-then-create can lose the book if createFile fails.
                    return existing;
                }
                String mime = mimeForPath(part);
                return current.createFile(mime, part);
            }

            DocumentFile next = findChild(current, part);
            if (next == null && create) {
                next = current.createDirectory(part);
            }
            if (next == null) {
                return null;
            }
            current = next;
        }

        return null;
    }

    /** DocumentFile.findFile is exact; OEM/SAF may alter unicode or casing. */
    private static DocumentFile findChild(DocumentFile parent, String name) {
        if (parent == null || name == null) return null;
        DocumentFile exact = parent.findFile(name);
        if (exact != null) return exact;
        DocumentFile[] children = parent.listFiles();
        if (children == null) return null;
        String want = java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFC);
        for (DocumentFile child : children) {
            String childName = child.getName();
            if (childName == null) continue;
            String normalized = java.text.Normalizer.normalize(childName, java.text.Normalizer.Form.NFC);
            if (normalized.equals(want) || childName.equalsIgnoreCase(name)) {
                return child;
            }
        }
        return null;
    }

    private static void writeSafBinaryFile(Context context, String treeUri, String path, byte[] bytes)
        throws Exception {
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(treeUri));
        DocumentFile file = resolveSafPath(root, path, true);
        if (file == null) {
            throw new Exception("Could not create file");
        }
        try (OutputStream out = context.getContentResolver().openOutputStream(file.getUri(), "wt")) {
            if (out == null) {
                throw new Exception("Could not open output stream");
            }
            out.write(bytes);
        }
    }

    private static void writeSafTextFile(Context context, String treeUri, String path, byte[] bytes)
        throws Exception {
        writeSafBinaryFile(context, treeUri, path, bytes);
    }

    private static String readSafText(Context context, String treeUri, String path) throws Exception {
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(treeUri));
        DocumentFile file = resolveSafPath(root, path, false);
        if (file == null || !file.exists()) {
            throw new Exception("File not found");
        }

        StringBuilder sb = new StringBuilder();
        try (
            InputStream in = context.getContentResolver().openInputStream(file.getUri());
            BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))
        ) {
            if (in == null) {
                throw new Exception("Could not open input stream");
            }
            String line;
            while ((line = reader.readLine()) != null) {
                if (sb.length() > 0) {
                    sb.append('\n');
                }
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static void deleteSafFile(Context context, String treeUri, String path) throws Exception {
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(treeUri));
        DocumentFile file = resolveSafPath(root, path, false);
        if (file != null && file.exists() && !file.delete()) {
            throw new java.io.IOException("Could not delete file");
        }
        pruneEmptySafParents(root, path);
    }

    /** Drop author/series folders once the last book file is gone. Never deletes the library root. */
    private static void pruneEmptyFileParents(File root, File start) {
        if (root == null || start == null) return;
        try {
            String rootPath = root.getCanonicalPath();
            File dir = start;
            while (dir != null) {
                String dirPath = dir.getCanonicalPath();
                if (dirPath.equals(rootPath)) return;
                if (!dirPath.startsWith(rootPath + File.separator)) return;
                File[] kids = dir.listFiles();
                if (kids != null && kids.length > 0) return;
                File parent = dir.getParentFile();
                //noinspection ResultOfMethodCallIgnored
                dir.delete();
                dir = parent;
            }
        } catch (Exception ignored) {
            /* best-effort */
        }
    }

    private static void pruneEmptySafParents(DocumentFile root, String relativePath) {
        if (root == null || relativePath == null) return;
        final String safe;
        try {
            safe = normalizeRelativePath(relativePath);
        } catch (Exception invalid) {
            return;
        }
        int slash = safe.lastIndexOf('/');
        while (slash > 0) {
            String dirPath = safe.substring(0, slash);
            DocumentFile dir = resolveSafPath(root, dirPath, false);
            if (dir == null || !dir.isDirectory()) return;
            DocumentFile[] kids = dir.listFiles();
            if (kids != null && kids.length > 0) return;
            if (!dir.delete()) return;
            slash = dirPath.lastIndexOf('/');
        }
    }

    private static final int COVER_FILE_CAP = 32 * 1024 * 1024;
    private static final Pattern FB2_COVER_HREF = Pattern.compile(
        "(?is)<coverpage[^>]*>.*?(?:l:href|xlink:href|href)\\s*=\\s*['\"]#([^'\"]+)");
    private static final Pattern FB2_BINARY = Pattern.compile(
        "(?is)<binary\\b([^>]*)>([A-Za-z0-9+/=\\s]+)</binary>");

    /** JPEG/PNG из fb2, fbz или epub. null, если обложки в файле нет. */
    public static byte[] extractBookCover(Context context, String treeUri, String path) throws Exception {
        requireStorageAccess(context, treeUri);
        String lower = path == null ? "" : path.toLowerCase(Locale.US);
        File file = materializeBookFile(context, treeUri, path);
        if (file == null || !file.isFile()) return null;
        boolean temp = file.getName().startsWith("inpx-cover-");
        try {
            byte[] raw = null;
            if (lower.endsWith(".epub")) raw = epubCover(file);
            else if (lower.endsWith(".zip") || lower.endsWith(".fbz")) {
                raw = fbzCover(file);
                if (raw == null && lower.endsWith(".zip") && !lower.endsWith(".fb2.zip")) raw = epubCover(file);
            }
            else if (lower.endsWith(".fb2")) raw = fb2Cover(readCapped(new FileInputStream(file)));
            return coverThumb(raw);
        } finally {
            if (temp) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }

    public static final class BookFileMeta {
        public final String title;
        public final String author;
        public final String series;
        public final String seriesNo;
        public final String lang;
        public final String genre;

        public BookFileMeta(String title, String author, String series, String seriesNo, String lang, String genre) {
            this.title = title == null ? "" : title;
            this.author = author == null ? "" : author;
            this.series = series == null ? "" : series;
            this.seriesNo = seriesNo == null ? "" : seriesNo;
            this.lang = lang == null ? "" : lang;
            this.genre = genre == null ? "" : genre;
        }
    }

    /** Название, автор и серия из fb2/fbz/epub. Пустые поля, если в файле их нет. */
    public static BookFileMeta extractBookMeta(Context context, String treeUri, String path) throws Exception {
        requireStorageAccess(context, treeUri);
        String lower = path == null ? "" : path.toLowerCase(Locale.US);
        File file = materializeBookFile(context, treeUri, path);
        if (file == null || !file.isFile()) return new BookFileMeta("", "", "", "", "", "");
        boolean temp = file.getName().startsWith("inpx-cover-");
        try {
            if (lower.endsWith(".epub")) return epubMeta(file);
            if (lower.endsWith(".zip") || lower.endsWith(".fbz")) {
                BookFileMeta fb2 = fbzMeta(file);
                if (!fb2.title.isEmpty() || !fb2.author.isEmpty()) return fb2;
                if (lower.endsWith(".zip") && !lower.endsWith(".fb2.zip")) return epubMeta(file);
                return fb2;
            }
            if (lower.endsWith(".fb2")) return fb2Meta(readCapped(new FileInputStream(file)));
            return new BookFileMeta("", "", "", "", "", "");
        } finally {
            if (temp) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }

    private static File materializeBookFile(Context context, String treeUri, String path) throws Exception {
        String downloadsFolder = effectiveDownloadsFolder(treeUri);
        if (downloadsFolder != null) {
            File disk = resolveDownloadsDiskFile(downloadsFolder, path);
            if (disk.isFile()) return disk;
        }
        if (isFileUri(treeUri)) {
            File file = resolveLegacyFile(treeUri, path, false);
            if (file.isFile()) return file;
        }
        File tmp = File.createTempFile("inpx-cover-", ".bin", context.getCacheDir());
        try (InputStream in = openStorageInputStream(context, treeUri, path);
             OutputStream out = new FileOutputStream(tmp)) {
            if (in == null) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                return null;
            }
            byte[] buf = new byte[8192];
            long total = 0;
            int n;
            while ((n = in.read(buf)) >= 0) {
                total += n;
                if (total > COVER_FILE_CAP) break;
                out.write(buf, 0, n);
            }
        }
        return tmp;
    }

    private static byte[] readCapped(InputStream in) throws Exception {
        try (InputStream src = in; java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            long total = 0;
            int n;
            while ((n = src.read(buf)) >= 0) {
                total += n;
                if (total > COVER_FILE_CAP) break;
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }

    /** Миниатюра для списка: полный PNG через мост Capacitor вешает папку на десятки секунд. */
    private static byte[] coverThumb(byte[] image) {
        if (image == null || image.length < 32) return null;
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(image, 0, image.length, bounds);
        int width = bounds.outWidth;
        int height = bounds.outHeight;
        if (width <= 0 || height <= 0) return image;
        int sample = 1;
        while (width / sample > 360 || height / sample > 540) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap bitmap = BitmapFactory.decodeByteArray(image, 0, image.length, opts);
        if (bitmap == null) return image;
        try {
            java.io.ByteArrayOutputStream jpeg = new java.io.ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 80, jpeg)) return image;
            byte[] out = jpeg.toByteArray();
            return out.length >= 32 ? out : image;
        } finally {
            bitmap.recycle();
        }
    }

    private static byte[] fb2Cover(byte[] xmlBytes) {
        if (xmlBytes == null || xmlBytes.length < 64) return null;
        String xml = new String(xmlBytes, StandardCharsets.ISO_8859_1);
        Matcher href = FB2_COVER_HREF.matcher(xml);
        if (!href.find()) return null;
        String id = href.group(1);
        Matcher binary = FB2_BINARY.matcher(xml);
        while (binary.find()) {
            String attrs = binary.group(1);
            Matcher idAttr = Pattern.compile("(?i)\\bid\\s*=\\s*['\"]([^'\"]+)['\"]").matcher(attrs);
            if (!idAttr.find() || !id.equals(idAttr.group(1))) continue;
            try {
                byte[] image = android.util.Base64.decode(
                    binary.group(2).replaceAll("\\s+", ""),
                    android.util.Base64.DEFAULT
                );
                if (image.length >= 32) return image;
            } catch (IllegalArgumentException ignored) {
                return null;
            }
        }
        return null;
    }

    private static BookFileMeta fb2Meta(byte[] xmlBytes) {
        if (xmlBytes == null || xmlBytes.length < 32) return new BookFileMeta("", "", "", "", "", "");
        Charset charset = fb2Charset(xmlBytes);
        int n = Math.min(xmlBytes.length, 400_000);
        String xml = new String(xmlBytes, 0, n, charset);
        int end = indexOfIgnoreCase(xml, "</title-info>");
        String info = end > 0 ? xml.substring(0, end) : xml.substring(0, Math.min(xml.length(), 80_000));
        String seriesNo = attrInTag(info, "sequence", "number");
        return new BookFileMeta(
            clipMeta(tagText(info, "book-title")),
            clipMeta(fb2Authors(info)),
            clipMeta(attrInTag(info, "sequence", "name")),
            seriesNo == null ? "" : seriesNo.trim(),
            clipMeta(tagText(info, "lang")),
            clipMeta(tagText(info, "genre"))
        );
    }

    private static BookFileMeta fbzMeta(File file) throws Exception {
        try (ZipFile zip = new ZipFile(file)) {
            ZipEntry fb2 = null;
            var entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (entry.getName().toLowerCase(Locale.US).endsWith(".fb2")) {
                    fb2 = entry;
                    break;
                }
            }
            if (fb2 == null) return new BookFileMeta("", "", "", "", "", "");
            return fb2Meta(readCapped(zip.getInputStream(fb2)));
        }
    }

    private static BookFileMeta epubMeta(File file) throws Exception {
        try (ZipFile zip = new ZipFile(file)) {
            String opfPath = epubOpfPath(zip);
            if (opfPath == null) return new BookFileMeta("", "", "", "", "", "");
            ZipEntry opfEntry = zip.getEntry(opfPath);
            if (opfEntry == null) return new BookFileMeta("", "", "", "", "", "");
            String opf = new String(readCapped(zip.getInputStream(opfEntry)), StandardCharsets.UTF_8);
            return new BookFileMeta(
                clipMeta(tagText(opf, "dc:title")),
                clipMeta(epubCreators(opf)),
                clipMeta(metaContent(opf, "calibre:series")),
                textOrEmpty(metaContent(opf, "calibre:series_index")),
                clipMeta(tagText(opf, "dc:language")),
                ""
            );
        } catch (Exception ignored) {
            return new BookFileMeta("", "", "", "", "", "");
        }
    }

    private static Charset fb2Charset(byte[] xml) {
        int n = Math.min(xml.length, 240);
        String head = new String(xml, 0, n, StandardCharsets.US_ASCII);
        Matcher m = Pattern.compile("(?i)encoding\\s*=\\s*['\"]([^'\"]+)['\"]").matcher(head);
        if (!m.find()) return StandardCharsets.UTF_8;
        String name = m.group(1).trim();
        if (name.equalsIgnoreCase("utf-8") || name.equalsIgnoreCase("utf8")) return StandardCharsets.UTF_8;
        try {
            return Charset.forName(name);
        } catch (Exception ignored) {
            return StandardCharsets.UTF_8;
        }
    }

    private static String tagText(String xml, String tag) {
        Matcher m = Pattern.compile("(?is)<" + Pattern.quote(tag) + "\\b[^>]*>(.*?)</" + Pattern.quote(tag) + ">").matcher(xml);
        if (!m.find()) return "";
        return xmlText(m.group(1));
    }

    private static String fb2Authors(String info) {
        Matcher m = Pattern.compile("(?is)<author\\b[^>]*>(.*?)</author>").matcher(info);
        ArrayList<String> names = new ArrayList<>();
        while (m.find() && names.size() < 6) {
            String block = m.group(1);
            String name = joinMeta(tagText(block, "last-name"), tagText(block, "first-name"), tagText(block, "middle-name"));
            if (name.isEmpty()) name = tagText(block, "nickname");
            if (!name.isEmpty()) names.add(name);
        }
        return String.join(", ", names);
    }

    private static String epubCreators(String opf) {
        Matcher m = Pattern.compile("(?is)<dc:creator\\b[^>]*>(.*?)</dc:creator>").matcher(opf);
        ArrayList<String> names = new ArrayList<>();
        while (m.find() && names.size() < 6) {
            String name = xmlText(m.group(1));
            if (!name.isEmpty()) names.add(name);
        }
        return String.join(", ", names);
    }

    private static String attrInTag(String xml, String tag, String attr) {
        Matcher m = Pattern.compile("(?is)<" + tag + "\\b([^>]*)/?>").matcher(xml);
        if (!m.find()) return "";
        String value = attr(m.group(1), attr);
        return value == null ? "" : xmlText(value);
    }

    private static String xmlText(String raw) {
        if (raw == null) return "";
        String text = raw.replaceAll("<[^>]+>", " ");
        text = text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
            .replace("&apos;", "'").replace("&#39;", "'").replace("&amp;", "&");
        return text.replaceAll("\\s+", " ").trim();
    }

    private static String joinMeta(String... parts) {
        StringBuilder sb = new StringBuilder();
        for (String part : parts) {
            if (part == null || part.isEmpty()) continue;
            if (sb.length() > 0) sb.append(' ');
            sb.append(part);
        }
        return sb.toString();
    }

    private static String clipMeta(String value) {
        String text = value == null ? "" : value.trim();
        return text.length() > 300 ? text.substring(0, 300).trim() : text;
    }

    private static String textOrEmpty(String value) {
        return value == null ? "" : value.trim();
    }

    private static int indexOfIgnoreCase(String hay, String needle) {
        return hay.toLowerCase(Locale.US).indexOf(needle.toLowerCase(Locale.US));
    }

    private static byte[] fbzCover(File file) throws Exception {
        try (ZipFile zip = new ZipFile(file)) {
            ZipEntry fb2 = null;
            var entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (entry.getName().toLowerCase(Locale.US).endsWith(".fb2")) {
                    fb2 = entry;
                    break;
                }
            }
            if (fb2 == null) return null;
            return fb2Cover(readCapped(zip.getInputStream(fb2)));
        }
    }

    private static byte[] epubCover(File file) throws Exception {
        try (ZipFile zip = new ZipFile(file)) {
            String opfPath = epubOpfPath(zip);
            if (opfPath == null) return null;
            ZipEntry opfEntry = zip.getEntry(opfPath);
            if (opfEntry == null) return null;
            String opf = new String(readCapped(zip.getInputStream(opfEntry)), StandardCharsets.UTF_8);
            String coverId = metaContent(opf, "cover");
            String href = coverId == null ? null : itemHrefById(opf, coverId);
            if (href == null) href = itemHrefByProperties(opf, "cover-image");
            if (href == null) return null;
            String full = zipResolve(opfPath, href);
            ZipEntry image = zip.getEntry(full);
            if (image == null && full.startsWith("/")) image = zip.getEntry(full.substring(1));
            if (image == null) return null;
            byte[] bytes = readCapped(zip.getInputStream(image));
            return bytes.length >= 32 ? bytes : null;
        }
    }

    private static String epubOpfPath(ZipFile zip) throws Exception {
        ZipEntry container = zip.getEntry("META-INF/container.xml");
        if (container == null) return null;
        String xml = new String(readCapped(zip.getInputStream(container)), StandardCharsets.UTF_8);
        Matcher m = Pattern.compile("full-path\\s*=\\s*['\"]([^'\"]+)['\"]").matcher(xml);
        return m.find() ? m.group(1) : null;
    }

    private static String metaContent(String opf, String name) {
        Matcher m = Pattern.compile("(?is)<meta\\b([^>]*)>").matcher(opf);
        while (m.find()) {
            String attrs = m.group(1);
            String metaName = attr(attrs, "name");
            if (name.equalsIgnoreCase(metaName)) return attr(attrs, "content");
        }
        return null;
    }

    private static String itemHrefById(String opf, String id) {
        Matcher m = Pattern.compile("(?is)<item\\b([^>]*)/?>").matcher(opf);
        while (m.find()) {
            String attrs = m.group(1);
            if (id.equals(attr(attrs, "id"))) return attr(attrs, "href");
        }
        return null;
    }

    private static String itemHrefByProperties(String opf, String prop) {
        Matcher m = Pattern.compile("(?is)<item\\b([^>]*)/?>").matcher(opf);
        while (m.find()) {
            String attrs = m.group(1);
            String properties = attr(attrs, "properties");
            if (properties != null && properties.contains(prop)) return attr(attrs, "href");
        }
        return null;
    }

    private static String attr(String attrs, String name) {
        Matcher m = Pattern.compile("(?i)\\b" + name + "\\s*=\\s*['\"]([^'\"]*)['\"]").matcher(attrs);
        return m.find() ? m.group(1) : null;
    }

    private static String zipResolve(String opfPath, String href) {
        String decoded = Uri.decode(href);
        int slash = opfPath.lastIndexOf('/');
        String dir = slash >= 0 ? opfPath.substring(0, slash + 1) : "";
        String[] parts = (dir + decoded).split("/");
        ArrayList<String> stack = new ArrayList<>();
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part)) continue;
            if ("..".equals(part)) {
                if (!stack.isEmpty()) stack.remove(stack.size() - 1);
            } else {
                stack.add(part);
            }
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < stack.size(); i++) {
            if (i > 0) sb.append('/');
            sb.append(stack.get(i));
        }
        return sb.toString();
    }

    private static int naturalNameCompare(String a, String b) {
        int i = 0;
        int j = 0;
        while (i < a.length() && j < b.length()) {
            char ca = a.charAt(i);
            char cb = b.charAt(j);
            if (Character.isDigit(ca) && Character.isDigit(cb)) {
                int i0 = i;
                int j0 = j;
                while (i < a.length() && Character.isDigit(a.charAt(i))) i++;
                while (j < b.length() && Character.isDigit(b.charAt(j))) j++;
                String na = stripLeadingZeros(a.substring(i0, i));
                String nb = stripLeadingZeros(b.substring(j0, j));
                int cmp = Integer.compare(na.length(), nb.length());
                if (cmp == 0) cmp = na.compareTo(nb);
                if (cmp != 0) return cmp;
            } else {
                int cmp = Character.compare(Character.toLowerCase(ca), Character.toLowerCase(cb));
                if (cmp != 0) return cmp;
                i++;
                j++;
            }
        }
        return Integer.compare(a.length(), b.length());
    }

    private static String stripLeadingZeros(String digits) {
        int k = 0;
        while (k < digits.length() - 1 && digits.charAt(k) == '0') k++;
        return digits.substring(k);
    }

    private static boolean isBookFileName(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase(Locale.US);
        return lower.endsWith(".fb2")
            || lower.endsWith(".fb2.zip")
            || lower.endsWith(".epub")
            || lower.endsWith(".fbz")
            || lower.endsWith(".zip")
            || lower.endsWith(".pdf")
            || lower.endsWith(".txt")
            || lower.endsWith(".mobi")
            || lower.endsWith(".azw")
            || lower.endsWith(".azw3")
            || lower.endsWith(".kf8")
            || lower.endsWith(".cbz")
            || lower.endsWith(".djvu")
            || lower.endsWith(".djv")
            || lower.endsWith(".cbr")
            || lower.endsWith(".rtf")
            || lower.endsWith(".docx");
    }

    private static boolean isDirectoryMime(String mime) {
        if (mime == null || mime.isEmpty()) return false;
        return DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)
            || "inode/directory".equalsIgnoreCase(mime)
            || mime.endsWith("/directory");
    }

    /** Корень папки на диске. null — это не обычный каталог primary-хранилища. */
    private static File filesystemRoot(String treeUri) {
        if (treeUri == null) return null;
        if (isDownloadsUri(treeUri)) {
            String name = Uri.decode(treeUri.substring(DOWNLOADS_SCHEME.length()));
            if (name.isEmpty()) return null;
            return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), name);
        }
        if (isFileUri(treeUri)) {
            String path = Uri.parse(treeUri).getPath();
            return path == null || path.isEmpty() ? null : new File(path);
        }
        if (!treeUri.startsWith("content://")) return null;
        try {
            String treeId = DocumentsContract.getTreeDocumentId(Uri.parse(treeUri));
            if (!treeId.startsWith("primary:")) return null;
            String sub = treeId.substring("primary:".length());
            if (sub.isEmpty()) return Environment.getExternalStorageDirectory();
            return new File(Environment.getExternalStorageDirectory(), sub);
        } catch (Exception ignored) {
            return null;
        }
    }

    /**
     * Имена через File.list(), без stat на каждый fb2. listFiles()+isDirectory()
     * на большой папке и есть пауза «Открываем папку».
     * null — каталог с диска не прочитать, нужен SAF.
     */
    private static org.json.JSONArray listFastDirectory(File dir, String rel) {
        if (dir == null || !dir.isDirectory()) return null;
        String[] names = dir.list();
        if (names == null) return null;
        try {
            ArrayList<org.json.JSONObject> rows = new ArrayList<>();
            for (String name : names) {
                if (name == null || name.equals(".") || name.equals("..") || name.startsWith(".")) continue;
                boolean book = isBookFileName(name);
                boolean isDir = false;
                if (!book) {
                    File child = new File(dir, name);
                    // На Android 11+ isDirectory() для чужой папки часто false, хотя list() имя вернул.
                    // Такой каталог проводник показывает, а проверка «это файл» — нет.
                    if (child.isDirectory() || !child.isFile()) isDir = true;
                    else continue;
                }
                org.json.JSONObject item = new org.json.JSONObject();
                item.put("name", name);
                item.put("path", rel.isEmpty() ? name : rel + "/" + name);
                item.put("directory", isDir);
                rows.add(item);
            }
            Collections.sort(rows, (a, b) -> {
                boolean ad = a.optBoolean("directory");
                boolean bd = b.optBoolean("directory");
                if (ad != bd) return ad ? -1 : 1;
                return naturalNameCompare(a.optString("name"), b.optString("name"));
            });
            org.json.JSONArray out = new org.json.JSONArray();
            for (org.json.JSONObject item : rows) out.put(item);
            return out;
        } catch (Exception failed) {
            return null;
        }
    }

    /**
     * Один запрос к DocumentsContract. DocumentFile.listFiles() после этого
     * ещё раз спрашивает имя и тип каждого файла — на большой папке это секунды.
     */
    private static org.json.JSONArray listSafChildren(Context context, String treeUri, String rel) {
        try {
            Uri tree = Uri.parse(treeUri);
            String parentId = DocumentsContract.getTreeDocumentId(tree);
            if (!rel.isEmpty()) {
                StringBuilder docId = new StringBuilder(parentId);
                for (String part : splitPath(normalizeRelativePath(rel))) {
                    docId.append('/').append(part);
                }
                parentId = docId.toString();
            }
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId);
            ArrayList<org.json.JSONObject> rows = new ArrayList<>();
            try (Cursor cursor = context.getContentResolver().query(
                children,
                new String[] {
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                },
                null,
                null,
                null
            )) {
                if (cursor == null) return null;
                int nameCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                int mimeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                while (cursor.moveToNext()) {
                    String name = nameCol >= 0 ? cursor.getString(nameCol) : null;
                    if (name == null || name.isEmpty() || name.startsWith(".")) continue;
                    String mime = mimeCol >= 0 ? cursor.getString(mimeCol) : null;
                    boolean book = isBookFileName(name);
                    boolean isDir = !book && (isDirectoryMime(mime)
                        || (name.indexOf('.') < 0 && (mime == null || mime.isEmpty()
                            || "application/octet-stream".equalsIgnoreCase(mime))));
                    if (!isDir && !book) continue;
                    org.json.JSONObject item = new org.json.JSONObject();
                    item.put("name", name);
                    item.put("path", rel.isEmpty() ? name : rel + "/" + name);
                    item.put("directory", isDir);
                    rows.add(item);
                }
            }
            Collections.sort(rows, (a, b) -> {
                boolean ad = a.optBoolean("directory");
                boolean bd = b.optBoolean("directory");
                if (ad != bd) return ad ? -1 : 1;
                return naturalNameCompare(a.optString("name"), b.optString("name"));
            });
            org.json.JSONArray out = new org.json.JSONArray();
            for (org.json.JSONObject item : rows) out.put(item);
            return out;
        } catch (Exception ignored) {
            return null;
        }
    }

    /** null — каталог с диска не прочитан. Пустой массив — каталог есть, детей нет. */
    private static org.json.JSONArray listDiskChildren(String treeUri, String rel) {
        File root = filesystemRoot(treeUri);
        if (root == null) return null;
        File dir = rel.isEmpty() ? root : new File(root, rel.replace('/', File.separatorChar));
        try {
            String rootPath = root.getCanonicalPath();
            String dirPath = dir.getCanonicalPath();
            if (!dirPath.equals(rootPath) && !dirPath.startsWith(rootPath + File.separator)) {
                return null;
            }
        } catch (java.io.IOException ignored) {
            return null;
        }
        return listFastDirectory(dir, rel);
    }

    public static boolean canListFast(String treeUri) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Environment.isExternalStorageManager()) return true;
        org.json.JSONArray disk = listDiskChildren(treeUri, "");
        return disk != null && disk.length() > 0;
    }

    public static org.json.JSONArray readDirListCache(Context context, String treeUri, String rel) {
        File file = dirListCacheFile(context, treeUri, rel);
        if (file == null || !file.isFile() || file.length() < 2 || file.length() > 2_000_000) return null;
        try {
            byte[] buf = new byte[(int) file.length()];
            try (FileInputStream in = new FileInputStream(file)) {
                int off = 0;
                while (off < buf.length) {
                    int n = in.read(buf, off, buf.length - off);
                    if (n < 0) break;
                    off += n;
                }
            }
            return new org.json.JSONArray(new String(buf, StandardCharsets.UTF_8));
        } catch (Exception ignored) {
            return null;
        }
    }

    public static void writeDirListCache(Context context, String treeUri, String rel, org.json.JSONArray rows) {
        File file = dirListCacheFile(context, treeUri, rel);
        if (file == null || rows == null) return;
        try {
            File parent = file.getParentFile();
            if (parent != null && !parent.isDirectory()) parent.mkdirs();
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(rows.toString().getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
            /* кэш необязателен */
        }
    }

    private static File dirListCacheFile(Context context, String treeUri, String rel) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(("v2\n" + treeUri + "\n" + (rel == null ? "" : rel)).getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 8; i++) hex.append(String.format(Locale.US, "%02x", hash[i]));
            return new File(new File(context.getCacheDir(), "dir-list"), hex + ".json");
        } catch (Exception ignored) {
            return null;
        }
    }

    /**
     * Имена с диска, если каталог уже виден. null — списка нет или он пустой:
     * пустой File.list() без «всех файлов» не значит, что папка пуста.
     */
    public static org.json.JSONArray peekDiskListing(String treeUri, String rel) {
        org.json.JSONArray disk = listDiskChildren(treeUri, rel == null ? "" : rel);
        if (disk == null || disk.length() == 0) return null;
        return disk;
    }

    /** Один уровень папки: подпапки и книги. path пустой — корень выбранного дерева. */
    public static org.json.JSONArray listDirectory(Context context, String treeUri, String relativePath) throws Exception {
        requireStorageGrant(context, treeUri);
        String rel = relativePath == null ? "" : relativePath.trim();
        boolean manager = Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Environment.isExternalStorageManager();
        org.json.JSONArray disk = listDiskChildren(treeUri, rel);
        // С доступом ко всем файлам File.list() совпадает с проводником.
        // Без него непустой список с диска всё равно неполный: чужие файлы и часть папок пропадают.
        if (manager && disk != null) return disk;
        org.json.JSONArray granted = null;
        if (treeUri != null && treeUri.startsWith("content://")) {
            granted = listSafChildren(context, treeUri, rel);
        } else if (isDownloadsUri(treeUri)) {
            granted = listGrantedDownloads(context, treeUri, rel);
        }
        if (granted != null && (granted.length() > 0 || disk == null || disk.length() == 0)) return granted;
        if (disk != null) return disk;
        if (isDownloadsUri(treeUri) || isFileUri(treeUri)) {
            return new org.json.JSONArray();
        }
        DocumentFile docRoot = DocumentFile.fromTreeUri(context, Uri.parse(treeUri));
        DocumentFile docDir = rel.isEmpty() ? docRoot : resolveSafPath(docRoot, rel, false);
        org.json.JSONArray out = new org.json.JSONArray();
        if (docDir == null || !docDir.isDirectory()) return out;
        DocumentFile[] kids = docDir.listFiles();
        if (kids == null) return out;
        java.util.Arrays.sort(kids, (a, b) -> {
            String an = a.getName() == null ? "" : a.getName();
            String bn = b.getName() == null ? "" : b.getName();
            return naturalNameCompare(an, bn);
        });
        for (DocumentFile child : kids) {
            String name = child.getName();
            if (name == null || name.startsWith(".")) continue;
            boolean book = isBookFileName(name);
            boolean isDir = !book && child.isDirectory();
            if (!isDir && !book) continue;
            org.json.JSONObject item = new org.json.JSONObject();
            item.put("name", name);
            item.put("path", rel.isEmpty() ? name : rel + "/" + name);
            item.put("directory", isDir);
            out.put(item);
        }
        return out;
    }

    /** downloads:// на телефоне читается через уже выданное SAF-дерево, не через File.list(). */
    private static org.json.JSONArray listGrantedDownloads(Context context, String treeUri, String rel) {
        String folderName = Uri.decode(treeUri.substring(DOWNLOADS_SCHEME.length()));
        if (folderName.isEmpty()) return null;
        String persisted = findPersistedDownloadsTree(context, folderName);
        if (persisted == null) return null;
        String safRel = safRelativePathForDownloadsTree(persisted, folderName, rel);
        while (safRel.endsWith("/")) safRel = safRel.substring(0, safRel.length() - 1);
        return listSafChildren(context, persisted, safRel);
    }

    /** «name (2).fb2» — the copy Android makes when a write meets a file the app cannot see. */
    private static final Pattern DUP_BEFORE_EXT =
        Pattern.compile("^(.+) \\((\\d{1,4})\\)(\\.[A-Za-z0-9]{1,8}(?:\\.zip)?)$");
    /** «cover.jpg (2)» — the same for names MediaStore did not recognise. */
    private static final Pattern DUP_AFTER_EXT =
        Pattern.compile("^(.+\\.[A-Za-z0-9]{1,8}) \\((\\d{1,4})\\)$");

    /** Disk folder behind the library folder (Download/&lt;name&gt; or file://); null for SAF trees. */
    private static File diskRootOf(String treeUri) {
        if (treeUri == null) return null;
        String downloadsFolder = effectiveDownloadsFolder(treeUri);
        if (downloadsFolder != null) {
            return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), downloadsFolder);
        }
        if (isFileUri(treeUri)) {
            String path = Uri.parse(treeUri).getPath();
            return path == null ? null : new File(path);
        }
        return null;
    }

    /**
     * Copies «name (N).ext» / «name.ext (N)» inside the library folder (also .inpx-reader) whose
     * original «name.ext» lies next to them. They piled up after reinstalls: the new install could
     * not see the old files and every write made a new copy. Only copies with an original count.
     * @return { count, bytes, deleted }
     */
    public static long[] cleanupDuplicateFiles(Context context, String treeUri, boolean delete) throws IOException {
        long[] acc = new long[3];
        File root = diskRootOf(treeUri);
        if (root == null || !root.isDirectory()) return acc;
        // A numbered file can be the only copy accessible to this installation.
        HashSet<String> active = new HashSet<>();
        for (Object value : context.getSharedPreferences(DOWNLOAD_ALIASES, Context.MODE_PRIVATE).getAll().values()) {
            if (!(value instanceof String)) continue;
            String alias = (String) value;
            int slash = alias.indexOf('/');
            if (slash < 1) continue;
            File file = new File(Environment.getExternalStorageDirectory(), alias.substring(slash + 1));
            active.add(file.getCanonicalPath().toLowerCase(Locale.ROOT));
        }
        walkDuplicates(root, acc, delete, 0, active);
        return acc;
    }

    /**
     * The name with every «(N)» copy suffix stripped: copies of copies exist («x_thumb (1).jpg (1)»),
     * and their nearest «original» is itself a copy that the same pass may remove — so the check is
     * against the real original. Returns the name itself when it is not a copy.
     */
    static String originalNameOf(String name) {
        String current = name;
        for (int i = 0; i < 8; i++) {
            Matcher before = DUP_BEFORE_EXT.matcher(current);
            if (before.matches()) {
                current = before.group(1) + before.group(3);
                continue;
            }
            Matcher after = DUP_AFTER_EXT.matcher(current);
            if (after.matches()) {
                current = after.group(1);
                continue;
            }
            break;
        }
        return current;
    }

    private static void walkDuplicates(File dir, long[] acc, boolean delete, int depth, HashSet<String> active)
        throws IOException {
        if (depth > 6) return;
        File[] kids = dir.listFiles();
        if (kids == null) return;
        for (File child : kids) {
            if (child.isDirectory()) {
                walkDuplicates(child, acc, delete, depth + 1, active);
                continue;
            }
            String name = child.getName();
            String original = originalNameOf(name);
            if (original.equals(name) || !new File(dir, original).isFile()) continue;
            if (active.contains(child.getCanonicalPath().toLowerCase(Locale.ROOT))) continue;
            acc[0]++;
            acc[1] += child.length();
            if (delete && child.delete()) acc[2]++;
        }
    }

    /** Books the app supports already in the library folder (other readers, old downloads). Depth and count are capped. */
    public static ArrayList<String> listBookRelPaths(Context context, String treeUri) throws Exception {
        requireStorageAccess(context, treeUri);
        ArrayList<String> out = new ArrayList<>();
        String downloadsFolder = effectiveDownloadsFolder(treeUri);
        if (downloadsFolder != null) {
            File root = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), downloadsFolder);
            walkBookFiles(root, "", out, 0);
            return out;
        }
        if (isFileUri(treeUri)) {
            File root = new File(Uri.parse(treeUri).getPath());
            walkBookFiles(root, "", out, 0);
            return out;
        }
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(treeUri));
        walkBookDocs(root, "", out, 0);
        return out;
    }

    private static void walkBookFiles(File dir, String prefix, ArrayList<String> out, int depth) {
        if (dir == null || !dir.isDirectory() || depth > 4 || out.size() >= 1500) return;
        File[] kids = dir.listFiles();
        if (kids == null) return;
        for (File child : kids) {
            if (out.size() >= 1500) return;
            String name = child.getName();
            if (name.startsWith(".")) continue;
            String rel = prefix.isEmpty() ? name : prefix + "/" + name;
            if (child.isDirectory()) walkBookFiles(child, rel, out, depth + 1);
            else if (isBookFileName(name)) out.add(rel);
        }
    }

    private static void walkBookDocs(DocumentFile dir, String prefix, ArrayList<String> out, int depth) {
        if (dir == null || !dir.isDirectory() || depth > 4 || out.size() >= 1500) return;
        DocumentFile[] kids = dir.listFiles();
        if (kids == null) return;
        for (DocumentFile child : kids) {
            if (out.size() >= 1500) return;
            String name = child.getName();
            if (name == null || name.startsWith(".")) continue;
            String rel = prefix.isEmpty() ? name : prefix + "/" + name;
            if (child.isDirectory()) walkBookDocs(child, rel, out, depth + 1);
            else if (isBookFileName(name)) out.add(rel);
        }
    }

    /** Mirrors JS sanitizeFileName(): NFC, forbidden/control chars → _, collapse spaces, trim, cap 120, no dot segments. */
    private static String sanitizeImportFileName(String name) {
        String raw = name == null ? "" : name;
        String normalized = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFC);
        StringBuilder sb = new StringBuilder(normalized.length());
        for (int i = 0; i < normalized.length(); i++) {
            char c = normalized.charAt(i);
            if (c < 0x20 || c == 0x7f
                || c == '/' || c == '\\' || c == ':' || c == '*' || c == '?'
                || c == '"' || c == '<' || c == '>' || c == '|' || c == '#') {
                sb.append('_');
            } else {
                sb.append(c);
            }
        }
        String cleaned = sb.toString()
            .replaceAll("[\\s\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+", " ")
            .trim()
            .replaceAll("[. ]+$", "");
        if (cleaned.length() > 120) {
            cleaned = cleaned.substring(0, 120);
        }
        if (cleaned.isEmpty() || cleaned.matches("\\.+")) {
            return "_";
        }
        return cleaned;
    }

    public static synchronized String importContentUri(Context context, String treeUri, String contentUri)
        throws Exception {
        Uri uri = Uri.parse(contentUri);
        ContentResolver resolver = context.getContentResolver();
        // file:// VIEW intents have no OpenableColumns row: start from the last path segment
        // (Uri.getLastPathSegment() is already decoded; decoding it again would corrupt literal
        // «%» names). DISPLAY_NAME wins for content:// providers; the generic fallback is only
        // for opaque URIs with neither.
        String displayName = "";
        try {
            String lastPathSegment = uri.getLastPathSegment();
            if (lastPathSegment != null) displayName = lastPathSegment;
        } catch (Exception ignored) {
            displayName = "";
        }
        try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.isEmpty()) displayName = name;
                }
            }
        }
        if (displayName.isEmpty()) displayName = "imported-book.fb2";
        displayName = sanitizeImportFileName(displayName);
        String nameOnly = displayName;
        String ext = "";
        int dot = displayName.lastIndexOf('.');
        // «Книга.fb2.zip»: the copy must stay «Книга (2).fb2.zip», not «Книга.fb2 (2).zip».
        if (displayName.toLowerCase(Locale.US).endsWith(".fb2.zip") && displayName.length() > 8) {
            dot = displayName.length() - 8;
        }
        if (dot > 0 && dot < displayName.length() - 1) {
            nameOnly = displayName.substring(0, dot);
            ext = displayName.substring(dot);
        }
        File bytes = File.createTempFile("inpx-import-", ".tmp", context.getCacheDir());
        try {
            try (InputStream in = resolver.openInputStream(uri)) {
                if (in == null) throw new Exception("File not found");
                try (FileOutputStream out = new FileOutputStream(bytes)) {
                    copyStream(in, out);
                }
            }
            String relativePath = "Imports/" + displayName;
            int n = 2;
            /* fileExists handles downloads://, file:// and SAF trees. DocumentFile.fromTreeUri
               throws on the default downloads:// / file:// storage, which made import from a file
               manager fail before anything was written. */
            while (fileExists(context, treeUri, relativePath)) {
                // MediaStore VIEW URIs can be opaque. Reuse only a byte-identical copy.
                try (InputStream existing = openStorageInputStream(context, treeUri, relativePath)) {
                    if (existing != null && sameImportContent(existing, bytes)) return relativePath;
                }
                if (n > 200) throw new Exception("Too many import name conflicts");
                relativePath = "Imports/" + nameOnly + " (" + n + ")" + ext;
                n++;
            }
            writeBinaryFileFromFile(context, treeUri, relativePath, bytes);
            return relativePath;
        } finally {
            //noinspection ResultOfMethodCallIgnored
            bytes.delete();
        }
    }

    private static boolean sameImportContent(InputStream existing, File bytes) throws java.io.IOException {
        byte[] buffer = new byte[16384];
        byte[] compare = new byte[16384];
        try (InputStream incoming = new FileInputStream(bytes)) {
            int read;
            while ((read = incoming.read(buffer)) != -1) {
                int offset = 0;
                while (offset < read) {
                    int count = existing.read(compare, 0, Math.min(compare.length, read - offset));
                    if (count <= 0) return false;
                    for (int i = 0; i < count; i++) {
                        if (compare[i] != buffer[offset + i]) return false;
                    }
                    offset += count;
                }
            }
        }
        return existing.read() == -1;
    }

    private static void copyStream(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[65536];
        int read;
        while ((read = in.read(buf)) != -1) {
            out.write(buf, 0, read);
        }
        out.flush();
    }

    private static void writeBinaryFileFromFile(
        Context context,
        String storageUri,
        String path,
        File source
    ) throws Exception {
        requireStorageAccess(context, storageUri);
        long totalBytes = source.length();
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            try (InputStream in = new FileInputStream(source)) {
                writeDownloadsFromStream(context, downloadsFolder, path, in, md, totalBytes, null, null);
            }
            return;
        }
        if (isFileUri(storageUri)) {
            File target = resolveLegacyFile(storageUri, path, true);
            File parent = target.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
                throw new Exception("Could not create directory");
            }
            File tmp = File.createTempFile("inpx-import-", ".tmp", parent);
            try {
                try (InputStream in = new FileInputStream(source);
                     OutputStream out = new FileOutputStream(tmp)) {
                    copyStream(in, out);
                }
                if (!tmp.renameTo(target)) throw new Exception("Could not finalize imported file");
            } finally {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
            return;
        }
        try (InputStream in = new FileInputStream(source)) {
            writeSafFromStream(context, storageUri, path, in, md, totalBytes, null, null);
        } catch (SecurityException se) {
            throw permissionRevokedError();
        } catch (Exception safErr) {
            try {
                deleteSafFile(context, storageUri, path);
            } catch (Exception ignored) {
                /* best-effort cleanup of a partially written import */
            }
            String fallbackFolder = downloadsFolderFromSafUri(storageUri);
            if (fallbackFolder != null) {
                try (InputStream fallbackIn = new FileInputStream(source)) {
                    writeDownloadsFromStream(context, fallbackFolder, path, fallbackIn, md, totalBytes, null, null);
                }
                return;
            }
            if (!hasStorageAccess(context, storageUri)) {
                throw permissionRevokedError();
            }
            throw safErr;
        }
    }

    /**
     * App-private image cache under {@code files/image-cache/}.
     * Independent of SAF/Downloads — reliable offline cover/portrait storage.
     * Cap matches JS IDB cover LRU (~400 files) so browsing does not fill internal storage.
     */
    private static final int MAX_APP_IMAGE_CACHE_FILES = 400;

    private static File appImageCacheRoot(Context context) throws Exception {
        File dir = new File(context.getFilesDir(), "image-cache");
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new Exception("Could not create image cache directory");
        }
        return dir;
    }

    private static File resolveAppCacheFile(Context context, String relativePath) throws Exception {
        if (relativePath == null || relativePath.isEmpty() || relativePath.contains("..")) {
            throw new Exception("Invalid cache path");
        }
        File root = appImageCacheRoot(context);
        String normalized = relativePath.replace('\\', '/');
        while (normalized.startsWith("/")) {
            normalized = normalized.substring(1);
        }
        File file = new File(root, normalized.replace('/', File.separatorChar));
        String rootPath = root.getCanonicalPath();
        String filePath = file.getCanonicalPath();
        if (!filePath.equals(rootPath) && !filePath.startsWith(rootPath + File.separator)) {
            throw new Exception("Invalid cache path");
        }
        return file;
    }

    private static void collectAppCacheFiles(File dir, ArrayList<File> out) {
        File[] kids = dir.listFiles();
        if (kids == null) return;
        for (File f : kids) {
            if (f.isDirectory()) {
                collectAppCacheFiles(f, out);
            } else if (f.isFile() && !f.getName().endsWith(".tmp")) {
                out.add(f);
            }
        }
    }

    /** Drop oldest files by mtime when the image cache exceeds the cap. */
    private static synchronized void trimAppImageCache(Context context) {
        try {
            File root = appImageCacheRoot(context);
            ArrayList<File> files = new ArrayList<>();
            collectAppCacheFiles(root, files);
            if (files.size() <= MAX_APP_IMAGE_CACHE_FILES) return;
            Collections.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            int toDelete = files.size() - MAX_APP_IMAGE_CACHE_FILES;
            for (int i = 0; i < toDelete; i++) {
                //noinspection ResultOfMethodCallIgnored
                files.get(i).delete();
            }
        } catch (Exception ignored) {
            /* best-effort */
        }
    }

    public static boolean appCacheFileExists(Context context, String relativePath) {
        try {
            File file = resolveAppCacheFile(context, relativePath);
            if (!file.isFile() || file.length() <= 0) return false;
            //noinspection ResultOfMethodCallIgnored
            file.setLastModified(System.currentTimeMillis());
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    public static void writeAppCacheFile(Context context, String relativePath, byte[] bytes)
        throws Exception {
        File file = resolveAppCacheFile(context, relativePath);
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
            throw new Exception("Could not create cache subdirectory");
        }
        // Temp file + rename: a crash or a full disk must never leave a truncated
        // cover at the final path — appCacheFileExists accepts any non-empty file.
        File tmp = File.createTempFile("img-", ".tmp", parent);
        try {
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(bytes != null ? bytes : new byte[0]);
            }
            if (!tmp.renameTo(file)) throw new Exception("Could not finalize cache file");
        } finally {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
        //noinspection ResultOfMethodCallIgnored
        file.setLastModified(System.currentTimeMillis());
        trimAppImageCache(context);
    }

    public static byte[] readAppCacheFile(Context context, String relativePath) throws Exception {
        File file = resolveAppCacheFile(context, relativePath);
        if (!file.isFile()) {
            throw new Exception("Cache file not found");
        }
        byte[] bytes;
        try (FileInputStream in = new FileInputStream(file)) {
            bytes = readStreamBytes(in);
        }
        // Touch for LRU so frequently shown covers survive trim.
        //noinspection ResultOfMethodCallIgnored
        file.setLastModified(System.currentTimeMillis());
        return bytes;
    }

    public static void deleteAppCacheFile(Context context, String relativePath) {
        try {
            File file = resolveAppCacheFile(context, relativePath);
            if (file.isFile()) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        } catch (Exception ignored) {
            /* best-effort */
        }
    }

    /** Max image size when caching covers/portraits via HTTP (guard against corrupt huge responses). */
    private static final long MAX_APP_CACHE_DOWNLOAD_BYTES = 5L * 1024L * 1024L;

    public interface DownloadProgressListener {
        void onProgress(long loaded, long total);
    }

    public static final class StorageDownloadResult {
        public final long bytesWritten;
        public final String digestSha256;
        public final int statusCode;

        public StorageDownloadResult(long bytesWritten, String digestSha256, int statusCode) {
            this.bytesWritten = bytesWritten;
            this.digestSha256 = digestSha256;
            this.statusCode = statusCode;
        }
    }

    /** Per-job cancellation flag shared by the plugin bridge and the worker thread. */
    public static final class DownloadCancelToken {
        private volatile boolean cancelled;

        public void cancel() {
            cancelled = true;
        }

        public boolean isCancelled() {
            return cancelled;
        }
    }

    private static final ConcurrentHashMap<String, HttpURLConnection> ACTIVE_DOWNLOADS =
        new ConcurrentHashMap<>();

    private static final java.util.concurrent.atomic.AtomicLong TEMP_FILE_SEQ =
        new java.util.concurrent.atomic.AtomicLong();

    /** MediaStore URI for recently written Download/* files (scoped storage — no direct disk path). */
    private static final ConcurrentHashMap<String, Uri> DOWNLOADS_URI_CACHE = new ConcurrentHashMap<>();

    private static String downloadsCacheKey(String baseFolder, String relativePath) throws Exception {
        return baseFolder + "\0" + normalizeRelativePath(relativePath);
    }

    private static void rememberDownloadsUri(String baseFolder, String relativePath, Uri uri) {
        if (uri == null) return;
        try {
            DOWNLOADS_URI_CACHE.put(downloadsCacheKey(baseFolder, relativePath), uri);
        } catch (Exception ignored) {
            /* best-effort */
        }
    }

    private static Uri cachedDownloadsUri(String baseFolder, String relativePath) {
        try {
            return DOWNLOADS_URI_CACHE.get(downloadsCacheKey(baseFolder, relativePath));
        } catch (Exception ignored) {
            return null;
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static long mediaUriSize(Context context, Uri uri) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
            if (pfd == null) throw new Exception("Could not open file");
            long size = pfd.getStatSize();
            if (size >= 0) return size;
        }
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new Exception("Could not open file");
            return streamLength(in);
        }
    }

    public static void cancelActiveDownload(String jobId) {
        if (jobId == null || jobId.isEmpty()) return;
        HttpURLConnection conn = ACTIVE_DOWNLOADS.remove(jobId);
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
                /* best-effort */
            }
        }
    }

    public static String getAppCacheAbsolutePath(Context context, String relativePath) throws Exception {
        File file = resolveAppCacheFile(context, relativePath);
        if (file.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            file.setLastModified(System.currentTimeMillis());
        }
        return file.getAbsolutePath();
    }

    /** App-private copies of large SAF books — file URL instead of base64 through the JS bridge. */
    private static final int MAX_BOOK_CACHE_FILES = 4;

    private static File bookCacheRoot(Context context) throws Exception {
        File dir = new File(context.getFilesDir(), "book-cache");
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new Exception("Could not create book cache directory");
        }
        return dir;
    }

    private static void trimBookCache(Context context) {
        try {
            File root = bookCacheRoot(context);
            File[] kids = root.listFiles();
            if (kids == null || kids.length <= MAX_BOOK_CACHE_FILES) return;
            ArrayList<File> files = new ArrayList<>();
            for (File f : kids) {
                if (f.isFile() && !f.getName().endsWith(".tmp")) files.add(f);
            }
            if (files.size() <= MAX_BOOK_CACHE_FILES) return;
            Collections.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            int toDelete = files.size() - MAX_BOOK_CACHE_FILES;
            for (int i = 0; i < toDelete; i++) {
                //noinspection ResultOfMethodCallIgnored
                files.get(i).delete();
            }
        } catch (Exception ignored) {
            /* best-effort */
        }
    }

    /**
     * Stream a library file into {@code files/book-cache/} (64 KiB buffer, no full-file byte[]).
     * Reuses an existing copy when the size still matches.
     */
    public static String copyStorageFileToBookCache(
        Context context,
        String storageUri,
        String relativePath
    ) throws Exception {
        requireStorageAccess(context, storageUri);
        String safe = normalizeRelativePath(relativePath);
        String name = safe;
        int slash = safe.lastIndexOf('/');
        if (slash >= 0) name = safe.substring(slash + 1);
        String ext = "";
        int dot = name.lastIndexOf('.');
        if (dot >= 0 && dot < name.length() - 1) {
            ext = name.substring(dot);
            if (ext.length() > 8) ext = "";
            ext = ext.replaceAll("[^A-Za-z0-9.]", "");
        }
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        md.update(storageUri.getBytes(StandardCharsets.UTF_8));
        md.update((byte) 0);
        md.update(safe.getBytes(StandardCharsets.UTF_8));
        String key = digestHex(md).substring(0, 24) + ext;
        File dest = new File(bookCacheRoot(context), key);

        synchronized (BOOK_CACHE_LOCKS[(key.hashCode() & Integer.MAX_VALUE) % BOOK_CACHE_LOCKS.length]) {
            long sourceSize = -1;
            try {
                sourceSize = getStorageFileSize(context, storageUri, relativePath);
            } catch (Exception ignored) {
                /* copy anyway */
            }
            long sourceModified = getStorageFileModified(context, storageUri, relativePath);
            File stamp = new File(dest.getAbsolutePath() + ".mtime");
            if (dest.isFile() && sourceSize > 0 && dest.length() == sourceSize
                    && sourceModified > 0 && stampMatches(stamp, sourceModified)) {
                //noinspection ResultOfMethodCallIgnored
                dest.setLastModified(System.currentTimeMillis());
                return dest.getAbsolutePath();
            }

            File tmp = File.createTempFile("book-", ".tmp", dest.getParentFile());
            try (InputStream input = openStorageInputStreamWithRetry(context, storageUri, relativePath);
                    FileOutputStream out = new FileOutputStream(tmp)) {
                if (input == null) throw new Exception("File not found");
                byte[] buf = new byte[65536];
                int read;
                while ((read = input.read(buf)) != -1) {
                    out.write(buf, 0, read);
                }
                out.getFD().sync();
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                throw e;
            }
            if (!tmp.renameTo(dest)) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                throw new Exception("Could not finalize cached book");
            }
            if (sourceModified > 0) writeStamp(stamp, sourceModified);
            trimBookCache(context);
            return dest.getAbsolutePath();
        }
    }

    private static final Object[] BOOK_CACHE_LOCKS = new Object[16];
    static {
        java.util.Arrays.setAll(BOOK_CACHE_LOCKS, i -> new Object());
    }

    private static boolean stampMatches(File stamp, long modified) {
        if (!stamp.isFile()) return false;
        try (FileInputStream in = new FileInputStream(stamp)) {
            byte[] buf = new byte[32];
            int n = in.read(buf);
            if (n <= 0) return false;
            String text = new String(buf, 0, n, StandardCharsets.UTF_8).trim();
            return text.equals(Long.toString(modified));
        } catch (Exception e) {
            return false;
        }
    }

    private static void writeStamp(File stamp, long modified) {
        try (FileOutputStream out = new FileOutputStream(stamp)) {
            out.write(Long.toString(modified).getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (Exception ignored) {
            /* next open recopies */
        }
    }

    /** 0 when the provider has no mtime — caller must not reuse the cache. */
    public static long getStorageFileModified(Context context, String storageUri, String path) {
        try {
            requireStorageAccess(context, storageUri);
            String downloadsFolder = effectiveDownloadsFolder(storageUri);
            if (downloadsFolder != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    Uri uri = resolveDownloadsUri(context, downloadsFolder, path);
                    if (uri != null) {
                        try (android.database.Cursor cursor = context.getContentResolver().query(
                                uri,
                                new String[]{android.provider.MediaStore.MediaColumns.DATE_MODIFIED},
                                null,
                                null,
                                null
                        )) {
                            if (cursor != null && cursor.moveToFirst()) {
                                long seconds = cursor.getLong(0);
                                if (seconds > 0) return seconds * 1000L;
                            }
                        }
                    }
                }
                File disk = resolveDownloadsDiskFile(downloadsFolder, path);
                if (hasDownloadAlias(context, downloadsFolder, path)) return 0;
                if (disk.isFile()) return disk.lastModified();
                return 0;
            }
            if (isFileUri(storageUri)) {
                File file = resolveLegacyFile(storageUri, path, false);
                return file.isFile() ? file.lastModified() : 0;
            }
            DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(storageUri));
            DocumentFile file = resolveSafPath(root, path, false);
            if (file == null || !file.exists()) return 0;
            return file.lastModified();
        } catch (Exception e) {
            return 0;
        }
    }

    public static long getStorageFileSize(Context context, String storageUri, String path) throws Exception {
        requireStorageAccess(context, storageUri);
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                Uri uri = resolveDownloadsUri(context, downloadsFolder, path);
                if (uri != null) {
                    return mediaUriSize(context, uri);
                }
            }
            File disk = resolveDownloadsDiskFile(downloadsFolder, path);
            if (!hasDownloadAlias(context, downloadsFolder, path) && disk.isFile()) return disk.length();
            throw new Exception("File not found");
        }
        if (isFileUri(storageUri)) {
            File file = resolveLegacyFile(storageUri, path, false);
            if (!file.isFile()) throw new Exception("File not found");
            return file.length();
        }
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(storageUri));
        DocumentFile file = resolveSafPath(root, path, false);
        if (file == null || !file.exists()) throw new Exception("File not found");
        return file.length();
    }

    public static StorageDownloadResult computeStorageFileDigest(
        Context context,
        String storageUri,
        String path
    ) throws Exception {
        requireStorageAccess(context, storageUri);
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        long size = 0;
        InputStream in = openStorageInputStreamWithRetry(context, storageUri, path);
        if (in == null) throw new Exception("File not found");
        try (InputStream input = in) {
            byte[] buf = new byte[8192];
            int read;
            while ((read = input.read(buf)) != -1) {
                md.update(buf, 0, read);
                size += read;
            }
        }
        return new StorageDownloadResult(size, digestHex(md), 200);
    }

    /** Read up to maxBytes from a stored book file (magic-byte validation). */
    public static byte[] readStorageFileHeader(
        Context context,
        String storageUri,
        String path,
        int maxBytes
    ) throws Exception {
        requireStorageAccess(context, storageUri);
        InputStream in = openStorageInputStreamWithRetry(context, storageUri, path);
        if (in == null) throw new Exception("File not found");
        try (InputStream input = in) {
            byte[] buf = new byte[Math.max(1, maxBytes)];
            int read = input.read(buf);
            if (read <= 0) return new byte[0];
            if (read == buf.length) return buf;
            byte[] out = new byte[read];
            System.arraycopy(buf, 0, out, 0, read);
            return out;
        }
    }

    public static StorageDownloadResult downloadUrlToAppCache(
        Context context,
        String url,
        String relativePath,
        Map<String, String> headers
    ) throws Exception {
        HttpURLConnection conn = openUrlConnection(url, headers, "Accept", "image/*");
        try {
            int code = conn.getResponseCode();
            if (code == 206) {
                throw new Exception("HTTP 206 Partial Content");
            }
            if (code == 404) {
                return new StorageDownloadResult(0, "", 404);
            }
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }
            long total = conn.getContentLengthLong();
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            File file = resolveAppCacheFile(context, relativePath);
            File parent = file.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
                throw new Exception("Could not create cache subdirectory");
            }
            long written = 0;
            File tmp = File.createTempFile("image-", ".tmp", parent);
            try {
                try (
                    InputStream in = conn.getInputStream();
                    FileOutputStream out = new FileOutputStream(tmp)
                ) {
                    byte[] buf = new byte[8192];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        written += read;
                        if (written > MAX_APP_CACHE_DOWNLOAD_BYTES) {
                            throw new Exception("Image too large");
                        }
                        out.write(buf, 0, read);
                        md.update(buf, 0, read);
                    }
                    out.flush();
                }
                if (written < 32 || (total >= 0 && written != total)) throw new Exception("Incomplete image");
                if (!tmp.renameTo(file)) throw new Exception("Could not finalize cache file");
            } finally {
                tmp.delete();
            }
            file.setLastModified(System.currentTimeMillis());
            trimAppImageCache(context);
            return new StorageDownloadResult(written, digestHex(md), code);
        } finally {
            conn.disconnect();
        }
    }

    public static StorageDownloadResult downloadUrlToStorage(
        Context context,
        String url,
        String storageUri,
        String path,
        Map<String, String> headers,
        String jobId,
        DownloadProgressListener listener
    ) throws Exception {
        return downloadUrlToStorage(
            context,
            url,
            storageUri,
            path,
            headers,
            jobId,
            listener,
            null
        );
    }

    public static StorageDownloadResult downloadUrlToStorage(
        Context context,
        String url,
        String storageUri,
        String path,
        Map<String, String> headers,
        String jobId,
        DownloadProgressListener listener,
        DownloadCancelToken cancelToken
    ) throws Exception {
        requireStorageAccess(context, storageUri);
        checkNotCancelled(cancelToken);
        if (jobId != null && !jobId.isEmpty()) {
            // Replace any stale connection for this job (e.g. remount race).
            cancelActiveDownload(jobId);
        }
        HttpURLConnection conn = openUrlConnection(url, headers, "Accept", "*/*");
        if (jobId != null && !jobId.isEmpty()) {
            ACTIVE_DOWNLOADS.put(jobId, conn);
        }
        try {
            checkNotCancelled(cancelToken);
            int code = conn.getResponseCode();
            if (code == 206) {
                throw new Exception("HTTP 206 Partial Content");
            }
            if (code < 200 || code >= 300) {
                String detail = "";
                try (InputStream err = conn.getErrorStream()) {
                    if (err != null) {
                        byte[] buf = readStreamBytes(err);
                        if (buf.length > 0) {
                            detail = new String(buf, 0, Math.min(buf.length, 120), StandardCharsets.UTF_8).trim();
                        }
                    }
                } catch (Exception ignored) {
                    /* ignore */
                }
                if (!detail.isEmpty()) {
                    throw new Exception("HTTP " + code + " — " + detail);
                }
                throw new Exception("HTTP " + code);
            }
            checkNotCancelled(cancelToken);
            long total = conn.getContentLengthLong();
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream in = conn.getInputStream()) {
                long written = writeStorageFromStream(
                    context,
                    storageUri,
                    path,
                    in,
                    md,
                    total,
                    listener,
                    cancelToken
                );
                return new StorageDownloadResult(written, digestHex(md), code);
            }
        } finally {
            if (jobId != null && !jobId.isEmpty()) {
                ACTIVE_DOWNLOADS.remove(jobId, conn);
            }
            conn.disconnect();
        }
    }

    private static HttpURLConnection openUrlConnection(
        String url,
        Map<String, String> headers,
        String extraHeaderName,
        String extraHeaderValue
    ) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(20_000);
        conn.setReadTimeout(120_000);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty(extraHeaderName, extraHeaderValue);
        if (headers != null) {
            for (Map.Entry<String, String> e : headers.entrySet()) {
                if (e.getKey() != null && e.getValue() != null) {
                    conn.setRequestProperty(e.getKey(), e.getValue());
                }
            }
        }
        return conn;
    }

    /** MediaStore rows can lag briefly after IS_PENDING=0; disk mirror is immediate. */
    private static InputStream openStorageInputStreamWithRetry(Context context, String storageUri, String path)
        throws Exception {
        Exception last = null;
        for (int attempt = 0; attempt < 8; attempt++) {
            try {
                InputStream in = openStorageInputStream(context, storageUri, path);
                if (in != null) return in;
            } catch (Exception e) {
                last = e;
            }
            if (attempt < 7) {
                try {
                    Thread.sleep(40L * (attempt + 1));
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw new Exception("Interrupted while opening file");
                }
            }
        }
        if (last != null) throw last;
        return null;
    }

    private static InputStream openStorageInputStream(Context context, String storageUri, String path)
        throws Exception {
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                return openDownloadsInputStream(context, downloadsFolder, path);
            }
            File disk = resolveDownloadsDiskFile(downloadsFolder, path);
            if (canReadDownloadsDiskFile(disk)) return new FileInputStream(disk);
            return null;
        }
        if (isFileUri(storageUri)) {
            File file = resolveLegacyFile(storageUri, path, false);
            if (!file.isFile()) return null;
            return new FileInputStream(file);
        }
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(storageUri));
        DocumentFile file = resolveSafPath(root, path, false);
        if (file == null || !file.exists()) return null;
        try {
            return context.getContentResolver().openInputStream(file.getUri());
        } catch (SecurityException se) {
            throw permissionRevokedError();
        }
    }

    private static long streamLength(InputStream in) throws Exception {
        byte[] buf = new byte[8192];
        long total = 0;
        int read;
        while ((read = in.read(buf)) != -1) {
            total += read;
        }
        return total;
    }

    private static long writeStorageFromStream(
        Context context,
        String storageUri,
        String path,
        InputStream in,
        MessageDigest md,
        long totalHint,
        DownloadProgressListener listener,
        DownloadCancelToken cancelToken
    ) throws Exception {
        CountingInputStream counted = new CountingInputStream(in);
        String downloadsFolder = effectiveDownloadsFolder(storageUri);
        if (downloadsFolder != null) {
            return writeDownloadsFromStream(
                context,
                downloadsFolder,
                path,
                counted,
                md,
                totalHint,
                listener,
                cancelToken
            );
        }
        if (isFileUri(storageUri)) {
            return writeLegacyFromStream(storageUri, path, counted, md, totalHint, listener, cancelToken);
        }
        try {
            return writeSafFromStream(context, storageUri, path, counted, md, totalHint, listener, cancelToken);
        } catch (SecurityException se) {
            throw permissionRevokedError();
        } catch (Exception safErr) {
            // Never replay a stream that already supplied bytes (or a cancelled/failed body).
            if (counted.count > 0) throw safErr;
            String fallbackFolder = downloadsFolderFromSafUri(storageUri);
            if (fallbackFolder != null) {
                return writeDownloadsFromStream(
                    context,
                    fallbackFolder,
                    path,
                    counted,
                    md,
                    totalHint,
                    listener,
                    cancelToken
                );
            }
            if (!hasStorageAccess(context, storageUri)) {
                throw permissionRevokedError();
            }
            throw safErr;
        }
    }

    private static void checkNotCancelled(DownloadCancelToken cancelToken) throws Exception {
        if (cancelToken != null && cancelToken.isCancelled()) {
            throw new Exception("Download cancelled");
        }
    }

    private static String tempSiblingPath(String relativePath) throws Exception {
        String safe = normalizeRelativePath(relativePath);
        int slash = safe.lastIndexOf('/');
        String parent = slash >= 0 ? safe.substring(0, slash + 1) : "";
        return parent + ".inpx-tmp-" + System.nanoTime() + "-"
            + TEMP_FILE_SEQ.incrementAndGet() + ".part";
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private static long writeDownloadsFromStream(
        Context context,
        String baseFolder,
        String relativePath,
        InputStream in,
        MessageDigest md,
        long totalHint,
        DownloadProgressListener listener,
        DownloadCancelToken cancelToken
    ) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        Uri existing = findDownloadsUri(context, baseFolder, relativePath);
        String mimeType = mimeForPath(relativePath);

        if (existing != null) {
            ContentValues tempValues = new ContentValues();
            tempValues.put(
                MediaStore.MediaColumns.DISPLAY_NAME,
                ".inpx-tmp-" + System.nanoTime() + "-" + TEMP_FILE_SEQ.incrementAndGet() + ".part"
            );
            tempValues.put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream");
            tempValues.put(MediaStore.MediaColumns.RELATIVE_PATH, downloadsRelativeDir(baseFolder, relativePath));
            tempValues.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri tempUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, tempValues);
            if (tempUri == null) throw new Exception("Could not create temporary download");
            try {
                long written;
                try (OutputStream stagedOut = resolver.openOutputStream(tempUri)) {
                    if (stagedOut == null) throw new Exception("Could not open output stream");
                    written = copyStreamDigestProgress(in, stagedOut, md, totalHint, listener);
                }
                // Only touch the existing MediaStore row once the whole body is staged,
                // so cancellation/failure never truncates the previous book.
                checkNotCancelled(cancelToken);
                try (InputStream stagedIn = resolver.openInputStream(tempUri)) {
                    if (stagedIn == null) throw new Exception("Could not open temporary download");
                    try (OutputStream mediaOut = resolver.openOutputStream(existing, "wt")) {
                        if (mediaOut == null) throw new Exception("Could not open output stream");
                        copyRawStream(stagedIn, mediaOut);
                    }
                }
                try {
                    ContentValues fixMime = new ContentValues();
                    fixMime.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                    resolver.update(existing, fixMime, null, null);
                } catch (Exception ignored) {
                    /* keep canonical row even if MIME update is unsupported */
                }
                rememberDownloadsUri(baseFolder, relativePath, existing);
                return written;
            } finally {
                try {
                    resolver.delete(tempUri, null, null);
                } catch (Exception ignored) {
                    /* best-effort cleanup of hidden staging row */
                }
            }
        }

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileNameFromPath(relativePath));
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, downloadsRelativeDir(baseFolder, relativePath));
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            throw new Exception("Could not create file");
        }

        long written;
        try {
            try (OutputStream mediaOut = resolver.openOutputStream(uri)) {
                if (mediaOut == null) throw new Exception("Could not open output stream");
                written = copyStreamDigestProgress(in, mediaOut, md, totalHint, listener);
            }
            checkNotCancelled(cancelToken);
            ContentValues publish = new ContentValues();
            publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, publish, null, null);
            rememberPublishedDownload(context, baseFolder, relativePath, uri);
        } catch (Exception writeErr) {
            try {
                resolver.delete(uri, null, null);
            } catch (Exception ignored) { /* best-effort */ }
            throw writeErr;
        }
        return written;
    }

    private static long writeLegacyFromStream(
        String storageUri,
        String path,
        InputStream in,
        MessageDigest md,
        long totalHint,
        DownloadProgressListener listener,
        DownloadCancelToken cancelToken
    ) throws Exception {
        File file = resolveLegacyFile(storageUri, path, true);
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
            throw new Exception("Could not create directory");
        }
        File tmp = new File(
            parent,
            ".inpx-tmp-" + System.nanoTime() + "-" + TEMP_FILE_SEQ.incrementAndGet() + ".part"
        );
        try {
            long written;
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                written = copyStreamDigestProgress(in, out, md, totalHint, listener);
                out.getFD().sync();
            }
            checkNotCancelled(cancelToken);
            if (!tmp.renameTo(file)) {
                throw new Exception("Could not finalize download");
            }
            return written;
        } finally {
            if (tmp.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
        }
    }

    private static long writeSafFromStream(
        Context context,
        String treeUri,
        String path,
        InputStream in,
        MessageDigest md,
        long totalHint,
        DownloadProgressListener listener,
        DownloadCancelToken cancelToken
    ) throws Exception {
        DocumentFile root = DocumentFile.fromTreeUri(context, Uri.parse(treeUri));
        if (root == null) throw new Exception("Could not open storage folder");
        String safe = normalizeRelativePath(path);
        DocumentFile tmp = resolveSafPath(root, tempSiblingPath(safe), true);
        if (tmp == null) throw new Exception("Could not create temporary file");
        try {
            long written;
            try (OutputStream out = context.getContentResolver().openOutputStream(tmp.getUri(), "wt")) {
                if (out == null) throw new Exception("Could not open output stream");
                written = copyStreamDigestProgress(in, out, md, totalHint, listener);
            }
            checkNotCancelled(cancelToken);
            DocumentFile existing = resolveSafPath(root, safe, false);
            boolean createdTarget = false;
            DocumentFile dest = existing;
            if (dest == null) {
                dest = resolveSafPath(root, safe, true);
                if (dest == null) throw new Exception("Could not create file");
                createdTarget = true;
            }
            try (InputStream staged = context.getContentResolver().openInputStream(tmp.getUri())) {
                if (staged == null) throw new Exception("Could not open temporary file");
                try (OutputStream finalOut = context.getContentResolver().openOutputStream(dest.getUri(), "wt")) {
                    if (finalOut == null) throw new Exception("Could not open output stream");
                    copyRawStream(staged, finalOut);
                }
            } catch (Exception commitErr) {
                if (createdTarget) {
                    try {
                        //noinspection ResultOfMethodCallIgnored
                        dest.delete();
                    } catch (Exception ignored) {
                        /* best-effort cleanup */
                    }
                }
                throw commitErr;
            }
            return written;
        } finally {
            try {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            } catch (Exception ignored) {
                /* best-effort cleanup */
            }
        }
    }

    private static void copyRawStream(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[65536];
        int read;
        while ((read = in.read(buf)) != -1) {
            out.write(buf, 0, read);
        }
        out.flush();
    }

    private static final class CountingInputStream extends InputStream {
        private final InputStream in;
        long count;

        CountingInputStream(InputStream in) {
            this.in = in;
        }

        @Override
        public int read() throws IOException {
            int b = in.read();
            if (b >= 0) count++;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            int n = in.read(b, off, len);
            if (n > 0) count += n;
            return n;
        }
    }

    private static long copyStreamDigestProgress(
        InputStream in,
        OutputStream out,
        MessageDigest md,
        long totalHint,
        DownloadProgressListener listener
    ) throws Exception {
        return copyStreamDigestProgressDual(in, out, null, md, totalHint, listener);
    }

    private static long copyStreamDigestProgressDual(
        InputStream in,
        OutputStream primaryOut,
        OutputStream mirrorOut,
        MessageDigest md,
        long totalHint,
        DownloadProgressListener listener
    ) throws Exception {
        byte[] buf = new byte[8192];
        long written = 0;
        int read;
        long lastNotifyBytes = 0;
        long lastNotifyMs = 0;
        while ((read = in.read(buf)) != -1) {
            primaryOut.write(buf, 0, read);
            if (mirrorOut != null) {
                mirrorOut.write(buf, 0, read);
            }
            md.update(buf, 0, read);
            written += read;
            if (listener != null) {
                long now = System.currentTimeMillis();
                if (written - lastNotifyBytes >= 524288 || now - lastNotifyMs >= 300) {
                    listener.onProgress(written, totalHint > 0 ? totalHint : written);
                    lastNotifyBytes = written;
                    lastNotifyMs = now;
                }
            }
        }
        if (totalHint >= 0 && written != totalHint) {
            throw new Exception("Incomplete download: expected " + totalHint + " bytes, got " + written);
        }
        primaryOut.flush();
        if (mirrorOut != null) {
            mirrorOut.flush();
        }
        if (listener != null) {
            listener.onProgress(written, totalHint > 0 ? totalHint : written);
        }
        return written;
    }

    private static String digestHex(MessageDigest md) {
        byte[] d = md.digest();
        StringBuilder sb = new StringBuilder(d.length * 2);
        for (byte b : d) {
            sb.append(String.format(Locale.US, "%02x", b));
        }
        return sb.toString();
    }
}
