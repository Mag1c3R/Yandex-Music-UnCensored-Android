package io.github.mag1c3r.ymuc;

import android.annotation.SuppressLint;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Runs the desktop mod's catalogue service (assets/service) in a private WebView
 * on https://appassets.androidplatform.net. The music page never talks to GitHub
 * itself; it sends fixed requests here (catalog, search, audio, status, refresh,
 * toggle, get/set settings), exactly like the desktop app's IPC.
 */
final class ServiceHost {
    interface Reply { void done(String valueJson, String error); }
    interface ChangeListener { void changed(String changesJson); }

    private static final String TAG = "YMUC";
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final WebView view;
    private final File dir;
    private final Map<Long, Reply> pending = new HashMap<>();
    private final List<Runnable> queue = new ArrayList<>();
    private final AtomicLong seq = new AtomicLong();
    private boolean ready;
    private ChangeListener changes;

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    ServiceHost(Context context) {
        dir = new File(context.getFilesDir(), "ymuc");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(context))
                .build();
        view = new WebView(context);
        // A hidden helper: it never needs to hold the renderer above the music page.
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_WAIVED, true);
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        view.addJavascriptInterface(new Bridge(), "YMUCHost");
        view.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return loader.shouldInterceptRequest(r.getUrl());
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true; // the service page never navigates
            }
        });
        view.loadUrl(ORIGIN + "/assets/service/index.html");
    }

    void setChangeListener(ChangeListener l) { changes = l; }

    /** op is message | get | set; argJson is the JSON argument from the page. */
    void call(String op, String argJson, Reply reply) {
        main.post(() -> {
            if (!ready) { queue.add(() -> call(op, argJson, reply)); return; }
            long id = seq.incrementAndGet();
            pending.put(id, reply);
            view.evaluateJavascript("ymucHandle(" + id + "," + JSONObject.quote(op) + "," + JSONObject.quote(argJson) + ")", null);
        });
    }

    void destroy() { main.post(view::destroy); }

    private File safe(String name) {
        if (name == null || !name.matches("[A-Za-z0-9._-]{1,80}")) return null;
        return new File(dir, name);
    }

    /** Only the private service page (our own asset) can reach this object. */
    private final class Bridge {
        @JavascriptInterface public void ready() {
            main.post(() -> { ready = true; List<Runnable> q = new ArrayList<>(queue); queue.clear(); for (Runnable r : q) r.run(); });
        }
        @JavascriptInterface public void reply(long id, String valueJson, String error) {
            main.post(() -> { Reply r = pending.remove(id); if (r != null) r.done(valueJson, error == null || error.isEmpty() ? null : error); });
        }
        @JavascriptInterface public void changed(String json) {
            main.post(() -> { if (changes != null) changes.changed(json); });
        }
        @JavascriptInterface public String readFile(String name) {
            File f = safe(name);
            try { return f != null && f.isFile() ? new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8) : null; }
            catch (Exception e) { return null; }
        }
        @JavascriptInterface public boolean writeFile(String name, String data) {
            File f = safe(name);
            if (f == null) return false;
            try (FileOutputStream out = new FileOutputStream(f)) { out.write(data.getBytes(StandardCharsets.UTF_8)); return true; }
            catch (Exception e) { Log.w(TAG, "write " + name, e); return false; }
        }
        @JavascriptInterface public boolean renameFile(String from, String to) {
            File a = safe(from), b = safe(to);
            return a != null && b != null && a.renameTo(b);
        }
        @JavascriptInterface public boolean deleteFile(String name) {
            File f = safe(name);
            return f != null && f.delete();
        }
    }
}
