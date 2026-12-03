package io.github.mag1c3r.ymuc;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Checks GitHub releases of this repository for a newer APK, downloads it into a
 * PackageInstaller session, verifies its SHA-256 against GitHub and lets Android
 * install it after the user confirms. Android itself refuses an APK signed with another key.
 */
final class Updater {
    private static final String TAG = "YMUC";
    static final String ASSET = "Yandex-Music-UnCensored.apk";
    private static final long AUTO_INTERVAL = 3 * 60 * 60 * 1000L;

    private final Activity activity;
    private final SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private boolean busy;

    Updater(Activity activity) {
        this.activity = activity;
        this.prefs = activity.getSharedPreferences("updates", Context.MODE_PRIVATE);
    }

    /** manual: from the panel button, shows "up to date" and ignores the interval. */
    void check(boolean manual) {
        if (busy) return;
        long now = System.currentTimeMillis();
        if (!manual && now - prefs.getLong("checkedAt", 0) < AUTO_INTERVAL) return;
        busy = true;
        io.execute(() -> {
            Release r = null;
            String error = null;
            try {
                r = latest();
                prefs.edit().putLong("checkedAt", now).apply();
            } catch (Exception e) {
                error = e.getMessage();
                Log.w(TAG, "update check", e);
            }
            Release release = r;
            String err = error;
            main.post(() -> {
                busy = false;
                if (activity.isFinishing()) return;
                if (release != null && compare(release.version, BuildConfig.VERSION_NAME) > 0) offer(release);
                else if (manual) toast(release == null ? "Не удалось проверить обновления" + (err == null ? "" : ": " + err)
                        : "Установлена последняя версия " + BuildConfig.VERSION_NAME);
            });
        });
    }

    static final class Release {
        String version, url, sha256, notes;
    }

    private static Release latest() throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL("https://api.github.com/repos/" + BuildConfig.UPDATE_REPO + "/releases/latest").openConnection();
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        try {
            if (c.getResponseCode() != 200) throw new IllegalStateException("GitHub " + c.getResponseCode());
            JSONObject j;
            try (InputStream in = c.getInputStream()) { j = new JSONObject(readAll(in, 1 << 20)); }
            Release r = new Release();
            r.version = j.optString("tag_name").replaceFirst("^v", "");
            r.notes = j.optString("body", "");
            JSONArray assets = j.optJSONArray("assets");
            for (int i = 0; assets != null && i < assets.length(); i++) {
                JSONObject a = assets.getJSONObject(i);
                if (!ASSET.equals(a.optString("name"))) continue;
                r.url = a.optString("browser_download_url");
                String d = a.optString("digest", "");
                if (d.startsWith("sha256:")) r.sha256 = d.substring(7).toLowerCase();
            }
            String prefix = "https://github.com/" + BuildConfig.UPDATE_REPO + "/releases/download/";
            if (r.url == null || !r.url.startsWith(prefix)) throw new IllegalStateException("в релизе нет APK");
            if (!r.version.matches("\\d+(\\.\\d+){0,3}")) throw new IllegalStateException("неверная версия");
            return r;
        } finally {
            c.disconnect();
        }
    }

    private void offer(Release r) {
        String notes = r.notes.replaceAll("(?m)^#+\\s*", "").trim();
        if (notes.length() > 600) notes = notes.substring(0, 600) + "…";
        new AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Доступна версия " + r.version)
                .setMessage("Сейчас установлена " + BuildConfig.VERSION_NAME + "." + (notes.isEmpty() ? "" : "\n\n" + notes))
                .setPositiveButton("Обновить", (d, w) -> download(r))
                .setNegativeButton("Позже", null)
                .show();
    }

    private void download(Release r) {
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            toast("Разреши установку из этого приложения, вернись и нажми «Обновить» ещё раз");
            prefs.edit().putLong("checkedAt", 0).apply(); // check again on return
            try {
                activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
            } catch (Exception ignored) { }
            return;
        }
        // Leftovers of the old download-manager updater (0.1.0).
        File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir != null) {
            File[] old = dir.listFiles((f, n) -> n.endsWith(".apk"));
            if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
                f.delete();
        }
        busy = true;
        toast("Скачиваем обновление " + r.version + "…");
        io.execute(() -> {
            String error = null;
            try {
                install(r);
            } catch (Exception e) {
                error = e.getMessage();
                Log.w(TAG, "update", e);
            }
            String err = error;
            main.post(() -> {
                busy = false;
                if (err != null) toast("Обновление не установлено: " + err);
            });
        });
    }

    /**
     * Streams the APK straight into a PackageInstaller session while hashing it.
     * Only a file whose SHA-256 matches the GitHub release is committed; Android then
     * asks the user to confirm (InstallReceiver) and checks the signature itself.
     */
    private void install(Release r) throws Exception {
        PackageInstaller pi = activity.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(activity.getPackageName());
        int sid = pi.createSession(params);
        boolean committed = false;
        try (PackageInstaller.Session session = pi.openSession(sid)) {
            HttpURLConnection c = (HttpURLConnection) new URL(r.url).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            try {
                if (c.getResponseCode() != 200) throw new IllegalStateException("GitHub " + c.getResponseCode());
                String host = c.getURL().getHost();
                if (!"https".equals(c.getURL().getProtocol()) || !(host.equals("github.com") || host.endsWith(".githubusercontent.com")))
                    throw new IllegalStateException("неожиданный адрес загрузки");
                long length = c.getContentLengthLong();
                if (length > 200L * 1024 * 1024) throw new IllegalStateException("файл слишком большой");
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                long total = 0;
                try (InputStream in = c.getInputStream(); OutputStream out = session.openWrite("base.apk", 0, length > 0 ? length : -1)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        total += n;
                        if (total > 200L * 1024 * 1024) throw new IllegalStateException("файл слишком большой");
                        md.update(buf, 0, n);
                        out.write(buf, 0, n);
                    }
                    session.fsync(out);
                }
                if (length > 0 && total != length) throw new IllegalStateException("файл скачан не полностью");
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest()) hex.append(String.format("%02x", b));
                if (r.sha256 != null && !hex.toString().equals(r.sha256)) throw new IllegalStateException("контрольная сумма не совпала");
            } finally {
                c.disconnect();
            }
            Intent done = new Intent(activity, InstallReceiver.class);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(activity, sid, done, flags).getIntentSender());
            committed = true;
        } finally {
            if (!committed) try { pi.abandonSession(sid); } catch (Exception ignored) { }
        }
    }

    void destroy() {
        io.shutdownNow();
    }

    private void toast(String s) { Toast.makeText(activity, s, Toast.LENGTH_LONG).show(); }

    private static String readAll(InputStream in, int limit) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
            if (out.size() > limit) throw new IllegalStateException("ответ слишком большой");
        }
        return out.toString(StandardCharsets.UTF_8.name());
    }

    /** Numeric dotted versions: 0.1.10 > 0.1.9. */
    static int compare(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            long p = i < x.length ? parse(x[i]) : 0, q = i < y.length ? parse(y[i]) : 0;
            if (p != q) return p > q ? 1 : -1;
        }
        return 0;
    }

    private static long parse(String s) {
        try { return Long.parseLong(s.replaceAll("\\D.*$", "")); } catch (Exception e) { return 0; }
    }
}
