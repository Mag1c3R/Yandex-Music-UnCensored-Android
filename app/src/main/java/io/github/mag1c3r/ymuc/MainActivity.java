package io.github.mag1c3r.ymuc;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    static final String HOME = "https://music.yandex.ru/";
    /** Origins where the mod runs and may call the service. */
    static final Set<String> MUSIC = Set.of(
            "https://music.yandex.ru", "https://music.yandex.com", "https://music.yandex.by",
            "https://music.yandex.kz", "https://music.yandex.uz");
    /** Pages that stay inside the app (music, Yandex ID sign-in, Plus). Everything else opens in the browser. */
    private static final Pattern INSIDE = Pattern.compile(
            "^(?:[a-z0-9-]+\\.)*(?:yandex\\.(?:ru|com|by|kz|uz|net)|ya\\.ru|yandex-team\\.ru)$");

    private WebView web;
    private ServiceHost service;
    private JavaScriptReplyProxy pageProxy;
    private Updater updater;
    private YamucCard card;
    /** The screen is made anew (a new language, say), not launched. */
    private static boolean recreated;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        setContentView(root);
        applyInsets(root);

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            TextView t = new TextView(this);
            t.setTextColor(Color.WHITE);
            t.setPadding(48, 48, 48, 48);
            t.setText("Обновите «Android System WebView» (или Chrome) в Google Play: эта версия слишком старая для мода.");
            root.addView(t);
            return;
        }

        service = new ServiceHost(getApplicationContext());
        service.setChangeListener(json -> {
            if (pageProxy != null) pageProxy.postMessage("{\"kind\":\"changed\",\"changes\":" + json + "}");
        });

        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        // Music keeps playing with the app in the background or the screen off. By default
        // Android then lowers the page renderer's priority, and audio starts to crackle.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        // The mod targets the full web player; the phone site only shows a Plus landing page.
        s.setUserAgentString(desktopUserAgent(WebSettings.getDefaultUserAgent(this)));
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        WebViewCompat.addDocumentStartJavaScript(web, asset("ymuc/page.js"), MUSIC);
        WebViewCompat.addWebMessageListener(web, "ymucNative", MUSIC, (view, message, origin, isMainFrame, reply) -> {
            if (!isMainFrame || !MUSIC.contains(origin.toString())) return;
            pageProxy = reply;
            try {
                JSONObject m = new JSONObject(message.getData());
                long id = m.getLong("id");
                String op = m.getString("op");
                Object arg = m.opt("arg");
                if (op.equals("app")) {
                    // App version and the panel's "check for updates" button.
                    String action = arg instanceof JSONObject ? ((JSONObject) arg).optString("action") : "";
                    String value = "null";
                    if (action.equals("info")) value = new JSONObject().put("version", BuildConfig.VERSION_NAME).toString();
                    else if (action.equals("auth")) value = new JSONObject().put("signedIn", hasYandexSession()).toString();
                    else if (action.equals("checkUpdate") && updater != null) updater.check(true);
                    reply.postMessage("{\"kind\":\"reply\",\"id\":" + id + ",\"value\":" + value + "}");
                    return;
                }
                if (op.equals("media")) {
                    // Media state for the system player; handled here, not by the service page.
                    if (arg instanceof JSONObject) PlaybackService.update(this, (JSONObject) arg);
                    reply.postMessage("{\"kind\":\"reply\",\"id\":" + id + ",\"value\":null}");
                    return;
                }
                String argJson = arg == null || arg == JSONObject.NULL ? "null"
                        : arg instanceof String ? JSONObject.quote((String) arg) : arg.toString();
                service.call(op, argJson, (value, error) -> reply.postMessage(
                        "{\"kind\":\"reply\",\"id\":" + id + ",\"value\":" + (value == null ? "null" : value)
                                + (error == null ? "" : ",\"error\":" + JSONObject.quote(error)) + "}"));
            } catch (Exception ignored) {
            }
        });

        // Notification, lock screen and headset buttons → the page's media handlers.
        PlaybackService.actions = (action, seek) -> runOnUiThread(() -> {
            if (pageProxy == null) return;
            try {
                pageProxy.postMessage(new JSONObject().put("kind", "media").put("action", action).put("seekTime", seek).toString());
            } catch (Exception ignored) {
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView v, String url) { if (card != null) card.pageReady(); }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme();
                if (scheme.equals("https") && u.getHost() != null && INSIDE.matcher(u.getHost()).matches()) return false;
                if (scheme.equals("https") || scheme.equals("http") || scheme.equals("mailto") || scheme.equals("tel")) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                }
                // intent://, yandexmusic:// and other app links would leave the mod: ignore them.
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // Protected (DRM) playback for the music site only; nothing else is granted.
                String origin = request.getOrigin().getScheme() + "://" + request.getOrigin().getHost();
                for (String res : request.getResources()) {
                    if (!PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(res) || !MUSIC.contains(origin)) {
                        request.deny();
                        return;
                    }
                }
                request.grant(request.getResources());
            }
        });

        if (state != null) web.restoreState(state);
        else web.loadUrl(HOME);
        updater = new Updater(this);
        if (!recreated) card = new YamucCard(this, root);
        recreated = false;
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (updater != null) updater.check(false); // at most every few hours
    }

    /** Yandex ID session cookie (HttpOnly, so only the app can see it). No cookie = not signed in. */
    static boolean hasYandexSession() {
        String c = CookieManager.getInstance().getCookie(HOME);
        if (c == null) return false;
        for (String part : c.split(";")) {
            String p = part.trim();
            if (p.startsWith("Session_id=")) return p.length() > 11 && !p.startsWith("Session_id=noauth");
        }
        return false;
    }

    /** Desktop Chrome UA with the same engine version as this WebView. */
    static String desktopUserAgent(String webViewUa) {
        java.util.regex.Matcher m = Pattern.compile("Chrome/([0-9.]+)").matcher(webViewUa);
        String v = m.find() ? m.group(1).replaceAll("^(\\d+)\\..*$", "$1.0.0.0") : "124.0.0.0";
        return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + v + " Safari/537.36";
    }

    private void applyInsets(View root) {
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
            } else {
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
    }

    private String asset(String name) {
        try (InputStream in = getAssets().open(name)) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new IllegalStateException("Missing asset " + name, e);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (web == null) { super.onBackPressed(); return; }
        // First let the mod close its full-screen panel, then go back in the site.
        web.evaluateJavascript("(()=>{const e=new Event('ymuc-android-back',{cancelable:true});return !window.dispatchEvent(e)})()", handled -> {
            if ("true".equals(handled)) return;
            if (web.canGoBack()) web.goBack();
            else moveTaskToBack(true); // keep the music playing instead of closing
        });
    }

    @Override
    protected void onDestroy() {
        recreated = isChangingConfigurations();
        PlaybackService.actions = null;
        if (updater != null) updater.destroy();
        PlaybackService.stop(this);
        if (web != null) web.destroy();
        if (service != null) service.destroy();
        super.onDestroy();
    }
}
