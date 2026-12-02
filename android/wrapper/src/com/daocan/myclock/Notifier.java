package com.daocan.myclock;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;

/** 通知构建：前台倒计时通知、暂停通知、到点闹钟通知。 */
final class Notifier {
    static final int TIMER_NOTIFICATION_ID = 1001;
    static final int ALARM_NOTIFICATION_ID = 1002;

    private static final String CH_RUNNING = "timer_running_v2";
    private static final String CH_PAUSED = "timer_paused_v2";
    private static final String CH_ALARM_SOUND = "alarm_sound";
    private static final String CH_ALARM_VIBRATE = "alarm_vibrate";
    private static final String CH_ALARM_BOTH = "alarm_both";
    private static final String CH_ALARM_SILENT = "alarm_silent";

    private Notifier() {}

    static void createChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;

        // 用 _v2 新 id：渠道一旦创建，重要级别就改不了了（旧渠道是 LOW，
        // 在部分 ROM 上会被折叠进“更多通知”，动作按钮也不渲染）
        NotificationChannel running = new NotificationChannel(CH_RUNNING, "倒计时进行中", NotificationManager.IMPORTANCE_DEFAULT);
        running.setDescription("常驻显示当前倒计时");
        running.setShowBadge(false);
        running.setSound(null, null);
        running.enableVibration(false);
        running.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(running);

        NotificationChannel paused = new NotificationChannel(CH_PAUSED, "倒计时已暂停", NotificationManager.IMPORTANCE_DEFAULT);
        paused.setDescription("暂停中的倒计时");
        paused.setShowBadge(false);
        paused.setSound(null, null);
        paused.enableVibration(false);
        manager.createNotificationChannel(paused);

        Uri alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (alarmSound == null) alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        AudioAttributes alarmAttributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        long[] vibration = new long[] {0, 450, 220, 450, 220, 700};

        createAlarmChannel(manager, CH_ALARM_SOUND, "倒计时结束（铃声）", alarmSound, alarmAttributes, false, vibration);
        createAlarmChannel(manager, CH_ALARM_VIBRATE, "倒计时结束（仅震动）", null, null, true, vibration);
        createAlarmChannel(manager, CH_ALARM_BOTH, "倒计时结束（铃声+震动）", alarmSound, alarmAttributes, true, vibration);
        createAlarmChannel(manager, CH_ALARM_SILENT, "倒计时结束（静音）", null, null, false, null);

        // 旧渠道清掉，免得系统设置里留两条名字一样却不再使用的
        try {
            manager.deleteNotificationChannel("timer_running");
            manager.deleteNotificationChannel("timer_paused");
        } catch (Exception e) {
            // ignore
        }
    }

    private static void createAlarmChannel(
            NotificationManager manager,
            String id,
            CharSequence name,
            Uri sound,
            AudioAttributes attributes,
            boolean vibrate,
            long[] vibration) {
        NotificationChannel channel = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("倒计时结束提醒");
        channel.setShowBadge(true);
        channel.enableVibration(vibrate);
        if (vibration != null && vibrate) channel.setVibrationPattern(vibration);
        if (sound != null) {
            channel.setSound(sound, attributes);
        } else {
            channel.setSound(null, null);
        }
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
    }

    private static Notification.Builder builder(Context context, String channelId) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return new Notification.Builder(context, channelId);
        }
        return new Notification.Builder(context).setPriority(Notification.PRIORITY_HIGH);
    }

    private static int smallIcon() {
        return android.R.drawable.ic_lock_idle_alarm;
    }

    private static PendingIntent openApp(Context context, boolean alarm) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (alarm) intent.putExtra("alarm", true);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, alarm ? 21 : 20, intent, flags);
    }

    private static PendingIntent serviceAction(Context context, String action, int requestCode) {
        Intent intent = new Intent(context, CountdownService.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return PendingIntent.getForegroundService(context, requestCode, intent, flags);
        }
        return PendingIntent.getService(context, requestCode, intent, flags);
    }

    private static PendingIntent broadcastAction(Context context, String action, int requestCode) {
        Intent intent = new Intent(context, TimerAlarmReceiver.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, requestCode, intent, flags);
    }

    /**
     * RemoteViews 里的 Chronometer 用的是 elapsedRealtime 基准，不能直接塞 epoch 时间戳，
     * 否则会显示成“498619:48:16”这种天文数字。
     */
    private static long chronoBase(long endAt) {
        long remaining = Math.max(0L, endAt - System.currentTimeMillis());
        return SystemClock.elapsedRealtime() + remaining;
    }

    /** 按钮画在布局里（部分 ROM 折叠通知不渲染系统 action），这里统一绑定点击。 */
    private static void bindButtons(RemoteViews views, Context context, boolean running) {
        views.setTextViewText(R.id.notif_pause, running ? "暂停" : "继续");
        views.setOnClickPendingIntent(
                R.id.notif_pause,
                serviceAction(context, running ? CountdownService.ACTION_PAUSE : CountdownService.ACTION_RESUME,
                        running ? 31 : 33));
        views.setOnClickPendingIntent(
                R.id.notif_overlay,
                serviceAction(context, CountdownService.ACTION_SHOW_OVERLAY, 36));
        views.setOnClickPendingIntent(
                R.id.notif_cancel,
                broadcastAction(context, TimerAlarmReceiver.ACTION_CANCEL_TIMER, 32));
        views.setOnClickPendingIntent(R.id.notif_open, openApp(context, false));
    }

    /** 折叠态自定义布局：时间在左，任务名在右多行显示，不省略。 */
    private static RemoteViews compactTaskView(
            Context context, String name, long endAt, long remainingMs, boolean running) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.notif_compact);
        views.setTextViewText(R.id.compact_task, name);
        if (running) {
            views.setViewVisibility(R.id.compact_chrono, View.VISIBLE);
            views.setViewVisibility(R.id.compact_paused_time, View.GONE);
            views.setChronometer(R.id.compact_chrono, chronoBase(endAt), null, true);
            views.setChronometerCountDown(R.id.compact_chrono, true);
        } else {
            views.setViewVisibility(R.id.compact_chrono, View.GONE);
            views.setViewVisibility(R.id.compact_paused_time, View.VISIBLE);
            views.setTextViewText(R.id.compact_paused_time, formatMs(remainingMs));
        }
        bindButtons(views, context, running);
        return views;
    }

    /** 展开态自定义布局：任务名多行完整显示，不省略。 */
    private static RemoteViews bigTaskView(
            Context context, String name, long endAt, long remainingMs, boolean running) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.notif_timer);
        views.setTextViewText(R.id.notif_task, name);
        views.setTextViewText(R.id.notif_label, running ? "倒计时" : "已暂停");
        if (running) {
            views.setViewVisibility(R.id.notif_chrono, View.VISIBLE);
            views.setViewVisibility(R.id.notif_paused_time, View.GONE);
            views.setChronometer(R.id.notif_chrono, chronoBase(endAt), null, true);
            views.setChronometerCountDown(R.id.notif_chrono, true);
        } else {
            views.setViewVisibility(R.id.notif_chrono, View.GONE);
            views.setViewVisibility(R.id.notif_paused_time, View.VISIBLE);
            views.setTextViewText(R.id.notif_paused_time, formatMs(remainingMs));
        }
        bindButtons(views, context, running);
        return views;
    }

    static Notification runningNotification(Context context, String name, long endAt) {
        Notification.Builder builder = builder(context, CH_RUNNING)
                .setContentTitle(name)
                .setContentText("倒计时进行中")
                .setSmallIcon(smallIcon())
                .setColor(0xFF2F6BDF)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setWhen(endAt)
                .setUsesChronometer(true)
                .setCategory(Notification.CATEGORY_STOPWATCH)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(openApp(context, false))
                .setStyle(new Notification.BigTextStyle().bigText(name))
                .setCustomContentView(compactTaskView(context, name, endAt, 0L, true))
                .setCustomBigContentView(bigTaskView(context, name, endAt, 0L, true));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            builder.setChronometerCountDown(true);
        }
        return builder.build();
    }

    static Notification pausedNotification(Context context, String name, long remainingMs) {
        return builder(context, CH_PAUSED)
                .setContentTitle(name)
                .setContentText("已暂停 · " + formatMs(remainingMs))
                .setSmallIcon(smallIcon())
                .setColor(0xFFB7791F)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_STOPWATCH)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(openApp(context, false))
                .setStyle(new Notification.BigTextStyle().bigText(name + "\n已暂停 · " + formatMs(remainingMs)))
                .setCustomContentView(compactTaskView(context, name, 0L, remainingMs, false))
                .setCustomBigContentView(bigTaskView(context, name, 0L, remainingMs, false))
                .build();
    }

    static Notification buildAlarm(Context context, String name, String mode, int ringDuration) {
        createChannels(context);

        String channel;
        if ("vibrate".equals(mode)) channel = CH_ALARM_VIBRATE;
        else if ("silent".equals(mode)) channel = CH_ALARM_SILENT;
        else if ("sound".equals(mode)) channel = CH_ALARM_SOUND;
        else channel = CH_ALARM_BOTH;

        PendingIntent fullScreen = openApp(context, true);
        RemoteViews compactAlarm = new RemoteViews(context.getPackageName(), R.layout.notif_alarm);
        compactAlarm.setTextViewText(R.id.alarm_task, name);
        // 停止/打开也画在布局里，避免部分 ROM 不渲染系统 action
        compactAlarm.setOnClickPendingIntent(
                R.id.alarm_stop,
                broadcastAction(context, TimerAlarmReceiver.ACTION_STOP_ALARM, 35));
        compactAlarm.setOnClickPendingIntent(R.id.alarm_open, fullScreen);
        Notification.Builder builder = builder(context, channel)
                .setContentTitle("⏰ 时间到！")
                .setContentText(name)
                .setSmallIcon(smallIcon())
                .setColor(0xFFD1242F)
                .setCategory(Notification.CATEGORY_ALARM)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setOnlyAlertOnce(false)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .setContentIntent(fullScreen)
                .setFullScreenIntent(fullScreen, true)
                .setCustomContentView(compactAlarm)
                .setStyle(new Notification.BigTextStyle().bigText("倒计时结束，请完成任务：\n" + name));

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (sound == null) sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if ("sound".equals(mode) || "both".equals(mode)) {
                builder.setSound(sound);
            }
            if ("vibrate".equals(mode) || "both".equals(mode)) {
                builder.setVibrate(new long[] {0, 450, 220, 450, 220, 700});
            }
        }

        Notification notification = builder.build();
        if (ringDuration != -1 && !"silent".equals(mode)) {
            notification.flags |= Notification.FLAG_INSISTENT;
        }
        return notification;
    }

    static void postAlarm(Context context, String name, String mode, int ringDuration) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        manager.notify(ALARM_NOTIFICATION_ID, buildAlarm(context, name, mode, ringDuration));
    }

    static void cancelTimerNotification(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(TIMER_NOTIFICATION_ID);
    }

    static void cancelAlarmNotification(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.cancel(ALARM_NOTIFICATION_ID);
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
