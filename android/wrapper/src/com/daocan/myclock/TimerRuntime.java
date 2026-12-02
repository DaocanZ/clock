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

    /** 到点：标记结束；应用不在前台时发系统闹钟通知并记录待处理提醒。 */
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
        Notifier.cancelTimerNotification(context);
        context.stopService(new Intent(context, CountdownService.class));

        if (!MainActivity.isForeground) {
            String name = state.optString("name", "任务");
            TimerStore.setPendingAlarm(context, id, name);
            Notifier.postAlarm(
                    context,
                    name,
                    state.optString("alertMode", "both"),
                    state.optInt("ringDuration", 0));
        }
    }

    /** 用户从通知栏点“取消”：清掉计时并让 App 下次打开时知道是取消而不是结束。 */
    static void cancel(Context context) {
        JSONObject state = TimerStore.load(context);
        String id = state.optString("id", "");
        if (!id.isEmpty()) TimerStore.setCancelled(context, id);
        clearState(context);
        Notifier.cancelAlarmNotification(context);
    }

    /** 只清掉通知/服务，不写“用户取消”标记（用于 JS 同步空状态 / 重置）。 */
    static void clearState(Context context) {
        TimerStore.clearTimer(context);
        cancelAlarm(context);
        Notifier.cancelTimerNotification(context);
        context.stopService(new Intent(context, CountdownService.class));
    }
}
