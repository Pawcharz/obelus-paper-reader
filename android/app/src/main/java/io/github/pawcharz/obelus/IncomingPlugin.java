package io.github.pawcharz.obelus;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicLong;

/**
 * What comes into the app from outside (src/mobile/platform/native.ts): a file picked with
 * Android's picker, a PDF, report or link shared to the app (Share → Obelus) or opened with it,
 * and the web, for looking papers up and downloading their PDFs. Lookups go through here because
 * arXiv's and Semantic Scholar's answers cannot be read from the web page itself (CORS).
 *
 * Picked and shared files are copied into the app's cache first; their paths are handed to the
 * page, which copies them into the library.
 */
@CapacitorPlugin(name = "Incoming")
public class IncomingPlugin extends Plugin {

    private static final String USER_AGENT = "Obelus/0.1 (Android app)";
    private static final AtomicLong counter = new AtomicLong();

    /** What was shared to the app and not yet taken by the page. */
    private Intent pendingShare;

    @Override
    public void load() {
        Intent intent = getActivity().getIntent();
        if (isShare(intent)) {
            pendingShare = intent;
            getActivity().setIntent(new Intent());
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (isShare(intent)) {
            pendingShare = intent;
            notifyListeners("shared", new JSObject(), true);
        }
    }

    private static boolean isShare(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || (Intent.ACTION_VIEW.equals(action) && intent.getData() != null);
    }

    private File incomingDir() {
        File dir = new File(getContext().getCacheDir(), "incoming");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        return dir;
    }

    private String displayName(Uri uri) {
        String name = null;
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {
            // some providers answer no queries
        }
        if (name == null) name = uri.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "file";
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    /** Copies a content: or file: URI into the cache; returns {path, name, mime}. */
    private JSObject copyIn(Uri uri, String mime) throws IOException {
        String name = displayName(uri);
        File out = new File(incomingDir(), counter.incrementAndGet() + "-" + System.currentTimeMillis() + "-" + name);
        try (InputStream in = getContext().getContentResolver().openInputStream(uri);
             OutputStream o = new FileOutputStream(out)) {
            if (in == null) throw new IOException("The file could not be opened");
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        }
        JSObject ret = new JSObject();
        ret.put("path", out.getAbsolutePath());
        ret.put("name", name);
        ret.put("mime", mime != null ? mime : getContext().getContentResolver().getType(uri));
        return ret;
    }

    /** The shared file or text, once: {kind: 'file', path, name, mime} or {kind: 'text', text}, or {} for nothing. */
    @PluginMethod
    public void takeShared(PluginCall call) {
        Intent intent = pendingShare;
        pendingShare = null;
        if (intent == null) {
            call.resolve(new JSObject());
            return;
        }
        new Thread(() -> {
            try {
                Uri stream = Intent.ACTION_VIEW.equals(intent.getAction()) ? intent.getData() : intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (stream != null) {
                    JSObject ret = copyIn(stream, intent.getType());
                    ret.put("kind", "file");
                    call.resolve(ret);
                    return;
                }
                CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                JSObject ret = new JSObject();
                ret.put("kind", "text");
                ret.put("text", text != null ? text.toString() : "");
                ret.put("subject", intent.getStringExtra(Intent.EXTRA_SUBJECT));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), e);
            }
        }).start();
    }

    /** Android's file picker, for PDFs and HTML reports: {path, name, mime}, or {cancelled: true}. */
    @PluginMethod
    public void pickFile(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/pdf", "text/html", "application/xhtml+xml" });
        startActivityForResult(call, intent, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri uri = data != null ? data.getData() : null;
        if (uri == null) {
            JSObject ret = new JSObject();
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }
        new Thread(() -> {
            try {
                call.resolve(copyIn(uri, null));
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), e);
            }
        }).start();
    }

    /** Opens a connection, following redirects between http and https too (Java does not). */
    private static HttpURLConnection open(String url) throws IOException {
        for (int hops = 0; hops < 6; hops++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", USER_AGENT);
            int status = c.getResponseCode();
            if (status >= 300 && status < 400 && c.getHeaderField("Location") != null) {
                url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            return c;
        }
        throw new IOException("Too many redirects");
    }

    /** A GET for a lookup: {status, text}. */
    @PluginMethod
    public void getText(PluginCall call) {
        String url = call.getString("url");
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = open(url);
                int status = c.getResponseCode();
                InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    in.close();
                }
                JSObject ret = new JSObject();
                ret.put("status", status);
                ret.put("text", new String(out.toByteArray(), StandardCharsets.UTF_8));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), e);
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    /** Downloads a PDF into the cache: {path} when it is a PDF, {path: null} when it is not or fails. */
    @PluginMethod
    public void downloadPdf(PluginCall call) {
        String url = call.getString("url");
        new Thread(() -> {
            HttpURLConnection c = null;
            File out = new File(incomingDir(), "download-" + counter.incrementAndGet() + "-" + System.currentTimeMillis() + ".pdf");
            JSObject ret = new JSObject();
            try {
                c = open(url);
                if (c.getResponseCode() >= 400) throw new IOException("HTTP " + c.getResponseCode());
                try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(out)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                }
                if (!startsAsPdf(out)) throw new IOException("Not a PDF");
                ret.put("path", out.getAbsolutePath());
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                out.delete();
                ret.put("path", null);
            } finally {
                if (c != null) c.disconnect();
            }
            call.resolve(ret);
        }).start();
    }

    private static boolean startsAsPdf(File f) throws IOException {
        byte[] head = new byte[1024];
        int n;
        try (InputStream in = new FileInputStream(f)) {
            n = in.read(head);
        }
        String s = new String(head, 0, Math.max(n, 0), StandardCharsets.ISO_8859_1);
        return s.contains("%PDF");
    }

    /** Where picked, shared and downloaded files wait before going into the library. */
    @PluginMethod
    public void cacheDir(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("path", incomingDir().getAbsolutePath());
        call.resolve(ret);
    }
}
