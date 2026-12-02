package com.daocan.myclock;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.Chronometer;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * 顶部系统悬浮条：TYPE_APPLICATION_OVERLAY，离开 App、回到桌面、打开其它应用时
 * 仍然贴在屏幕顶端，显示任务名 + 倒计时 + 暂停/重置/消去。
 *
 * 所有外观都来自设置里的「悬浮条」分组（overlay* 字段），和应用内顶部条互不影响。
 */
final class TimerOverlay {
    interface Listener {
        void onToggle();
        void onReset();
        void onOpenApp();
        void onDismiss();
    }

    private final Context context;
    private final Listener listener;
    private WindowManager windowManager;
    private WindowManager.LayoutParams params;
    private View root;
    private TextView nameView;
    private TextView titleView;
    private Chronometer chrono;
    private TextView pausedTime;
    private Button pauseButton;
    private Button resetButton;
    private TextView dismissButton;
    private boolean visible = false;

    /** 上一帧的状态签名，内容没变就不刷新，避免每秒重排。 */
    private String key = "";

    TimerOverlay(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    boolean isVisible() {
        return visible;
    }

    private void bindViews(View view) {
        nameView = view.findViewById(R.id.overlay_name);
        titleView = view.findViewById(R.id.overlay_title);
        chrono = view.findViewById(R.id.overlay_chrono);
        pausedTime = view.findViewById(R.id.overlay_paused_time);
        pauseButton = view.findViewById(R.id.overlay_pause);
        resetButton = view.findViewById(R.id.overlay_reset);
        dismissButton = view.findViewById(R.id.overlay_dismiss);

        pauseButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                listener.onToggle();
            }
        });
        resetButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                listener.onReset();
            }
        });
        if (dismissButton != null) {
            dismissButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    listener.onDismiss();
                }
            });
        }
        View.OnClickListener openApp = new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                listener.onOpenApp();
            }
        };
        nameView.setOnClickListener(openApp);
        chrono.setOnClickListener(openApp);
        pausedTime.setOnClickListener(openApp);
    }

    void show() {
        if (visible) return;
        if (!Settings.canDrawOverlays(context)) return;
        try {
            windowManager = (WindowManager) context.getSystemService(Context.WINDOW_SERVICE);
            root = LayoutInflater.from(context).inflate(R.layout.overlay_timer, null);
            bindViews(root);

            int type;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
            } else {
                type = WindowManager.LayoutParams.TYPE_PHONE;
            }
            int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
            params = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    type,
                    flags,
                    PixelFormat.TRANSLUCENT);
            params.gravity = Gravity.TOP | Gravity.START;
            params.y = 0;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                params.layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            }
            windowManager.addView(root, params);
            visible = true;
            key = "";
        } catch (Exception e) {
            visible = false;
            root = null;
            windowManager = null;
            params = null;
        }
    }

    /** 把完整状态传进来，内部自己挑字段，避免一长串位置参数。 */
    void update(JSONObject state) {
        if (!visible || root == null) return;

        String name = state.optString("name", "任务");
        boolean finished = state.optBoolean("finished", false);
        boolean running = state.optBoolean("running", false);
        long endAt = state.optLong("endAt", 0L);
        long remaining = running
                ? Math.max(0L, endAt - System.currentTimeMillis())
                : Math.max(0L, state.optLong("remainingMs", 0L));

        int nameSize = clamp(state.optInt("nameSize", 14), 8, 40);
        int timeSize = clamp(state.optInt("timeSize", 24), 12, 64);
        int buttonSize = clamp(state.optInt("buttonSize", 34), 22, 64);
        int nameLines = clamp(state.optInt("nameLines", 2), 1, 4);
        boolean showName = state.optBoolean("showName", true);
        boolean showReset = state.optBoolean("showReset", true);
        boolean showDismiss = state.optBoolean("showDismiss", true);
        int topOffset = clamp(state.optInt("topOffset", 0), 0, 200);
        String widthMode = state.optString("overlayWidth", "full");
        int radius = clamp(state.optInt("overlayRadius", 14), 0, 40);
        String accentColor = state.optString("accentColor", "#2f6bdf");
        String overlayBgColor = state.optString("overlayBgColor", "#1b2430");
        int overlayOpacity = clamp(state.optInt("overlayOpacity", 82), 5, 100);

        // 运行中不把逐秒变化的 remaining 算进签名，否则每秒都要重设 Chronometer 基准
        String nextKey = name + "|" + finished + "|" + running + "|" + endAt + "|"
                + (running ? 0L : remaining)
                + "|" + nameSize + "|" + timeSize + "|" + buttonSize + "|" + nameLines
                + "|" + showName + "|" + showReset + "|" + showDismiss + "|" + topOffset
                + "|" + widthMode + "|" + radius + "|" + accentColor + "|" + overlayBgColor
                + "|" + overlayOpacity;
        if (nextKey.equals(key)) return;
        key = nextKey;

        // 名字区域
        nameView.setVisibility(showName ? View.VISIBLE : View.GONE);
        nameView.setText(name);
        nameView.setMaxLines(nameLines);
        nameView.setEllipsize(TextUtils.TruncateAt.END);
        nameView.setTextSize(TypedValue.COMPLEX_UNIT_DIP, nameSize);

        chrono.setTextSize(TypedValue.COMPLEX_UNIT_DIP, timeSize);
        pausedTime.setTextSize(TypedValue.COMPLEX_UNIT_DIP, timeSize);

        int buttonHeight = dp(Math.max(22, buttonSize));
        int buttonText = Math.max(10, Math.round(buttonSize * 0.34f));
        applyButtonSize(pauseButton, buttonHeight, buttonText);
        applyButtonSize(resetButton, buttonHeight, buttonText);
        if (dismissButton != null) {
            dismissButton.setTextSize(TypedValue.COMPLEX_UNIT_DIP, Math.max(11, buttonText));
            dismissButton.setVisibility(showDismiss ? View.VISIBLE : View.GONE);
        }

        applyWindow(topOffset, widthMode);
        applyColors(accentColor, overlayBgColor, overlayOpacity, radius);

        titleView.setVisibility(finished ? View.VISIBLE : View.GONE);
        if (finished) {
            chrono.stop();
            chrono.setVisibility(View.GONE);
            pausedTime.setVisibility(View.GONE);
            pauseButton.setText("知道了");
            resetButton.setText("打开 App");
            resetButton.setVisibility(View.VISIBLE);
            return;
        }

        resetButton.setText("重置");
        resetButton.setVisibility(showReset ? View.VISIBLE : View.GONE);

        if (running) {
            pausedTime.setVisibility(View.GONE);
            chrono.setVisibility(View.VISIBLE);
            chrono.stop();
            // Chronometer 使用 elapsedRealtime 作为基准，不能传 epoch 时间戳
            chrono.setBase(SystemClock.elapsedRealtime() + Math.max(0L, remaining));
            chrono.setCountDown(true);
            chrono.start();
            pauseButton.setText("暂停");
        } else {
            chrono.stop();
            chrono.setVisibility(View.GONE);
            pausedTime.setVisibility(View.VISIBLE);
            pausedTime.setText(formatMs(remaining));
            pauseButton.setText("继续");
        }
    }

    private void applyButtonSize(Button button, int height, int textSize) {
        ViewGroup.LayoutParams lp = button.getLayoutParams();
        lp.height = height;
        button.setLayoutParams(lp);
        button.setTextSize(TypedValue.COMPLEX_UNIT_DIP, textSize);
    }

    /** 整宽贴边 / 居中自适应 + 距屏幕顶端距离。 */
    private void applyWindow(int topOffset, String widthMode) {
        if (windowManager == null || params == null || root == null) return;
        int newWidth = "wrap".equals(widthMode)
                ? WindowManager.LayoutParams.WRAP_CONTENT
                : WindowManager.LayoutParams.MATCH_PARENT;
        int newGravity = "wrap".equals(widthMode)
                ? Gravity.TOP | Gravity.CENTER_HORIZONTAL
                : Gravity.TOP | Gravity.START;
        int newY = dp(topOffset);
        if (params.width == newWidth && params.gravity == newGravity && params.y == newY) return;
        params.width = newWidth;
        params.gravity = newGravity;
        params.y = newY;
        try {
            windowManager.updateViewLayout(root, params);
        } catch (Exception e) {
            // ignore
        }
    }

    private void applyColors(String accentHex, String bgHex, int opacity, int radiusDp) {
        int accent = parseColor(accentHex, 0xFF2F6BDF);
        int bg = parseColor(bgHex, 0xFF1B2430);
        int alpha = Math.round(clamp(opacity, 5, 100) / 100f * 255f);

        GradientDrawable shape = new GradientDrawable();
        shape.setColor(Color.argb(alpha, Color.red(bg), Color.green(bg), Color.blue(bg)));
        shape.setCornerRadius(dp(radiusDp));
        root.setBackground(shape);

        boolean lightBg = luminance(bg) > 0.62f && opacity >= 55;
        int textColor = lightBg ? 0xFF111827 : 0xFFFFFFFF;
        nameView.setTextColor(textColor);
        titleView.setTextColor(accent);
        resetButton.setTextColor(textColor);
        resetButton.setBackgroundTintList(
                ColorStateList.valueOf(lightBg ? 0x22000000 : 0x33FFFFFF));
        if (dismissButton != null) {
            dismissButton.setTextColor(lightBg ? 0x99111827 : 0xCCFFFFFF);
        }
        chrono.setTextColor(accent);
        pausedTime.setTextColor(accent);
        pauseButton.setTextColor(luminance(accent) > 0.66f ? 0xFF111827 : 0xFFFFFFFF);
        pauseButton.setBackgroundTintList(ColorStateList.valueOf(accent));

        float shadowRadius = lightBg ? 0f : 1.5f;
        nameView.setShadowLayer(shadowRadius, 0, 1, 0x77000000);
        chrono.setShadowLayer(shadowRadius, 0, 1, 0x77000000);
        pausedTime.setShadowLayer(shadowRadius, 0, 1, 0x77000000);
    }

    private static int parseColor(String value, int fallback) {
        try {
            return Color.parseColor(value);
        } catch (Exception e) {
            return fallback;
        }
    }

    private static float luminance(int color) {
        return (0.299f * Color.red(color) + 0.587f * Color.green(color)
                + 0.114f * Color.blue(color)) / 255f;
    }

    private static int clamp(int value, int min, int max) {
        return Math.min(max, Math.max(min, value));
    }

    private int dp(int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    void hide() {
        if (!visible) return;
        try {
            if (windowManager != null && root != null) {
                windowManager.removeView(root);
            }
        } catch (Exception e) {
            // ignore
        }
        visible = false;
        root = null;
        windowManager = null;
        params = null;
        key = "";
    }

    private static String formatMs(long ms) {
        long total = Math.max(0, ms) / 1000;
        long h = total / 3600;
        long m = (total % 3600) / 60;
        long s = total % 60;
        if (h > 0) return String.format(java.util.Locale.US, "%02d:%02d:%02d", h, m, s);
        return String.format(java.util.Locale.US, "%02d:%02d", m, s);
    }
}
