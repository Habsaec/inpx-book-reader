package ru.inpx.bookreader;

import android.util.Base64;
import android.os.Environment;
import android.os.StatFs;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import java.io.File;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "BookStorage")
public class BookStoragePlugin extends Plugin {

    /** Must match MAX_CONCURRENT_DOWNLOADS in downloadQueue.ts: otherwise the second native download queues. */
    private final ExecutorService downloadExecutor = Executors.newFixedThreadPool(2, r -> {
        Thread thread = new Thread(r, "inpx-download");
        thread.setPriority(Thread.NORM_PRIORITY - 1);
        return thread;
    });
    private final ExecutorService listExecutor = Executors.newFixedThreadPool(2, r -> {
        Thread thread = new Thread(r, "inpx-dir-list");
        thread.setPriority(Thread.NORM_PRIORITY - 1);
        return thread;
    });
    /** Разбор обложки не должен занимать поток плагина: иначе «Открываем папку» ждёт конец файла. */
    private final ExecutorService coverExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "inpx-cover");
        thread.setPriority(Thread.NORM_PRIORITY - 1);
        return thread;
    });
    private final ExecutorService coverDownloadExecutor = Executors.newFixedThreadPool(4, r -> {
        Thread thread = new Thread(r, "inpx-cover-dl");
        thread.setPriority(Thread.NORM_PRIORITY - 1);
        return thread;
    });
    private final java.util.concurrent.ConcurrentHashMap<String, BookStorageAccess.DownloadCancelToken>
        activeDownloadTokens = new java.util.concurrent.ConcurrentHashMap<>();

    @Override
    protected void handleOnDestroy() {
        downloadExecutor.shutdownNow();
        listExecutor.shutdownNow();
        coverExecutor.shutdownNow();
        coverDownloadExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private static JSObject headersFromCall(PluginCall call) {
        JSObject headersObj = call.getObject("headers");
        JSObject out = new JSObject();
        if (headersObj == null) return out;
        Iterator<String> keys = headersObj.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            String value = headersObj.getString(key);
            if (key != null && value != null) {
                out.put(key, value);
            }
        }
        return out;
    }

    private static java.util.Map<String, String> headersMap(JSObject headersObj) {
        java.util.HashMap<String, String> map = new java.util.HashMap<>();
        if (headersObj == null) return map;
        Iterator<String> keys = headersObj.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            String value = headersObj.getString(key);
            if (key != null && value != null) {
                map.put(key, value);
            }
        }
        return map;
    }

    @PluginMethod
    public void getDefaultStorageDirectory(PluginCall call) {
        try {
            String uri = BookStorageAccess.ensureDefaultStorageUri(getContext());
            JSObject ret = new JSObject();
            ret.put("uri", uri);
            ret.put("label", BookStorageAccess.DEFAULT_LABEL);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void checkAccess(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            if (treeUri == null || treeUri.trim().isEmpty()) {
                call.reject("Missing treeUri");
                return;
            }
            boolean ok = BookStorageAccess.hasStorageAccess(getContext(), treeUri);
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            if (!ok) {
                ret.put("code", "REVOKED");
            }
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void fileExists(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            if (treeUri == null || path == null) {
                call.reject("Missing arguments");
                return;
            }
            boolean exists = BookStorageAccess.fileExists(getContext(), treeUri, path);
            JSObject ret = new JSObject();
            ret.put("exists", exists);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void writeBinaryFile(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            String data = call.getString("data");
            if (treeUri == null || path == null || data == null) {
                call.reject("Missing arguments");
                return;
            }

            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            BookStorageAccess.writeBinaryFile(getContext(), treeUri, path, bytes);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void writeTextFile(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            String content = call.getString("content");
            if (treeUri == null || path == null || content == null) {
                call.reject("Missing arguments");
                return;
            }

            BookStorageAccess.writeTextFile(getContext(), treeUri, path, content);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void readTextFile(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            if (treeUri == null || path == null) {
                call.reject("Missing arguments");
                return;
            }

            String content = BookStorageAccess.readTextFile(getContext(), treeUri, path);
            JSObject ret = new JSObject();
            ret.put("content", content);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void readBinaryFile(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            if (treeUri == null || path == null) {
                call.reject("Missing arguments");
                return;
            }

            byte[] bytes = BookStorageAccess.readBinaryFile(getContext(), treeUri, path);
            JSObject ret = new JSObject();
            ret.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            call.resolve(ret);
        } catch (OutOfMemoryError oom) {
            call.reject(UiLocale.str(getContext(), R.string.error_file_too_large));
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            if (treeUri == null || path == null) {
                call.reject("Missing arguments");
                return;
            }

            BookStorageAccess.deleteFile(getContext(), treeUri, path);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void importContentUri(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String contentUri = call.getString("contentUri");
            if (treeUri == null || contentUri == null) {
                call.reject("Missing arguments");
                return;
            }
            String path = BookStorageAccess.importContentUri(getContext(), treeUri, contentUri);
            JSObject ret = new JSObject();
            ret.put("relativePath", path);
            call.resolve(ret);
        } catch (OutOfMemoryError oom) {
            call.reject(UiLocale.str(getContext(), R.string.error_file_too_large));
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void getAvailableBytes(PluginCall call) {
        try {
            File path = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (path == null || (!path.exists() && !path.mkdirs())) {
                path = Environment.getDataDirectory();
            }
            StatFs stat = new StatFs(path.getPath());
            long bytes = stat.getAvailableBlocksLong() * stat.getBlockSizeLong();
            JSObject ret = new JSObject();
            ret.put("bytes", bytes);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    /** App-private cover/portrait cache (files/image-cache), not SAF. */
    @PluginMethod
    public void appCacheFileExists(PluginCall call) {
        try {
            String path = call.getString("path");
            if (path == null) {
                call.reject("Missing path");
                return;
            }
            JSObject ret = new JSObject();
            ret.put("exists", BookStorageAccess.appCacheFileExists(getContext(), path));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void writeAppCacheFile(PluginCall call) {
        try {
            String path = call.getString("path");
            String data = call.getString("data");
            if (path == null || data == null) {
                call.reject("Missing arguments");
                return;
            }
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            BookStorageAccess.writeAppCacheFile(getContext(), path, bytes);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void readAppCacheFile(PluginCall call) {
        try {
            String path = call.getString("path");
            if (path == null) {
                call.reject("Missing path");
                return;
            }
            byte[] bytes = BookStorageAccess.readAppCacheFile(getContext(), path);
            JSObject ret = new JSObject();
            ret.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void deleteAppCacheFile(PluginCall call) {
        try {
            String path = call.getString("path");
            if (path == null) {
                call.reject("Missing path");
                return;
            }
            BookStorageAccess.deleteAppCacheFile(getContext(), path);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void getAppCacheFilePath(PluginCall call) {
        try {
            String path = call.getString("path");
            if (path == null) {
                call.reject("Missing path");
                return;
            }
            String absolutePath = BookStorageAccess.getAppCacheAbsolutePath(getContext(), path);
            JSObject ret = new JSObject();
            ret.put("absolutePath", absolutePath);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    private boolean submitStorageTask(PluginCall call, java.util.concurrent.Executor executor,
            java.util.function.Consumer<android.content.Context> task) {
        android.content.Context context = getContext();
        if (context == null) {
            call.reject("Storage plugin closed");
            return false;
        }
        android.content.Context appContext = context.getApplicationContext();
        try {
            executor.execute(() -> task.accept(appContext));
            return true;
        } catch (java.util.concurrent.RejectedExecutionException error) {
            call.reject("Storage plugin closed", error);
            return false;
        }
    }

    @PluginMethod
    public void downloadUrlToAppCache(PluginCall call) {
        String url = call.getString("url");
        String path = call.getString("path");
        if (url == null || path == null) {
            call.reject("Missing arguments");
            return;
        }
        java.util.Map<String, String> headers = headersMap(headersFromCall(call));
        submitStorageTask(call, coverDownloadExecutor, context -> {
            try {
                BookStorageAccess.StorageDownloadResult result = BookStorageAccess.downloadUrlToAppCache(
                    context,
                    url,
                    path,
                    headers
                );
                JSObject ret = new JSObject();
                ret.put("bytesWritten", result.bytesWritten);
                ret.put("digestSha256", result.digestSha256);
                ret.put("statusCode", result.statusCode);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void downloadUrlToStorage(PluginCall call) {
        String url = call.getString("url");
        String treeUri = call.getString("treeUri");
        String path = call.getString("path");
        String jobId = call.getString("jobId");
        if (url == null || treeUri == null || path == null) {
            call.reject("Missing arguments");
            return;
        }
        final java.util.Map<String, String> headers = headersMap(headersFromCall(call));
        final String effectiveJobId = jobId != null && !jobId.isEmpty() ? jobId : null;
        final BookStorageAccess.DownloadCancelToken cancelToken =
            effectiveJobId != null ? new BookStorageAccess.DownloadCancelToken() : null;
        if (effectiveJobId != null) {
            BookStorageAccess.DownloadCancelToken previous =
                activeDownloadTokens.put(effectiveJobId, cancelToken);
            if (previous != null) {
                previous.cancel();
                BookStorageAccess.cancelActiveDownload(effectiveJobId);
            }
        }
        boolean submitted = submitStorageTask(call, downloadExecutor, context -> {
            try {
                if (cancelToken != null && cancelToken.isCancelled()) {
                    throw new Exception("Download cancelled");
                }
                BookStorageAccess.StorageDownloadResult result = BookStorageAccess.downloadUrlToStorage(
                    context,
                    url,
                    treeUri,
                    path,
                    headers,
                    jobId,
                    (loaded, total) -> {
                        JSObject progress = new JSObject();
                        progress.put("jobId", jobId != null ? jobId : "");
                        progress.put("loaded", loaded);
                        progress.put("total", total);
                        notifyListeners("storageDownloadProgress", progress);
                    },
                    cancelToken
                );
                JSObject ret = new JSObject();
                ret.put("bytesWritten", result.bytesWritten);
                ret.put("digestSha256", result.digestSha256);
                ret.put("statusCode", result.statusCode);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            } finally {
                if (effectiveJobId != null) {
                    activeDownloadTokens.remove(effectiveJobId, cancelToken);
                }
            }
        });
        if (!submitted && effectiveJobId != null) {
            activeDownloadTokens.remove(effectiveJobId, cancelToken);
        }
    }

    @PluginMethod
    public void cancelStorageDownload(PluginCall call) {
        String jobId = call.getString("jobId");
        if (jobId != null && !jobId.isEmpty()) {
            BookStorageAccess.DownloadCancelToken token = activeDownloadTokens.get(jobId);
            if (token != null) token.cancel();
        }
        BookStorageAccess.cancelActiveDownload(jobId);
        call.resolve();
    }

    /**
     * SAF tree the user already granted (even if JS forgot it and fell back to downloads://).
     */
    @PluginMethod
    public void getPersistedDownloadsTree(PluginCall call) {
        String folder = call.getString("folder");
        if (folder == null || folder.isEmpty()) {
            folder = "INPXLibraryReader";
        }
        JSObject ret = new JSObject();
        String tree = BookStorageAccess.findPersistedDownloadsTree(getContext(), folder);
        ret.put("uri", tree);
        call.resolve(ret);
    }

    /**
     * Абсолютный путь файла для downloads-backed деревьев — читалка может тянуть
     * большие книги через Capacitor file-URL без base64-копий через мост (OOM).
     */
    @PluginMethod
    public void getStorageFilePath(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            if (treeUri == null || path == null) {
                call.reject("Missing arguments");
                return;
            }
            String absolute = null;
            String downloadsFolder = BookStorageAccess.effectiveDownloadsFolder(treeUri);
            if (downloadsFolder != null) {
                java.io.File disk = BookStorageAccess.resolveDownloadsDiskFile(downloadsFolder, path);
                if (BookStorageAccess.canReadDownloadsDiskFile(disk)) {
                    absolute = disk.getAbsolutePath();
                }
            }
            JSObject ret = new JSObject();
            ret.put("absolutePath", absolute);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    /**
     * Stream a SAF/Downloads book into app-private cache and return a disk path
     * for Capacitor.convertFileSrc — never base64 the whole file (OOM on 20+ MB).
     */
    @PluginMethod
    public void copyStorageFileToBookCache(PluginCall call) {
        String treeUri = call.getString("treeUri");
        String path = call.getString("path");
        if (treeUri == null || path == null) {
            call.reject("Missing arguments");
            return;
        }
        submitStorageTask(call, listExecutor, context -> {
            try {
                String absolute = BookStorageAccess.copyStorageFileToBookCache(context, treeUri, path);
                JSObject ret = new JSObject();
                ret.put("absolutePath", absolute);
                call.resolve(ret);
            } catch (OutOfMemoryError oom) {
                call.reject(UiLocale.str(context, R.string.error_out_of_memory));
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    /**
     * «Открыть в другом приложении»: форматы, которые встроенная читалка не открывает (DJVU, CBR, RTF,
     * DOCX…). Файл копируется в book-cache (как для читалки) и отдаётся через FileProvider в ACTION_VIEW;
     * нет подходящего приложения — reject с кодом NO_APP.
     */
    @PluginMethod
    public void openWithExternalApp(PluginCall call) {
        String treeUri = call.getString("treeUri");
        String path = call.getString("path");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (treeUri == null || path == null) {
            call.reject("Missing arguments");
            return;
        }
        submitStorageTask(call, listExecutor, context -> {
            try {
                String absolute = BookStorageAccess.copyStorageFileToBookCache(context, treeUri, path);
                Uri uri = FileProvider.getUriForFile(
                    context,
                    context.getPackageName() + ".fileprovider",
                    new File(absolute)
                );
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                android.app.Activity activity = getActivity();
                if (activity == null) throw new IllegalStateException("Activity closed");
                activity.runOnUiThread(() -> {
                    try {
                        activity.startActivity(intent);
                        call.resolve();
                    } catch (ActivityNotFoundException e) {
                        call.reject("No app for " + mimeType, "NO_APP");
                    } catch (Exception e) {
                        call.reject(e.getMessage(), e);
                    }
                });
            } catch (OutOfMemoryError oom) {
                call.reject(UiLocale.str(context, R.string.error_out_of_memory));
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getStorageFileInfo(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            if (treeUri == null || path == null) {
                call.reject("Missing arguments");
                return;
            }
            BookStorageAccess.StorageDownloadResult result = BookStorageAccess.computeStorageFileDigest(
                getContext(),
                treeUri,
                path
            );
            JSObject ret = new JSObject();
            ret.put("size", result.bytesWritten);
            ret.put("digestSha256", result.digestSha256);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void readStorageFileHeader(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path");
            Integer maxBytes = call.getInt("maxBytes", 8);
            if (treeUri == null || path == null) {
                call.reject("Missing arguments");
                return;
            }
            byte[] header = BookStorageAccess.readStorageFileHeader(
                getContext(),
                treeUri,
                path,
                maxBytes != null ? maxBytes : 8
            );
            JSObject ret = new JSObject();
            ret.put("data", Base64.encodeToString(header, Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void extractBookCover(PluginCall call) {
        String treeUri = call.getString("treeUri");
        String path = call.getString("path");
        if (treeUri == null || path == null) {
            call.reject("Missing arguments");
            return;
        }
        android.content.Context context = getContext();
        if (context == null) {
            call.reject("Storage plugin closed");
            return;
        }
        try {
            coverExecutor.execute(() -> {
                try {
                    byte[] cover = BookStorageAccess.extractBookCover(context, treeUri, path);
                    JSObject ret = new JSObject();
                    ret.put("data", cover == null || cover.length < 32
                        ? ""
                        : Base64.encodeToString(cover, Base64.NO_WRAP));
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject(e.getMessage(), e);
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException error) {
            call.reject("Storage plugin closed", error);
        }
    }

    @PluginMethod
    public void extractBookMeta(PluginCall call) {
        String treeUri = call.getString("treeUri");
        String path = call.getString("path");
        if (treeUri == null || path == null) {
            call.reject("Missing arguments");
            return;
        }
        android.content.Context context = getContext();
        if (context == null) {
            call.reject("Storage plugin closed");
            return;
        }
        try {
            coverExecutor.execute(() -> {
                try {
                    BookStorageAccess.BookFileMeta meta = BookStorageAccess.extractBookMeta(context, treeUri, path);
                    JSObject ret = new JSObject();
                    ret.put("title", meta.title);
                    ret.put("author", meta.author);
                    ret.put("series", meta.series);
                    ret.put("seriesNo", meta.seriesNo);
                    ret.put("lang", meta.lang);
                    ret.put("genre", meta.genre);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject(e.getMessage(), e);
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException error) {
            call.reject("Storage plugin closed", error);
        }
    }

    @PluginMethod
    public void hasAllFilesAccess(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", allFilesGranted());
        call.resolve(ret);
    }

    @PluginMethod
    public void canListFast(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("fast", BookStorageAccess.canListFast(call.getString("treeUri")));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        if (allFilesGranted()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        try {
            startActivityForResult(call, intent, "allFilesResult");
        } catch (Exception first) {
            startActivityForResult(call, new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION), "allFilesResult");
        }
    }

    @ActivityCallback
    private void allFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        ret.put("granted", allFilesGranted());
        call.resolve(ret);
    }

    private static boolean allFilesGranted() {
        return android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.R
            || Environment.isExternalStorageManager();
    }

    @PluginMethod
    public void listDirectory(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            String path = call.getString("path", "");
            if (treeUri == null || treeUri.trim().isEmpty()) {
                call.reject("Missing treeUri");
                return;
            }
            String rel = path == null ? "" : path;
            boolean refresh = Boolean.TRUE.equals(call.getBoolean("refresh", false));
            if (!refresh) {
                org.json.JSONArray cached = BookStorageAccess.readDirListCache(getContext(), treeUri, rel);
                if (cached != null) {
                    JSObject ret = new JSObject();
                    ret.put("entries", new JSArray(cached.toString()));
                    ret.put("stale", true);
                    call.resolve(ret);
                    return;
                }
            }
            android.content.Context context = getContext();
            if (context == null) {
                call.reject("Storage plugin closed");
                return;
            }
            try {
                listExecutor.execute(() -> {
                    try {
                        if (!refresh && !allFilesGranted()) {
                            org.json.JSONArray peek = BookStorageAccess.peekDiskListing(treeUri, rel);
                            if (peek != null) {
                                JSObject ret = new JSObject();
                                ret.put("entries", new JSArray(peek.toString()));
                                ret.put("stale", true);
                                call.resolve(ret);
                                return;
                            }
                        }
                        org.json.JSONArray rows = BookStorageAccess.listDirectory(context, treeUri, rel);
                        BookStorageAccess.writeDirListCache(context, treeUri, rel, rows);
                        JSObject ret = new JSObject();
                        ret.put("entries", new JSArray(rows.toString()));
                        ret.put("stale", false);
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject(e.getMessage(), e);
                    }
                });
            } catch (java.util.concurrent.RejectedExecutionException error) {
                call.reject("Storage plugin closed", error);
            }
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void listBookFiles(PluginCall call) {
        try {
            String treeUri = call.getString("treeUri");
            if (treeUri == null || treeUri.trim().isEmpty()) {
                call.reject("Missing treeUri");
                return;
            }
            JSArray paths = new JSArray();
            for (String path : BookStorageAccess.listBookRelPaths(getContext(), treeUri)) {
                paths.put(path);
            }
            JSObject ret = new JSObject();
            ret.put("paths", paths);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    /** Counts (delete=false) or removes (delete=true) «name (N)» copies that have their original next to them. */
    @PluginMethod
    public void cleanupDuplicateFiles(PluginCall call) {
        final String treeUri = call.getString("treeUri");
        final boolean delete = Boolean.TRUE.equals(call.getBoolean("delete", false));
        com.getcapacitor.Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) {
            call.reject("Storage plugin closed");
            return;
        }
        bridge.execute(() -> {
            JSObject ret = new JSObject();
            try {
                long[] acc = BookStorageAccess.cleanupDuplicateFiles(getContext(), treeUri, delete);
                ret.put("count", acc[0]);
                ret.put("bytes", acc[1]);
                ret.put("deleted", acc[2]);
            } catch (Exception e) {
                ret.put("count", 0);
                ret.put("bytes", 0);
                ret.put("deleted", 0);
            }
            call.resolve(ret);
        });
    }
}
