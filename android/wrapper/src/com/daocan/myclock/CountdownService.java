package com.daocan.myclock;

import android.app.Notification;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONObject;

/**
 * 倒计时前台服务：
 *  - 用常驻通知显示“还剩多久”（系统 chronometer，锁屏/后台也会走）
 *  - 用 AlarmManager 在到点兜底（进程被杀也能响）
 *  - 通知栏可暂停 / 继续 / 取消
 *
 * 只跟踪顶部条当前显示的那一个倒计时，符合“手机倒计时”单计时器的习惯。
 */
public class CountdownService extends Service {
    public static final String ACTION_SYNC = "com.daocan.myclock.SYNC";
    public static final String ACTION_PAUSE = "com.daocan.myclock.PAUSE";
    public static final String ACTION_RESUME = "com.daocan.myclock.RESUME";
    public static final String ACTION_CANCEL = "com.daocan.myclock.CANCEL";

    private Handler handler;
    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            JSONObject state = TimerStore.load(CountdownService.this);
            if (!state.optBoolean("running", false)) return;
            long endAt = state.optLong("endAt", 0L);
            if (endAt > 0 && System.currentTimeMillis() >= endAt) {
                TimerRuntime.finish(CountdownService.this);
                return;
            }
            handler.postDelayed(this, 500);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
        Notifier.createChannels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notifier.createChannels(this);
        String action = intent == null ? null : intent.getAction();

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
            return START_NOT_STICKY;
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

        // START_STICKY 重启（intent 为 null）：从本地状态恢复
        restore();
        return START_STICKY;
    }

    private void applyState(JSONObject state) {
        String id = state.optString("id", "");
        if (id.isEmpty()) {
            TimerRuntime.clearState(this);
            stopSelf();
            return;
        }

        long now = System.currentTimeMillis();
        boolean running = state.optBoolean("running", false);
        if (running) {
            long endAt = state.optLong("endAt", 0L);
            if (endAt <= now) {
                TimerRuntime.finish(this);
                return;
            }
            startForeground(
                    Notifier.TIMER_NOTIFICATION_ID,
                    Notifier.runningNotification(this, state.optString("name", "任务"), endAt));
            TimerRuntime.schedule(this, endAt);
            startTicker();
        } else {
            long remaining = Math.max(0L, state.optLong("remainingMs", 0L));
            cancelTicker();
            TimerRuntime.cancelAlarm(this);
            startForeground(
                    Notifier.TIMER_NOTIFICATION_ID,
                    Notifier.pausedNotification(this, state.optString("name", "任务"), remaining));
            stopForeground(false);
            stopSelf();
        }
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
        cancelTicker();
        startForeground(
                Notifier.TIMER_NOTIFICATION_ID,
                Notifier.pausedNotification(this, state.optString("name", "任务"), remaining));
        stopForeground(false);
        stopSelf();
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
        applyState(state);
    }

    private void restore() {
        JSONObject state = TimerStore.load(this);
        if (state.optString("id", "").isEmpty()) {
            stopSelf();
            return;
        }
        applyState(state);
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
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
