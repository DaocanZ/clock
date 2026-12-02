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

/**
 * 通知构建：前台倒计时通知、暂停通知、到点闹钟通知。
 *
 * 全部使用系统标准通知模板 + 标准 action，不使用 setCustomContentView。
 * 自定义 RemoteViews 里只要有一个控件不在白名单（例如 Space），SystemUI 在
 * inflate 时就会抛异常 —— 现象是按钮不显示、点一下就闪退。
 * 标准模板 + 标准 action 是音乐/计时类 App 的通用做法，各家 ROM 都稳。
 */
final class Notifier {
    static final int TIMER_NOTIFICATION_ID = 1001;
    static final int ALARM_NOTIFICATION_ID = 1002;

    private static final String CH_RUNNING = "timer_running_v4";
    private static final String CH_PAUSED = "timer_paused_v4";
    private static final String CH_ALARM_SOUND = "alarm_sound";
    private static final String CH_ALARM_VIBRATE = "alarm_vibrate";
    private static final String CH_ALARM_BOTH = "alarm_both";
    private static final String CH_ALARM_SILENT = "alarm_silent";

    private Notifier() {}

    static void createChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;

        // 渠道创建后重要级别不可改，所以换新 id（保持 DEFAULT + 无声，不打扰）
        NotificationChannel running = new NotificationChannel(
                CH_RUNNING, "倒计时进行中", NotificationManager.IMPORTANCE_DEFAULT);
        running.setDescription("常驻显示当前倒计时");
        running.setShowBadge(false);
        running.setSound(null, null);
        running.enableVibration(false);
        running.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(running);

        NotificationChannel paused = new NotificationChannel(
                CH_PAUSED, "倒计时已暂停", NotificationManager.IMPORTANCE_DEFAULT);
        paused.setDescription("暂停中的倒计时");
        paused.setShowBadge(false);
        paused.setSound(null, null);
        paused.enableVibration(false);
        paused.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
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

        // 旧渠道清掉，免得系统设置里留一堆名字一样却不再使用的
        String[] legacy = {
            "timer_running", "timer_paused",
            "timer_running_v2", "timer_paused_v2",
            "timer_running_v3", "timer_paused_v3",
        };
        for (String id : legacy) {
            try {
                manager.deleteNotificationChannel(id);
            } catch (Exception e) {
                // ignore
            }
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

    private static Notification.Action iconAction(int icon, CharSequence title, PendingIntent intent) {
        return new Notification.Action.Builder(icon, title, intent).build();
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
                .addAction(iconAction(android.R.drawable.ic_media_pause, "暂停",
                        serviceAction(context, CountdownService.ACTION_PAUSE, 31)))
                .addAction(iconAction(android.R.drawable.ic_menu_view, "悬浮条",
                        serviceAction(context, CountdownService.ACTION_SHOW_OVERLAY, 36)))
                .addAction(iconAction(android.R.drawable.ic_menu_close_clear_cancel, "取消",
                        broadcastAction(context, TimerAlarmReceiver.ACTION_CANCEL_TIMER, 32)));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            builder.setChronometerCountDown(true);
        }
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return builder.build();
    }

    static Notification pausedNotification(Context context, String name, long remainingMs) {
        Notification.Builder builder = builder(context, CH_PAUSED)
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
                .addAction(iconAction(android.R.drawable.ic_media_play, "继续",
                        serviceAction(context, CountdownService.ACTION_RESUME, 33)))
                .addAction(iconAction(android.R.drawable.ic_menu_view, "悬浮条",
                        serviceAction(context, CountdownService.ACTION_SHOW_OVERLAY, 37)))
                .addAction(iconAction(android.R.drawable.ic_menu_close_clear_cancel, "取消",
                        broadcastAction(context, TimerAlarmReceiver.ACTION_CANCEL_TIMER, 34)));
        return builder.build();
    }

    static Notification buildAlarm(Context context, String name, String mode, int ringDuration) {
        createChannels(context);

        String channel;
        if ("vibrate".equals(mode)) channel = CH_ALARM_VIBRATE;
        else if ("silent".equals(mode)) channel = CH_ALARM_SILENT;
        else if ("sound".equals(mode)) channel = CH_ALARM_SOUND;
        else channel = CH_ALARM_BOTH;

        PendingIntent fullScreen = openApp(context, true);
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
                .setStyle(new Notification.BigTextStyle().bigText("倒计时结束，请完成任务：\n" + name))
                .addAction(iconAction(android.R.drawable.ic_menu_close_clear_cancel, "停止",
                        broadcastAction(context, TimerAlarmReceiver.ACTION_STOP_ALARM, 35)));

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
