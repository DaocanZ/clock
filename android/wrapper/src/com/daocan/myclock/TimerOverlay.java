package com.daocan.myclock;

import android.content.Context;
import android.graphics.PixelFormat;
import android.os.Build;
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

/**
 * 顶部系统悬浮条：TYPE_APPLICATION_OVERLAY，离开 App、回到桌面、打开其它应用时
 * 仍然贴在屏幕顶端，显示完整任务名 + 倒计时 + 暂停/重置。
 */
final class TimerOverlay {
    interface Listener {
        void onToggle();
        void onReset();
        void onOpenApp();
    }

    private final Context context;
    private final Listener listener;
    private WindowManager windowManager;
    private View root;
    private TextView nameView;
    private Chronometer chrono;
    private TextView pausedTime;
    private Button pauseButton;
    private Button resetButton;
    private boolean visible = false;
    private String lastName = "";
    private boolean lastRunning = false;
    private long lastEndAt = 0L;
    private long lastRemaining = -1L;
    private int lastNameSize = -1;
    private int lastTimeSize = -1;
    private int lastButtonSize = -1;
    private boolean lastShowReset = true;

    TimerOverlay(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    boolean isVisible() {
        return visible;
    }

    private void bindViews(View view) {
        nameView = view.findViewById(R.id.overlay_name);
        chrono = view.findViewById(R.id.overlay_chrono);
        pausedTime = view.findViewById(R.id.overlay_paused_time);
        pauseButton = view.findViewById(R.id.overlay_pause);
        resetButton = view.findViewById(R.id.overlay_reset);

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
            WindowManager.LayoutParams params = new WindowManager.LayoutParams(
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
            lastName = "";
            lastRunning = false;
            lastEndAt = 0L;
            lastRemaining = -1L;
        } catch (Exception e) {
            visible = false;
            root = null;
            windowManager = null;
        }
    }

    void update(
            String name,
            boolean running,
            long endAt,
            long remainingMs,
            int nameSize,
            int timeSize,
            int buttonSize,
            boolean showReset) {
        if (!visible || root == null) return;
        long compareRemaining = running ? 0L : remainingMs;
        if (name.equals(lastName)
                && running == lastRunning
                && endAt == lastEndAt
                && compareRemaining == lastRemaining
                && nameSize == lastNameSize
                && timeSize == lastTimeSize
                && buttonSize == lastButtonSize
                && showReset == lastShowReset) {
            return;
        }
        lastName = name;
        lastRunning = running;
        lastEndAt = endAt;
        lastRemaining = compareRemaining;
        lastNameSize = nameSize;
        lastTimeSize = timeSize;
        lastButtonSize = buttonSize;
        lastShowReset = showReset;

        nameView.setText(name);
        nameView.setTextSize(TypedValue.COMPLEX_UNIT_DIP, Math.max(9, nameSize));
        chrono.setTextSize(TypedValue.COMPLEX_UNIT_DIP, Math.max(16, timeSize));
        pausedTime.setTextSize(TypedValue.COMPLEX_UNIT_DIP, Math.max(16, timeSize));

        int buttonHeight = dp(Math.max(28, buttonSize));
        int buttonText = Math.max(10, Math.round(buttonSize * 0.34f));
        ViewGroup.LayoutParams pauseParams = pauseButton.getLayoutParams();
        pauseParams.height = buttonHeight;
        pauseButton.setLayoutParams(pauseParams);
        pauseButton.setTextSize(TypedValue.COMPLEX_UNIT_DIP, buttonText);
        ViewGroup.LayoutParams resetParams = resetButton.getLayoutParams();
        resetParams.height = buttonHeight;
        resetButton.setLayoutParams(resetParams);
        resetButton.setTextSize(TypedValue.COMPLEX_UNIT_DIP, buttonText);
        resetButton.setVisibility(showReset ? View.VISIBLE : View.GONE);

        if (running) {
            pausedTime.setVisibility(View.GONE);
            chrono.setVisibility(View.VISIBLE);
            chrono.stop();
            // Chronometer 使用 elapsedRealtime 作为基准，不能传 epoch 时间戳
            chrono.setBase(SystemClock.elapsedRealtime() + Math.max(0L, remainingMs));
            chrono.setCountDown(true);
            chrono.start();
            pauseButton.setText("暂停");
        } else {
            chrono.stop();
            chrono.setVisibility(View.GONE);
            pausedTime.setVisibility(View.VISIBLE);
            pausedTime.setText(formatMs(remainingMs));
            pauseButton.setText("继续");
        }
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
