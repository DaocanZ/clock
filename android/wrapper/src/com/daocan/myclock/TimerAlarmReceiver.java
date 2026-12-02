package com.daocan.myclock;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 到点闹钟、通知栏“停止/取消”的广播入口。 */
public class TimerAlarmReceiver extends BroadcastReceiver {
    public static final String ACTION_TIMER_END = "com.daocan.myclock.TIMER_END";
    public static final String ACTION_STOP_ALARM = "com.daocan.myclock.STOP_ALARM";
    public static final String ACTION_CANCEL_TIMER = "com.daocan.myclock.CANCEL_TIMER";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP_ALARM.equals(action)) {
            Notifier.cancelAlarmNotification(context);
            TimerStore.clearPendingAlarm(context);
            AlarmVibrator.stop(context);
            context.stopService(new android.content.Intent(context, CountdownService.class));
            return;
        }
        if (ACTION_CANCEL_TIMER.equals(action)) {
            TimerRuntime.cancel(context);
            return;
        }
        if (ACTION_TIMER_END.equals(action)) {
            TimerRuntime.finish(context);
        }
    }
}
