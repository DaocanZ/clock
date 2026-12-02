package com.daocan.myclock;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONObject;

/** 调度、结束、取消倒计时的共享逻辑（服务 / 广播 / 通知操作都会用到）。 */
final class TimerRuntime {
    private static final int ALARM_REQUEST_CODE = 4242;

    private TimerRuntime() {}

    static PendingIntent alarmIntent(Context context) {
        Intent intent = new Intent(context, TimerAlarmReceiver.class)
                .setAction(TimerAlarmReceiver.ACTION_TIMER_END);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, ALARM_REQUEST_CODE, intent, flags);
    }

    static void schedule(Context context, long endAt) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) return;
        PendingIntent intent = alarmIntent(context);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms()) {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endAt, intent);
            } else {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endAt, intent);
            }
        } catch (Exception e) {
            try {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endAt, intent);
            } catch (Exception ignored) {
                // 前台服务自身的 Handler 仍然会兜底
            }
        }
    }

    static void cancelAlarm(Context context) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager != null) manager.cancel(alarmIntent(context));
        alarmIntent(context).cancel();
    }

    /** 到点：标记结束；前台交给网页弹窗，后台保留服务显示“时间到”悬浮条 + 系统闹钟通知。 */
    static void finish(Context context) {
        JSONObject state = TimerStore.load(context);
        String id = state.optString("id", "");
        if (id.isEmpty() || !state.optBoolean("running", false)) return;

        long now = System.currentTimeMillis();
        long endAt = state.optLong("endAt", 0L);
        if (state.optBoolean("running", false) && endAt > now + 1000L) {
            // 提前触发（例如重启恢复）则重新排
            schedule(context, endAt);
            return;
        }

        TimerStore.markFinished(context);
        cancelAlarm(context);

        String name = state.optString("name", "任务");
        String mode = state.optString("alertMode", "both");
        String pattern = state.optString("vibratePattern", "normal");

        if (MainActivity.isForeground) {
            Notifier.cancelTimerNotification(context);
            context.stopService(new Intent(context, CountdownService.class));
            // 前台由网页弹窗负责铃声，但震动统一由原生接管：
            // 以前这里会 AlarmVibrator.stop()，正好把网页刚启动的震动掐掉（响铃不震的元凶）。
            AlarmVibrator.start(context, pattern, mode);
            return;
        }

        TimerStore.setPendingAlarm(context, id, name);

        Intent service = new Intent(context, CountdownService.class)
                .setAction(CountdownService.ACTION_FINISHED);
        boolean started = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(service);
            } else {
                context.startService(service);
            }
            started = true;
        } catch (Exception e) {
            started = false;
        }

        if (!started) {
            // 后台启动前台服务被限制时的兜底：只发系统闹钟通知
            Notifier.cancelTimerNotification(context);
            Notifier.postAlarm(context, name, mode, state.optInt("ringDuration", 0));
            AlarmVibrator.start(context, pattern, mode);
        }
    }

    /** 用户从通知栏点“取消”：清掉计时并让 App 下次打开时知道是取消而不是结束。 */
    static void cancel(Context context) {
        JSONObject state = TimerStore.load(context);
        String id = state.optString("id", "");
        if (!id.isEmpty()) TimerStore.setCancelled(context, id);
        TimerStore.clearPendingAlarm(context);
        AlarmVibrator.stop(context);
        clearState(context);
        Notifier.cancelAlarmNotification(context);
    }

    /** 只清掉通知/服务，不写“用户取消”标记（用于 JS 同步空状态 / 重置）。 */
    static void clearState(Context context) {
        boolean ringing = TimerStore.load(context).optBoolean("finished", false)
                || AlarmVibrator.isAlarming();
        TimerStore.clearTimer(context);
        cancelAlarm(context);
        Notifier.cancelTimerNotification(context);
        // 闹钟正在响时不要顺手把震动停掉：用户还没点“知道了/停止”。
        if (!ringing) AlarmVibrator.stop(context);
        context.stopService(new Intent(context, CountdownService.class));
    }
}
