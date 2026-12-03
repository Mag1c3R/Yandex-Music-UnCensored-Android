package io.github.mag1c3r.ymuc;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Keeps the app alive while music plays in the background and shows the system
 * media player (notification, lock screen, headset buttons). The music itself
 * keeps playing in MainActivity's WebView; this service only mirrors its state
 * and sends the buttons back to the page.
 */
public class PlaybackService extends Service {
    interface Actions { void send(String action, double seekSeconds); }

    /** Set by MainActivity: forwards a button press to the page. */
    static volatile Actions actions;

    private static final String TAG = "YMUC";
    private static final String CHANNEL = "playback";
    private static final int ID = 1;
    private static final String CMD = "io.github.mag1c3r.ymuc.CMD";
    private static final Pattern ART_HOST = Pattern.compile("^(?:[a-z0-9-]+\\.)*(?:yandex\\.(?:net|ru)|yastatic\\.net)$");
    private static final Handler main = new Handler(Looper.getMainLooper());

    private static PlaybackService instance;
    private static State pendingState;

    private MediaSession session;
    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private State state;
    private boolean foreground;
    private String artUrl = "";
    private Bitmap art;

    static final class State {
        String title = "", artist = "", album = "", artwork = "";
        boolean playing;
        long durationMs = -1, positionMs = -1;
        float rate = 1f;
        final Set<String> actions = new HashSet<>();
        boolean hasMedia;

        static State from(JSONObject j) {
            State s = new State();
            s.title = j.optString("title", "");
            s.artist = j.optString("artist", "");
            s.album = j.optString("album", "");
            s.artwork = j.optString("artwork", "");
            s.playing = j.optBoolean("playing");
            double d = j.optDouble("duration", -1), p = j.optDouble("position", -1);
            s.durationMs = d > 0 && d < 864000 ? Math.round(d * 1000) : -1;
            s.positionMs = p >= 0 && p < 864000 ? Math.round(p * 1000) : -1;
            double r = j.optDouble("rate", 1);
            s.rate = r > 0 && r <= 16 ? (float) r : 1f;
            JSONArray a = j.optJSONArray("actions");
            if (a != null) for (int i = 0; i < a.length() && i < 32; i++) s.actions.add(a.optString(i));
            s.hasMedia = j.optBoolean("hasMedia");
            return s;
        }
    }

    /** Called on the main thread with the page's media state. */
    static void update(Context context, JSONObject json) {
        State s = State.from(json);
        if (instance != null) { instance.apply(s); return; }
        if (!s.playing) return; // nothing to show until something plays
        pendingState = s;
        try {
            context.startForegroundService(new Intent(context, PlaybackService.class));
        } catch (Exception e) {
            Log.w(TAG, "cannot start playback service", e);
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, PlaybackService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.playback_channel), NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);

        session = new MediaSession(this, "YMUC");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { send("play", 0); }
            @Override public void onPause() { send("pause", 0); }
            @Override public void onStop() { send("pause", 0); }
            @Override public void onSkipToNext() { send("nexttrack", 0); }
            @Override public void onSkipToPrevious() { send("previoustrack", 0); }
            @Override public void onSeekTo(long pos) { send("seekto", pos / 1000.0); }
        });
        session.setSessionActivity(openApp());

        wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "YMUC:playback");
        wake.setReferenceCounted(false);
        wifi = ((WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE))
                .createWifiLock(Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF, "YMUC:playback");
        wifi.setReferenceCounted(false);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && CMD.equals(intent.getAction())) {
            String a = intent.getStringExtra("a");
            if ("close".equals(a)) {
                send("pause", 0);
                stopSelf();
                return START_NOT_STICKY;
            }
            if (a != null) send(a, 0);
        }
        State s = pendingState != null ? pendingState : state;
        pendingState = null;
        if (s != null) apply(s);
        else if (!foreground) stopSelf(); // started without a page (process restarted): nothing to control
        return START_NOT_STICKY;
    }

    private void send(String action, double seek) {
        Actions a = actions;
        if (a != null) a.send(action, seek);
    }

    private void apply(State s) {
        state = s;
        if (!s.artwork.equals(artUrl)) {
            artUrl = s.artwork;
            art = null;
            loadArt(s.artwork);
        }

        MediaMetadata.Builder md = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, s.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, s.artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, s.album);
        if (s.durationMs > 0) md.putLong(MediaMetadata.METADATA_KEY_DURATION, s.durationMs);
        if (art != null) md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
        session.setMetadata(md.build());

        long acts = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP;
        if (s.actions.contains("nexttrack")) acts |= PlaybackState.ACTION_SKIP_TO_NEXT;
        if (s.actions.contains("previoustrack")) acts |= PlaybackState.ACTION_SKIP_TO_PREVIOUS;
        if (s.durationMs > 0 && (s.actions.contains("seekto") || s.hasMedia)) acts |= PlaybackState.ACTION_SEEK_TO;
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(acts)
                .setState(s.playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        s.positionMs >= 0 ? s.positionMs : PlaybackState.PLAYBACK_POSITION_UNKNOWN,
                        s.playing ? s.rate : 0f, SystemClock.elapsedRealtime())
                .build());
        session.setActive(true);

        Notification n = notification(s);
        if (s.playing) {
            try {
                if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                else startForeground(ID, n);
                foreground = true;
            } catch (Exception e) {
                Log.w(TAG, "startForeground", e);
                getSystemService(NotificationManager.class).notify(ID, n);
            }
            if (!wake.isHeld()) wake.acquire(6 * 60 * 60 * 1000L);
            if (!wifi.isHeld()) wifi.acquire();
        } else {
            // Paused: the app may sleep again and the notification can be swiped away.
            if (foreground) { stopForeground(STOP_FOREGROUND_DETACH); foreground = false; }
            getSystemService(NotificationManager.class).notify(ID, n);
            releaseLocks();
        }
    }

    private Notification notification(State s) {
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_music)
                .setContentTitle(s.title.isEmpty() ? getString(R.string.app_name) : s.title)
                .setContentText(s.artist)
                .setContentIntent(openApp())
                .setDeleteIntent(command("close", 9))
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setShowWhen(false)
                .setOngoing(s.playing);
        if (art != null) b.setLargeIcon(art);
        int i = 0;
        int[] compact = new int[3];
        int n = 0;
        if (s.actions.contains("previoustrack")) {
            b.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, getString(R.string.action_previous), command("previoustrack", 1)).build());
            compact[n++] = i++;
        }
        b.addAction(s.playing
                ? new Notification.Action.Builder(android.R.drawable.ic_media_pause, getString(R.string.action_pause), command("pause", 2)).build()
                : new Notification.Action.Builder(android.R.drawable.ic_media_play, getString(R.string.action_play), command("play", 3)).build());
        compact[n++] = i++;
        if (s.actions.contains("nexttrack")) {
            b.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, getString(R.string.action_next), command("nexttrack", 4)).build());
            compact[n++] = i;
        }
        int[] shown = new int[n];
        System.arraycopy(compact, 0, shown, 0, n);
        b.setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(shown));
        return b.build();
    }

    private PendingIntent command(String action, int code) {
        Intent i = new Intent(this, PlaybackService.class).setAction(CMD).putExtra("a", action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private PendingIntent openApp() {
        Intent i = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Cover art: https on Yandex image hosts only, at most 4 MB, scaled to about 512 px. */
    private void loadArt(String url) {
        if (url.isEmpty()) return;
        Uri u = Uri.parse(url);
        if (!"https".equals(u.getScheme()) || u.getHost() == null || !ART_HOST.matcher(u.getHost()).matches()) return;
        io.execute(() -> {
            Bitmap bmp = null;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(10000);
                c.setReadTimeout(15000);
                c.setInstanceFollowRedirects(false);
                if (c.getResponseCode() == 200) {
                    try (InputStream in = c.getInputStream()) {
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        byte[] buf = new byte[16384];
                        int r, total = 0;
                        while ((r = in.read(buf)) > 0) {
                            total += r;
                            if (total > 4 * 1024 * 1024) throw new IllegalStateException("cover too large");
                            out.write(buf, 0, r);
                        }
                        byte[] data = out.toByteArray();
                        BitmapFactory.Options o = new BitmapFactory.Options();
                        o.inJustDecodeBounds = true;
                        BitmapFactory.decodeByteArray(data, 0, data.length, o);
                        o.inSampleSize = 1;
                        while (o.outWidth / (o.inSampleSize * 2) >= 512) o.inSampleSize *= 2;
                        o.inJustDecodeBounds = false;
                        bmp = BitmapFactory.decodeByteArray(data, 0, data.length, o);
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "cover", e);
            } finally {
                if (c != null) c.disconnect();
            }
            Bitmap result = bmp;
            main.post(() -> {
                if (result != null && url.equals(artUrl) && state != null && instance == this) {
                    art = result;
                    apply(state);
                }
            });
        });
    }

    private void releaseLocks() {
        if (wake.isHeld()) wake.release();
        if (wifi.isHeld()) wifi.release();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // The app was swiped away: the page (and its music) is gone with it.
        stopSelf();
    }

    @Override
    public void onDestroy() {
        instance = null;
        releaseLocks();
        stopForeground(STOP_FOREGROUND_REMOVE);
        getSystemService(NotificationManager.class).cancel(ID);
        session.setActive(false);
        session.release();
        io.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
