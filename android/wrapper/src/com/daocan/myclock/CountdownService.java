package com.daocan.myclock;

import android.app.Service;
import android.content.Intent;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;

import org.json.JSONObject;

/**
 * 倒计时前台服务：
 *  - 常驻通知显示剩余时间（系统 chronometer）
 *  - 离开 App 时显示顶部系统悬浮条（需要悬浮窗权限）
 *  - AlarmManager 到点兜底（进程被杀也能响）
 *  - 通知栏 / 悬浮条都可暂停、继续、取消
 *
 * 只跟踪顶部条当前显示的那一个倒计时，符合“手机倒计时”单计时器的习惯。
 */
public class CountdownService extends Service {
    public static final String ACTION_SYNC = "com.daocan.myclock.SYNC";
    public static final String ACTION_PAUSE = "com.daocan.myclock.PAUSE";
    public static final String ACTION_RESUME = "com.daocan.myclock.RESUME";
    public static final String ACTION_CANCEL = "com.daocan.myclock.CANCEL";
    public static final String ACTION_FINISHED = "com.daocan.myclock.FINISHED";
    /** 通知栏“悬浮条”：把被“消去”的顶部悬浮条重新叫回来。 */
    public static final String ACTION_SHOW_OVERLAY = "com.daocan.myclock.SHOW_OVERLAY";

    private Handler handler;
    private TimerOverlay overlay;

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            JSONObject state = TimerStore.load(CountdownService.this);
            if (state.optBoolean("finished", false)) {
                // 被通知振动/系统打断后自动续上，保证“响着响着不震了”不会发生
                AlarmVibrator.ensure(
                        CountdownService.this,
                        state.optString("vibratePattern", "normal"),
                        state.optString("alertMode", "both"));
                refreshOverlay(state);
                handler.postDelayed(this, 1000L);
                return;
            }
            if (state.optString("id", "").isEmpty()) {
                stopSelf();
                return;
            }
            boolean running = state.optBoolean("running", false);
            long endAt = state.optLong("endAt", 0L);
            if (running && endAt > 0 && System.currentTimeMillis() >= endAt) {
                TimerRuntime.finish(CountdownService.this);
                return;
            }
            refreshOverlay(state);
            handler.postDelayed(this, 500L);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
        Notifier.createChannels(this);
        overlay = new TimerOverlay(this, new TimerOverlay.Listener() {
            @Override
            public void onToggle() {
                JSONObject state = TimerStore.load(CountdownService.this);
                if (state.optBoolean("finished", false)) {
                    dismissFinished();
                    return;
                }
                if (state.optBoolean("running", false)) {
                    pauseTimer();
                } else {
                    resumeTimer();
                }
            }

            @Override
            public void onReset() {
                JSONObject state = TimerStore.load(CountdownService.this);
                if (state.optBoolean("finished", false)) {
                    openApp();
                    return;
                }
                resetTimer();
            }

            @Override
            public void onOpenApp() {
                openApp();
            }

            @Override
            public void onDismiss() {
                dismissOverlay();
            }
        });
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notifier.createChannels(this);
        String action = intent == null ? null : intent.getAction();

        if (ACTION_FINISHED.equals(action)) {
            showFinished();
            return START_STICKY;
        }

        if (ACTION_SYNC.equals(action)) {
            String json = intent.getStringExtra("json");
            if (json == null || json.isEmpty()) {
                TimerRuntime.clearState(this);
                stopSelf();
                return START_NOT_STICKY;
            }
            try {
                JSONObject state = new JSONObject(json);
                TimerStore.save(this, state);
                applyState(state);
            } catch (Exception e) {
                stopSelf();
            }
            return START_STICKY;
        }

        if (ACTION_PAUSE.equals(action)) {
            pauseTimer();
            return START_STICKY;
        }
        if (ACTION_RESUME.equals(action)) {
            resumeTimer();
            return START_STICKY;
        }
        if (ACTION_CANCEL.equals(action)) {
            TimerRuntime.cancel(this);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_SHOW_OVERLAY.equals(action)) {
            TimerStore.setOverlayDismissed(this, false);
            JSONObject state = TimerStore.load(this);
            if (state.optString("id", "").isEmpty()) {
                // 没有正在计的倒计时：直接收工（同时避免“启动了前台服务却没 startForeground”）
                stopSelf();
                return START_NOT_STICKY;
            }
            applyState(state);
            return START_STICKY;
        }

        restore();
        return START_STICKY;
    }

    private void applyState(JSONObject state) {
        if (state.optBoolean("finished", false)) {
            showFinished();
            return;
        }
        String id = state.optString("id", "");
        if (id.isEmpty()) {
            TimerRuntime.clearState(this);
            stopSelf();
            return;
        }

        long now = System.currentTimeMillis();
        boolean running = state.optBoolean("running", false);
        String name = state.optString("name", "任务");
        if (running) {
            long endAt = state.optLong("endAt", 0L);
            if (endAt <= now) {
                TimerRuntime.finish(this);
                return;
            }
            startForeground(Notifier.TIMER_NOTIFICATION_ID, Notifier.runningNotification(this, name, endAt));
            TimerRuntime.schedule(this, endAt);
        } else {
            long remaining = Math.max(0L, state.optLong("remainingMs", 0L));
            TimerRuntime.cancelAlarm(this);
            startForeground(Notifier.TIMER_NOTIFICATION_ID, Notifier.pausedNotification(this, name, remaining));
        }
        startTicker();
        refreshOverlay(state);
    }

    private void pauseTimer() {
        JSONObject state = TimerStore.load(this);
        if (state.optString("id", "").isEmpty()) {
            stopSelf();
            return;
        }
        long now = System.currentTimeMillis();
        long remaining = state.optBoolean("running", false)
                ? Math.max(0L, state.optLong("endAt", now) - now)
                : Math.max(0L, state.optLong("remainingMs", 0L));
        try {
            state.put("running", false);
            state.put("endAt", 0L);
            state.put("remainingMs", remaining);
        } catch (Exception e) {
            // ignore
        }
        TimerStore.save(this, state);
        TimerRuntime.cancelAlarm(this);
        TimerStore.setOverlayDismissed(this, false);
        startForeground(
                Notifier.TIMER_NOTIFICATION_ID,
                Notifier.pausedNotification(this, state.optString("name", "任务"), remaining));
        startTicker();
        refreshOverlay(state);
    }

    private void resumeTimer() {
        JSONObject state = TimerStore.load(this);
        if (state.optString("id", "").isEmpty()) {
            stopSelf();
            return;
        }
        long remaining = Math.max(1000L, state.optLong("remainingMs", 0L));
        long endAt = System.currentTimeMillis() + remaining;
        try {
            state.put("running", true);
            state.put("endAt", endAt);
            state.put("remainingMs", remaining);
        } catch (Exception e) {
            // ignore
        }
        TimerStore.save(this, state);
        TimerStore.setOverlayDismissed(this, false);
        applyState(state);
    }

    private void resetTimer() {
        JSONObject state = TimerStore.load(this);
        if (state.optString("id", "").isEmpty()) {
            return;
        }
        long roundSeconds = Math.max(1L, state.optLong("roundSeconds", 600L));
        try {
            state.put("running", false);
            state.put("endAt", 0L);
            state.put("remainingMs", roundSeconds * 1000L);
        } catch (Exception e) {
            // ignore
        }
        TimerStore.save(this, state);
        TimerRuntime.cancelAlarm(this);
        TimerStore.setOverlayDismissed(this, false);
        startForeground(
                Notifier.TIMER_NOTIFICATION_ID,
                Notifier.pausedNotification(this, state.optString("name", "任务"), roundSeconds * 1000L));
        startTicker();
        refreshOverlay(state);
    }

    private void restore() {
        JSONObject state = TimerStore.load(this);
        if (state.optString("id", "").isEmpty()) {
            stopSelf();
            return;
        }
        applyState(state);
    }

    private void showFinished() {
        JSONObject state = TimerStore.load(this);
        if (!state.optBoolean("finished", false)) return;
        String name = state.optString("name", "任务");
        String mode = state.optString("alertMode", "both");
        startForeground(
                Notifier.ALARM_NOTIFICATION_ID,
                Notifier.buildAlarm(this, name, mode, state.optInt("ringDuration", 0)));
        Notifier.cancelTimerNotification(this);
        // 通知本身也会震一下，等它震完再接管，避免两个震动互相取消
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                JSONObject current = TimerStore.load(CountdownService.this);
                if (!current.optBoolean("finished", false)) return;
                AlarmVibrator.start(
                        CountdownService.this,
                        current.optString("vibratePattern", "normal"),
                        current.optString("alertMode", "both"));
            }
        }, 600L);
        startTicker();
        refreshOverlay(state);
    }

    private void dismissFinished() {
        TimerStore.clearPendingAlarm(this);
        Notifier.cancelAlarmNotification(this);
        AlarmVibrator.stop(this);
        TimerStore.setOverlayDismissed(this, false);
        if (overlay != null) overlay.hide();
        if (handler != null) handler.removeCallbacksAndMessages(null);
        stopForeground(true);
        stopSelf();
    }

    /** 悬浮条上的“消去”：计时中只是收起，回 App 暂停/继续后恢复；已到点则彻底停掉闹钟。 */
    private void dismissOverlay() {
        JSONObject state = TimerStore.load(this);
        if (state.optBoolean("finished", false)) {
            dismissFinished();
            return;
        }
        TimerStore.setOverlayDismissed(this, true);
        if (overlay != null) overlay.hide();
    }

    private void openApp() {
        Intent intent = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("alarm", true);
        try {
            startActivity(intent);
        } catch (Exception e) {
            // ignore
        }
    }

    /** 只在 App 不在前台时显示顶部悬浮条；App 回到前台用应用内顶栏。 */
    private void refreshOverlay(JSONObject state) {
        if (overlay == null) return;
        String id = state.optString("id", "");
        boolean enabled = state.optBoolean("overlayEnabled", true);
        boolean canDraw = Settings.canDrawOverlays(this);
        boolean finished = state.optBoolean("finished", false);
        boolean dismissed = TimerStore.isOverlayDismissed(this);
        // 到点了必须弹出来；计时中被“消去”过就先收着，等用户在 App 里暂停/继续后再恢复
        boolean show = !id.isEmpty()
                && enabled
                && canDraw
                && !MainActivity.isForeground
                && (finished || !dismissed);
        if (!show) {
            overlay.hide();
            return;
        }
        if (finished) {
            overlay.show();
            overlay.update(
                    state.optString("name", "任务"),
                    false,
                    0L,
                    0L,
                    state.optInt("nameSize", 14),
                    state.optInt("timeSize", 24),
                    state.optInt("buttonSize", 34),
                    true,
                    state.optString("accentColor", "#2f6bdf"),
                    state.optString("overlayBgColor", "#1b2430"),
                    state.optInt("overlayOpacity", 82),
                    true);
            return;
        }
        boolean running = state.optBoolean("running", false);
        long endAt = state.optLong("endAt", 0L);
        long remaining = running
                ? Math.max(0L, endAt - System.currentTimeMillis())
                : Math.max(0L, state.optLong("remainingMs", 0L));
        overlay.show();
        overlay.update(
                state.optString("name", "任务"),
                running,
                endAt,
                remaining,
                state.optInt("nameSize", 14),
                state.optInt("timeSize", 24),
                state.optInt("buttonSize", 34),
                state.optBoolean("showReset", true),
                state.optString("accentColor", "#2f6bdf"),
                state.optString("overlayBgColor", "#1b2430"),
                state.optInt("overlayOpacity", 82),
                false);
    }

    private void startTicker() {
        cancelTicker();
        handler.postDelayed(ticker, 300);
    }

    private void cancelTicker() {
        if (handler != null) handler.removeCallbacks(ticker);
    }

    @Override
    public void onDestroy() {
        cancelTicker();
        if (handler != null) handler.removeCallbacksAndMessages(null);
        if (overlay != null) overlay.hide();
        // 闹钟正在响时服务被回收/重启，不能把震动一起带走
        if (!TimerStore.load(this).optBoolean("finished", false)) AlarmVibrator.stop(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
