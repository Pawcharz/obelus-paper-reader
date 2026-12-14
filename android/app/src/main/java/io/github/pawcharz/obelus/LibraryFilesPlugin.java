package io.github.pawcharz.obelus;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.atomic.AtomicLong;

/**
 * The library's files for the web part (src/mobile/platform/native.ts): plain java.io on absolute
 * paths in shared storage, which works once "All files access" is granted. Writes go to a
 * temporary name first and are then renamed over the file, like the desktop's writeAtomic, so a
 * sync client never sees half a file. Errors for missing files say ENOENT.
 */
@CapacitorPlugin(name = "LibraryFiles")
public class LibraryFilesPlugin extends Plugin {

    private static final AtomicLong counter = new AtomicLong();

    private File file(PluginCall call, String key) {
        String path = call.getString(key);
        if (path == null || path.isEmpty()) throw new IllegalArgumentException("No " + key + " given");
        return new File(path);
    }

    private static void fail(PluginCall call, Exception e, File f) {
        if (e instanceof FileNotFoundException || (f != null && !f.exists())) {
            call.reject("ENOENT: " + (f != null ? f.getPath() : e.getMessage()), "ENOENT");
        } else {
            call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), e);
        }
    }

    private static byte[] readAll(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            return readStream(in);
        }
    }

    private static byte[] readStream(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static void writeAtomic(File target, byte[] data) throws IOException {
        File dir = target.getParentFile();
        if (dir != null && !dir.exists() && !dir.mkdirs() && !dir.exists()) throw new IOException("Could not make " + dir);
        File tmp = new File(dir, target.getName() + ".tmp-android-" + counter.incrementAndGet());
        try {
            try (OutputStream out = new FileOutputStream(tmp)) {
                out.write(data);
                out.flush();
                ((FileOutputStream) out).getFD().sync();
            }
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            throw e;
        }
    }

    @PluginMethod
    public void readText(PluginCall call) {
        File f = null;
        try {
            f = file(call, "path");
            JSObject ret = new JSObject();
            ret.put("text", new String(readAll(f), StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception e) {
            fail(call, e, f);
        }
    }

    @PluginMethod
    public void readBase64(PluginCall call) {
        File f = null;
        try {
            f = file(call, "path");
            JSObject ret = new JSObject();
            ret.put("data", Base64.encodeToString(readAll(f), Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            fail(call, e, f);
        }
    }

    @PluginMethod
    public void writeText(PluginCall call) {
        File f = null;
        try {
            f = file(call, "path");
            String text = call.getString("text", "");
            writeAtomic(f, text.getBytes(StandardCharsets.UTF_8));
            call.resolve();
        } catch (Exception e) {
            fail(call, e, null);
        }
    }

    @PluginMethod
    public void writeBase64(PluginCall call) {
        try {
            File f = file(call, "path");
            writeAtomic(f, Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) {
            fail(call, e, null);
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        File f = null;
        try {
            f = file(call, "path");
            File[] items = f.listFiles();
            if (items == null) {
                if (!f.exists()) throw new FileNotFoundException(f.getPath());
                throw new IOException("Cannot read the folder " + f.getPath());
            }
            JSArray arr = new JSArray();
            for (File it : items) {
                JSObject o = new JSObject();
                o.put("name", it.getName());
                o.put("dir", it.isDirectory());
                arr.put(o);
            }
            JSObject ret = new JSObject();
            ret.put("items", arr);
            call.resolve(ret);
        } catch (Exception e) {
            fail(call, e, f);
        }
    }

    @PluginMethod
    public void mkdir(PluginCall call) {
        try {
            File f = file(call, "path");
            if (!f.exists() && !f.mkdirs() && !f.exists()) throw new IOException("Could not make " + f);
            call.resolve();
        } catch (Exception e) {
            fail(call, e, null);
        }
    }

    private static void deleteTree(File f) throws IOException {
        if (f.isDirectory()) {
            File[] items = f.listFiles();
            if (items != null) for (File it : items) deleteTree(it);
        }
        if (f.exists() && !f.delete()) throw new IOException("Could not delete " + f);
    }

    @PluginMethod
    public void remove(PluginCall call) {
        try {
            deleteTree(file(call, "path"));
            call.resolve();
        } catch (Exception e) {
            fail(call, e, null);
        }
    }

    @PluginMethod
    public void rename(PluginCall call) {
        File from = null;
        try {
            from = file(call, "from");
            File to = file(call, "to");
            if (!from.exists()) throw new FileNotFoundException(from.getPath());
            File dir = to.getParentFile();
            if (dir != null && !dir.exists()) //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
            Files.move(from.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING);
            call.resolve();
        } catch (Exception e) {
            fail(call, e, from);
        }
    }

    @PluginMethod
    public void copy(PluginCall call) {
        File from = null;
        try {
            from = file(call, "from");
            File to = file(call, "to");
            if (!from.exists()) throw new FileNotFoundException(from.getPath());
            File dir = to.getParentFile();
            if (dir != null && !dir.exists()) //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
            Files.copy(from.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING);
            call.resolve();
        } catch (Exception e) {
            fail(call, e, from);
        }
    }

    @PluginMethod
    public void stat(PluginCall call) {
        try {
            File f = file(call, "path");
            JSObject ret = new JSObject();
            ret.put("exists", f.exists());
            ret.put("dir", f.isDirectory());
            ret.put("mtime", f.lastModified());
            ret.put("size", f.length());
            call.resolve(ret);
        } catch (Exception e) {
            fail(call, e, null);
        }
    }

    private boolean granted() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) return Environment.isExternalStorageManager();
        return getContext().checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void hasAllFilesAccess(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", granted());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        if (granted()) {
            hasAllFilesAccess(call);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Intent intent;
            try {
                intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getContext().getPackageName()));
            } catch (Exception e) {
                intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
            }
            startActivityForResult(call, intent, "accessResult");
        } else {
            getActivity().requestPermissions(new String[] {
                android.Manifest.permission.READ_EXTERNAL_STORAGE, android.Manifest.permission.WRITE_EXTERNAL_STORAGE
            }, 4711);
            hasAllFilesAccess(call);
        }
    }

    @ActivityCallback
    private void accessResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        hasAllFilesAccess(call);
    }

    @PluginMethod
    public void storageRoot(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("path", Environment.getExternalStorageDirectory().getAbsolutePath());
        call.resolve(ret);
    }
}
