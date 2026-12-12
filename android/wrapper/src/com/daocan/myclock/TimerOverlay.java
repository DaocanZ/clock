package com.daocan.myclock;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.graphics.Typeface;
import android.os.SystemClock;
import android.provider.Settings;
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
        void onDragEnd(int y);

        void onScaleEnd(float scale);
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

    /** 拖动状态 */
    private float downRawY = 0f;
    private int dragStartY = 0;
    private boolean dragging = false;
    private boolean touchThrough = false;

    /** 整体缩放（右下角手柄上下拖） */
    private TextView gripView;
    private android.widget.LinearLayout rowView;
    private float scale = 1f;
    private boolean resizing = false;
    private float resizeStartY = 0f;
    private float resizeStartScale = 1f;

    /** 最近一次状态，缩放重绘时复用。 */
    private JSONObject lastState;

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
        gripView = view.findViewById(R.id.overlay_grip);
        rowView = view.findViewById(R.id.overlay_row);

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
        // 右下角手柄：上下拖 = 整体等比缩放（字号/按钮/内边距一起变）
        if (gripView != null) {
            gripView.setOnTouchListener(new View.OnTouchListener() {
                @Override
                public boolean onTouch(View v, android.view.MotionEvent event) {
                    if (touchThrough) return false;
                    switch (event.getActionMasked()) {
                        case android.view.MotionEvent.ACTION_DOWN:
                            resizeStartY = event.getRawY();
                            resizeStartScale = scale;
                            resizing = false;
                            return true;
                        case android.view.MotionEvent.ACTION_MOVE: {
                            float delta = event.getRawY() - resizeStartY;
                            if (!resizing && Math.abs(delta) < dp(4)) return true;
                            resizing = true;
                            float base = Math.max(dp(80), root.getHeight());
                            float next = resizeStartScale * (1f + delta / base);
                            next = (float) clampDouble(next, 0.3, 4.0);
                            if (Math.abs(next - scale) > 0.002f) {
                                scale = next;
                                if (lastState != null) update(lastState);
                            }
                            return true;
                        }
                        case android.view.MotionEvent.ACTION_UP:
                        case android.view.MotionEvent.ACTION_CANCEL:
                            if (resizing) {
                                resizing = false;
                                listener.onScaleEnd(scale);
                            }
                            return true;
                        default:
                            return false;
                    }
                }
            });
        }

        // 整条都可以按住上下拖；没移动就算一次点击（打开 App）
        root.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View v, android.view.MotionEvent event) {
                if (touchThrough) return false;
                switch (event.getActionMasked()) {
                    case android.view.MotionEvent.ACTION_DOWN:
                        downRawY = event.getRawY();
                        dragStartY = params == null ? 0 : params.y;
                        dragging = false;
                        return true;
                    case android.view.MotionEvent.ACTION_MOVE: {
                        if (params == null || windowManager == null) return true;
                        float delta = event.getRawY() - downRawY;
                        if (!dragging && Math.abs(delta) < dp(6)) return true;
                        dragging = true;
                        int target = (int) (dragStartY + delta);
                        int maxY = Math.max(0, context.getResources().getDisplayMetrics().heightPixels
                                - root.getHeight() - dp(8));
                        params.y = Math.min(maxY, Math.max(dp(-400), target));
                        try {
                            windowManager.updateViewLayout(root, params);
                        } catch (Exception e) {
                            // ignore
                        }
                        return true;
                    }
                    case android.view.MotionEvent.ACTION_UP:
                    case android.view.MotionEvent.ACTION_CANCEL:
                        if (dragging) {
                            dragging = false;
                            if (params != null) listener.onDragEnd(params.y);
                        } else if (event.getActionMasked() == android.view.MotionEvent.ACTION_UP) {
                            listener.onOpenApp();
                        }
                        return true;
                    default:
                        return false;
                }
            }
        });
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
        lastState = state;

        String name = state.optString("name", "任务");
        boolean finished = state.optBoolean("finished", false);
        boolean running = state.optBoolean("running", false);
        long endAt = state.optLong("endAt", 0L);
        long remaining = running
                ? Math.max(0L, endAt - System.currentTimeMillis())
                : Math.max(0L, state.optLong("remainingMs", 0L));

        // 不做任何“舒适度”下限：用户想多小就多小，只挡住 0/负数这种非法值
        // 整体缩放：手柄拖出来的倍数，作用在字号/按钮/内边距上
        if (!resizing) {
            scale = (float) clampDouble(state.optDouble("scale", 1), 0.3, 4.0);
        }
        float useScale = scale;
        int nameSize = Math.max(1, Math.round(state.optInt("nameSize", 14) * useScale));
        int timeSize = Math.max(1, Math.round(state.optInt("timeSize", 24) * useScale));
        int buttonSize = Math.max(1, Math.round(state.optInt("buttonSize", 34) * useScale));
        // 行距/字距/圆角/位置都按用户设的值来，只挡非法值
        boolean showName = state.optBoolean("showName", true);
        boolean showReset = state.optBoolean("showReset", true);
        boolean showDismiss = state.optBoolean("showDismiss", true);
        int topOffset = state.optInt("topOffset", 0);
        int padTop = state.optInt("padTop", 10);
        int padBottom = state.optInt("padBottom", 10);
        int padSide = state.optInt("padSide", 14);
        int rowGap = state.optInt("rowGap", 6);
        String widthMode = state.optString("overlayWidth", "full");
        touchThrough = state.optBoolean("touchThrough", false);
        int dragY = state.optInt("dragY", -1);
        int radius = clamp(state.optInt("overlayRadius", 14), 0, 400);
        String font = state.optString("font", "system");
        String timeFont = state.optString("timeFont", "mono");
        String weight = state.optString("weight", "bold");
        String align = state.optString("align", "left");
        float lineHeight = (float) clampDouble(state.optDouble("lineHeight", 1.3), 0.2, 6.0);
        float letterSpacing = (float) clampDouble(state.optDouble("letterSpacing", 0.01), -0.5, 2.0);
        boolean nameColorOn = state.optBoolean("nameColorOn", false);
        String nameColor = state.optString("nameColor", "#f2f6ff");
        boolean timeColorOn = state.optBoolean("timeColorOn", false);
        String timeColor = state.optString("timeColor", "#2f6bdf");
        String accentColor = state.optString("accentColor", "#2f6bdf");
        String overlayBgColor = state.optString("overlayBgColor", "#1b2430");
        int overlayOpacity = clamp(state.optInt("overlayOpacity", 82), 0, 100);

        // 运行中不把逐秒变化的 remaining 算进签名，否则每秒都要重设 Chronometer 基准
        String nextKey = name + "|" + finished + "|" + running + "|" + endAt + "|"
                + (running ? 0L : remaining)
                + "|" + nameSize + "|" + timeSize + "|" + buttonSize
                + "|" + showName + "|" + showReset + "|" + showDismiss + "|" + topOffset
                + "|" + widthMode + "|" + radius + "|" + touchThrough + "|" + dragY + "|" + accentColor + "|" + overlayBgColor
                + "|" + overlayOpacity + "|" + font + "|" + timeFont + "|" + weight + "|" + align
                + "|" + lineHeight + "|" + letterSpacing + "|" + nameColorOn + "|" + nameColor
                + "|" + timeColorOn + "|" + timeColor + "|" + useScale
                + "|" + padTop + "|" + padBottom + "|" + padSide + "|" + rowGap;
        if (nextKey.equals(key)) return;
        key = nextKey;

        // 内边距/行间距完全按设置来（负值也允许，负的行间距会让两行叠一点）
        root.setPadding(dp(padSide), dp(padTop), dp(padSide), dp(padBottom));
        if (rowView != null) {
            ViewGroup.LayoutParams rlp = rowView.getLayoutParams();
            if (rlp instanceof ViewGroup.MarginLayoutParams) {
                ViewGroup.MarginLayoutParams mlp = (ViewGroup.MarginLayoutParams) rlp;
                if (mlp.topMargin != dp(rowGap)) {
                    mlp.topMargin = dp(rowGap);
                    rowView.setLayoutParams(mlp);
                }
            }
        }

        // 名字区域
        // 任务名永远完整显示：不设 maxLines、不省略，写多少行就多少行
        nameView.setVisibility(showName ? View.VISIBLE : View.GONE);
        nameView.setText(name);
        nameView.setTextSize(TypedValue.COMPLEX_UNIT_DIP, nameSize);
        nameView.setTypeface(styled(font, weight));
        nameView.setLineSpacing(0f, lineHeight);
        nameView.setLetterSpacing(letterSpacing);
        nameView.setGravity(gravityOf(align));

        chrono.setTextSize(TypedValue.COMPLEX_UNIT_DIP, timeSize);
        chrono.setTypeface(styled(timeFont, "bold"));
        chrono.setLetterSpacing(letterSpacing);
        pausedTime.setTextSize(TypedValue.COMPLEX_UNIT_DIP, timeSize);
        pausedTime.setTypeface(styled(timeFont, "bold"));
        pausedTime.setLetterSpacing(letterSpacing);

        int buttonHeight = dp(buttonSize);
        int buttonText = Math.max(1, Math.round(buttonSize * 0.34f));
        applyButtonSize(pauseButton, buttonHeight, buttonText);
        applyButtonSize(resetButton, buttonHeight, buttonText);
        if (dismissButton != null) {
            dismissButton.setTextSize(TypedValue.COMPLEX_UNIT_DIP, buttonText);
            dismissButton.setVisibility(showDismiss ? View.VISIBLE : View.GONE);
        }

        // 拖动过程中别被每秒的刷新拉回去
        if (!dragging) applyWindow(dragY >= 0 ? dragY : topOffset, widthMode);
        applyColors(accentColor, overlayBgColor, overlayOpacity, radius,
                nameColorOn, nameColor, timeColorOn, timeColor);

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
    private void applyWindow(int y, String widthMode) {
        if (windowManager == null || params == null || root == null) return;
        int newWidth = "wrap".equals(widthMode)
                ? WindowManager.LayoutParams.WRAP_CONTENT
                : WindowManager.LayoutParams.MATCH_PARENT;
        int newGravity = "wrap".equals(widthMode)
                ? Gravity.TOP | Gravity.CENTER_HORIZONTAL
                : Gravity.TOP | Gravity.START;
        int newY = Math.max(dp(-4000), y);
        int baseFlags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
        int newFlags = touchThrough
                ? baseFlags | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                : baseFlags;
        if (params.width == newWidth && params.gravity == newGravity
                && params.y == newY && params.flags == newFlags) {
            return;
        }
        params.width = newWidth;
        params.gravity = newGravity;
        params.y = newY;
        params.flags = newFlags;
        try {
            windowManager.updateViewLayout(root, params);
        } catch (Exception e) {
            // ignore
        }
    }

    private void applyColors(
            String accentHex, String bgHex, int opacity, int radiusDp,
            boolean nameColorOn, String nameColor, boolean timeColorOn, String timeColor) {
        int accent = parseColor(accentHex, 0xFF2F6BDF);
        int bg = parseColor(bgHex, 0xFF1B2430);
        int alpha = Math.round(clamp(opacity, 0, 100) / 100f * 255f);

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
        if (nameColorOn) nameView.setTextColor(parseColor(nameColor, textColor));
        chrono.setTextColor(timeColorOn ? parseColor(timeColor, accent) : accent);
        pausedTime.setTextColor(timeColorOn ? parseColor(timeColor, accent) : accent);
        pauseButton.setTextColor(luminance(accent) > 0.66f ? 0xFF111827 : 0xFFFFFFFF);
        pauseButton.setBackgroundTintList(ColorStateList.valueOf(accent));

        float shadowRadius = lightBg ? 0f : 1.5f;
        nameView.setShadowLayer(shadowRadius, 0, 1, 0x77000000);
        chrono.setShadowLayer(shadowRadius, 0, 1, 0x77000000);
        pausedTime.setShadowLayer(shadowRadius, 0, 1, 0x77000000);
    }

    private static Typeface family(String name) {
        if ("mono".equals(name)) return Typeface.MONOSPACE;
        if ("serif".equals(name)) return Typeface.SERIF;
        return Typeface.SANS_SERIF;
    }

    private static Typeface styled(String familyName, String weight) {
        Typeface family = family(familyName);
        if ("bold".equals(weight)) return Typeface.create(family, Typeface.BOLD);
        if ("medium".equals(weight)) {
            if (Build.VERSION.SDK_INT >= 28) return Typeface.create(family, 600, false);
            return Typeface.create(family, Typeface.BOLD);
        }
        return Typeface.create(family, Typeface.NORMAL);
    }

    private static int gravityOf(String align) {
        if ("center".equals(align)) return Gravity.CENTER_HORIZONTAL;
        if ("right".equals(align)) return Gravity.END;
        return Gravity.START;
    }

    private static double clampDouble(double value, double min, double max) {
        return Math.min(max, Math.max(min, value));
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
