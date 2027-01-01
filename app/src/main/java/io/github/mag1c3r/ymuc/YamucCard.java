package io.github.mag1c3r.ymuc;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.accessibility.AccessibilityManager;
import android.view.animation.PathInterpolator;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * A card at every launch: there is YaMUC, an app of its own, and here is where to get it. It comes up over the site's
 * player once the first page is there, and leaves by itself. The site knows nothing of it.
 */
@SuppressLint("ViewConstructor")
final class YamucCard extends FrameLayout {
    private static final String APK = "https://github.com/Mag1c3R/YaMUC/releases/latest/download/YaMUC.apk";
    private static final long STAY = 15000, STEP = 250, LATEST = 8000;
    /** What the site's player and tabs take at the bottom, in dp. */
    private static final int PLAYER = 144;

    private final Activity activity;
    private final FrameLayout root;
    private final TextView text;
    private final long began = SystemClock.uptimeMillis();
    private long ready, left = STAY, last;
    private boolean shown, closed, held;
    private float downX, downY;
    private boolean sliding;

    YamucCard(Activity activity, FrameLayout root) {
        super(activity);
        this.activity = activity;
        this.root = root;

        GradientDrawable back = shape(0xFF1A1A1A, 20);
        back.setStroke(Math.max(1, dp(1) / 2), 0x26FFFFFF);
        setBackground(back);
        setElevation(dp(12));
        setClickable(true); // touches do not go through to the site
        setPadding(dp(14), dp(14), dp(14), dp(14));

        ImageView icon = new ImageView(activity);
        icon.setBackground(shape(Color.BLACK, 11));
        icon.setClipToOutline(true);
        icon.setImageResource(R.drawable.ic_launcher_foreground);
        icon.setScaleType(ImageView.ScaleType.CENTER_CROP);
        // The launcher's drawing has wide margins of its own.
        icon.setPadding(dp(-9), dp(-9), dp(-9), dp(-9));
        addView(icon, new LayoutParams(dp(44), dp(44)));

        LinearLayout column = new LinearLayout(activity);
        column.setOrientation(LinearLayout.VERTICAL);
        TextView title = label("Попробуйте YaMUC", 17, Color.WHITE);
        title.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        title.setPadding(0, 0, dp(32), dp(3));
        column.addView(title);
        text = label("Отдельное приложение от автора мода: волна, автомикс, караоке, тексты песен и та же база треков.", 14, 0xADFFFFFF);
        text.setLineSpacing(0, 1.12f);
        column.addView(text);
        LinearLayout row = new LinearLayout(activity);
        Button get = button("Скачать", Color.BLACK, 0xFFFFE500, 0x33000000);
        get.setOnClickListener(v -> open());
        Button later = button("Позже", Color.WHITE, 0x1FFFFFFF, 0x33FFFFFF);
        later.setOnClickListener(v -> close(0));
        row.addView(get, new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, dp(40)));
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, dp(40));
        gap.leftMargin = dp(8);
        row.addView(later, gap);
        LinearLayout.LayoutParams under = new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        under.topMargin = dp(12);
        column.addView(row, under);
        LayoutParams beside = new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
        beside.leftMargin = dp(56);
        addView(column, beside);

        View cross = new Cross(activity);
        cross.setContentDescription("Закрыть");
        cross.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), null, shape(Color.WHITE, 22)));
        cross.setOnClickListener(v -> close(0));
        LayoutParams corner = new LayoutParams(dp(44), dp(44), Gravity.TOP | Gravity.END);
        corner.setMargins(0, dp(-10), dp(-10), 0);
        addView(cross, corner);
        if (android.os.Build.VERSION.SDK_INT >= 28) setAccessibilityPaneTitle("Приложение YaMUC");

        setVisibility(INVISIBLE);
        root.addView(this, place());
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> { if (r - l != or - ol || b - t != ob - ot) post(() -> { if (!closed) setLayoutParams(place()); }); });
        postDelayed(this::tick, STEP);
    }

    /** The site's first page is there. */
    void pageReady() { if (ready == 0) ready = SystemClock.uptimeMillis(); }

    private LayoutParams place() {
        int w = root.getWidth() - root.getPaddingLeft() - root.getPaddingRight(), h = root.getHeight() - root.getPaddingTop() - root.getPaddingBottom();
        LayoutParams p = new LayoutParams(w > 0 ? Math.min(w - dp(24), dp(400)) : dp(360), LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        p.bottomMargin = h > dp(480) ? dp(PLAYER) : dp(12);
        return p;
    }

    private void tick() {
        if (closed || activity.isFinishing()) return;
        long now = SystemClock.uptimeMillis(), step = Math.min(now - last, STEP * 2);
        last = now;
        // Under a dialog (an update, say) or with the app out of sight, time stands still.
        if (hasWindowFocus()) {
            if (!shown) { if (ready > 0 && now - ready > 1500 || now - began > LATEST) show(); }
            else if (!held && !readAloud() && (left -= step) <= 0) { close(0); return; }
        }
        postDelayed(this::tick, STEP);
    }

    private boolean readAloud() {
        AccessibilityManager a = (AccessibilityManager) activity.getSystemService(Context.ACCESSIBILITY_SERVICE);
        return a != null && a.isTouchExplorationEnabled();
    }

    private void show() {
        shown = true;
        setAlpha(0);
        setTranslationY(dp(36));
        setScaleX(0.97f); setScaleY(0.97f);
        setVisibility(VISIBLE);
        animate().alpha(1).translationY(0).scaleX(1).scaleY(1).setDuration(460).setInterpolator(new PathInterpolator(0.16f, 1, 0.3f, 1));
    }

    /** to: the way it goes sideways, 0 is down. */
    private void close(float to) {
        if (closed) return;
        closed = true;
        animate().alpha(0).translationX(to).translationY(to == 0 ? getTranslationY() + dp(36) : 0).setDuration(220)
                .setInterpolator(new PathInterpolator(0.4f, 0, 1, 1)).withEndAction(() -> root.removeView(this));
    }

    private void open() {
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(APK)).addCategory(Intent.CATEGORY_BROWSABLE));
            close(0);
        } catch (Exception e) {
            text.setText("Браузер не открылся. Адрес: github.com/Mag1c3R/YaMUC");
            left = STAY;
        }
    }

    // A swipe down or to a side sends it away; its buttons keep their taps.
    @Override
    public boolean dispatchTouchEvent(MotionEvent e) {
        int a = e.getActionMasked();
        held = a != MotionEvent.ACTION_UP && a != MotionEvent.ACTION_CANCEL;
        return closed || super.dispatchTouchEvent(e);
    }

    @Override
    public boolean onInterceptTouchEvent(MotionEvent e) {
        if (e.getActionMasked() == MotionEvent.ACTION_DOWN) { downX = e.getRawX(); downY = e.getRawY(); sliding = false; }
        else if (e.getActionMasked() == MotionEvent.ACTION_MOVE) return begins(e);
        return false;
    }

    private boolean begins(MotionEvent e) {
        int slop = ViewConfiguration.get(activity).getScaledTouchSlop();
        float x = Math.abs(e.getRawX() - downX), y = e.getRawY() - downY;
        if (!sliding && (x > slop || y > slop)) { sliding = true; animate().cancel(); setScaleX(1); setScaleY(1); }
        return sliding;
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent e) {
        float x = e.getRawX() - downX, y = e.getRawY() - downY;
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_MOVE:
                if (!begins(e)) break;
                boolean side = Math.abs(x) > Math.abs(y);
                setTranslationX(side ? x : 0);
                setTranslationY(side ? 0 : Math.max(0, y));
                setAlpha(1 - Math.min(0.6f, (side ? Math.abs(x) / getWidth() : Math.max(0, y) / getHeight()) * 0.8f));
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                if (!sliding) break;
                sliding = false;
                boolean up = e.getActionMasked() == MotionEvent.ACTION_UP;
                if (up && Math.abs(x) > Math.abs(y) && Math.abs(x) > getWidth() * 0.25f) close(Math.signum(x) * root.getWidth());
                else if (up && y > Math.abs(x) && y > getHeight() * 0.3f) close(0);
                else animate().alpha(1).translationX(0).translationY(0).setDuration(300).setInterpolator(new PathInterpolator(0.16f, 1, 0.3f, 1));
                break;
        }
        return true;
    }

    private TextView label(String s, int size, int color) {
        TextView t = new TextView(activity);
        t.setText(s); t.setTextSize(size); t.setTextColor(color); t.setIncludeFontPadding(false);
        return t;
    }

    private Button button(String s, int color, int fill, int ripple) {
        Button b = new Button(activity);
        b.setText(s); b.setTextColor(color); b.setTextSize(15); b.setAllCaps(false); b.setStateListAnimator(null);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        b.setMinWidth(0); b.setMinimumWidth(0); b.setMinHeight(0); b.setMinimumHeight(0);
        b.setPadding(dp(18), 0, dp(18), 0);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(ripple), shape(fill, 20), null));
        return b;
    }

    private GradientDrawable shape(int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color); d.setCornerRadius(dp(radius));
        return d;
    }

    private int dp(float v) { return Math.round(v * activity.getResources().getDisplayMetrics().density); }

    private static final class Cross extends View {
        private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
        Cross(Context c) { super(c); line.setColor(0x99FFFFFF); line.setStrokeCap(Paint.Cap.ROUND); line.setStrokeWidth(c.getResources().getDisplayMetrics().density * 1.8f); setFocusable(true); }
        @Override protected void onDraw(Canvas c) {
            float m = getWidth() / 2f, r = getResources().getDisplayMetrics().density * 5;
            c.drawLine(m - r, m - r, m + r, m + r, line); c.drawLine(m + r, m - r, m - r, m + r, line);
        }
    }
}
