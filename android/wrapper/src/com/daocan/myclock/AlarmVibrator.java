package com.daocan.myclock;

import android.content.Context;
import android.os.Build;
import android.os.Vibrator;
import android.os.VibrationEffect;

/**
 * 到点震动：直接调用 Vibrator，不依赖通知渠道/通知权限。
 * 重复震动直到用户停止/打开 App；后台也能工作。
 */
final class AlarmVibrator {
    private static Vibrator active;

    private AlarmVibrator() {}

    static void start(Context context, String patternName, String mode) {
        if (!"vibrate".equals(mode) && !"both".equals(mode)) {
            stop(context);
            return;
        }
        stop(context);
        Vibrator vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        if (vibrator == null || !vibrator.hasVibrator()) return;
        long[] pattern = pattern(patternName);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            } else {
                vibrator.vibrate(pattern, 0);
            }
            active = vibrator;
        } catch (Exception e) {
            active = null;
        }
    }

    static void stop(Context context) {
        if (active != null) {
            try {
                active.cancel();
            } catch (Exception e) {
                // ignore
            }
            active = null;
        }
        try {
            Vibrator vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null) vibrator.cancel();
        } catch (Exception e) {
            // ignore
        }
    }

    private static long[] pattern(String name) {
        if ("light".equals(name)) return new long[] {0, 160, 120, 160};
        if ("strong".equals(name)) return new long[] {0, 700, 150, 700, 150, 700, 150, 900};
        return new long[] {0, 420, 200, 420, 200, 640};
    }
}
