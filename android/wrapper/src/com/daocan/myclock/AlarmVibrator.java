package com.daocan.myclock;

import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

/**
 * 到点震动：直接调用 Vibrator，不依赖通知渠道/通知权限。
 *
 * 修 1.2.7「只响铃不震动」的几个关键点：
 *  1. 不再用 createWaveform(pattern, 0) 让系统无限循环 —— 那种震动一旦被
 *     通知振动、状态同步、服务重建之类的外部调用 cancel 掉就再也不回来了。
 *     改成本地按“一拍”循环触发：每一拍都是新的一次 vibrate，被谁打断都无所谓，
 *     下一拍自动接上（自愈）。
 *  2. Android 33+ 用 VibrationAttributes.USAGE_ALARM，静音/勿扰下也按闹钟震动；
 *     Android 31+ 走 VibratorManager.getDefaultVibrator()，避免旧 API 拿到空壳。
 *  3. 只有用户明确“停止/消去”才 cancel；服务销毁、状态同步、App 切前后台都不掐。
 *  4. 兜底：最长 5 分钟自动停，避免无线震动把电耗光。
 */
final class AlarmVibrator {
    private static final long MAX_MS = 5 * 60 * 1000L;
    private static final long GAP_MS = 900L;

    private static final Handler handler = new Handler(Looper.getMainLooper());

    private static Context appContext;
    private static Vibrator active;
    private static long[] cycle = new long[] {0, 420, 200, 420, 200, 640};
    /** 闹钟震动会话是否还开着（给 JS 判断用）。 */
    private static volatile boolean alarming = false;
    /** 当前是否还在循环触发。 */
    private static boolean looping = false;
    private static long startedAt = 0L;
    private static int session = 0;

    private static final Runnable beat = new Runnable() {
        @Override
        public void run() {
            if (!looping) return;
            if (System.currentTimeMillis() - startedAt > MAX_MS) {
                looping = false;
                return;
            }
            fire();
            handler.postDelayed(this, cycleLength() + GAP_MS);
        }
    };

    private AlarmVibrator() {}

    static boolean isAlarming() {
        return alarming;
    }

    /** 震动会话是否还在（JS 用它做兜底重启判断）。 */
    static boolean isVibrating(Context context) {
        return alarming;
    }

    static void start(Context context, String patternName, String mode) {
        if (!"vibrate".equals(mode) && !"both".equals(mode)) {
            stop(context);
            return;
        }
        start(context, patternName);
    }

    static void start(Context context, String patternName) {
        if (context != null) appContext = context.getApplicationContext();
        Vibrator vibrator = vibrator(context != null ? context : appContext);
        if (vibrator == null || !vibrator.hasVibrator()) {
            alarming = false;
            return;
        }
        active = vibrator;
        cycle = pattern(patternName);
        alarming = true;
        looping = true;
        startedAt = System.currentTimeMillis();
        session++;
        handler.removeCallbacks(beat);
        // 立刻来第一拍，不用等
        fire();
        handler.postDelayed(beat, cycleLength() + GAP_MS);
    }

    /** 设置里的“试听震动”：和到点提醒走同一条路，只震两拍就停。 */
    static void preview(final Context context, String patternName) {
        start(context, patternName);
        final int token = session;
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (session == token) stop(context);
            }
        }, cycleLength() * 2 + GAP_MS * 2);
    }

    /** 服务每秒调用：循环被意外掐断（进程被冻结等）时重新续上。 */
    static void ensure(Context context, String patternName, String mode) {
        if (!alarming || looping) return;
        if (!"vibrate".equals(mode) && !"both".equals(mode)) return;
        if (System.currentTimeMillis() - startedAt > MAX_MS) return;
        start(context, patternName);
    }

    static void stop(Context context) {
        alarming = false;
        looping = false;
        handler.removeCallbacks(beat);
        Vibrator vibrator = active;
        active = null;
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (Exception e) {
                // ignore
            }
        }
        try {
            Vibrator system = vibrator(context != null ? context : appContext);
            if (system != null && system != vibrator) system.cancel();
        } catch (Exception e) {
            // ignore
        }
    }

    private static void fire() {
        Vibrator vibrator = active;
        if (vibrator == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VibrationEffect effect = VibrationEffect.createWaveform(cycle, -1);
                if (Build.VERSION.SDK_INT >= 33) {
                    VibrationAttributes attributes = new VibrationAttributes.Builder()
                            .setUsage(VibrationAttributes.USAGE_ALARM)
                            .build();
                    vibrator.vibrate(effect, attributes);
                } else {
                    vibrator.vibrate(effect);
                }
            } else {
                vibrator.vibrate(cycle, -1);
            }
        } catch (Exception e) {
            // 单拍失败不影响下一拍
        }
    }

    private static long cycleLength() {
        long total = 0L;
        for (long value : cycle) total += value;
        return total;
    }

    private static Vibrator vibrator(Context context) {
        if (context == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                VibratorManager manager =
                        (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (manager != null) {
                    Vibrator vibrator = manager.getDefaultVibrator();
                    if (vibrator != null) return vibrator;
                }
            } catch (Exception e) {
                // 落到旧 API
            }
        }
        try {
            return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        } catch (Exception e) {
            return null;
        }
    }

    private static long[] pattern(String name) {
        if ("light".equals(name)) return new long[] {0, 160, 120, 160};
        if ("strong".equals(name)) return new long[] {0, 700, 150, 700, 150, 700, 150, 900};
        return new long[] {0, 420, 200, 420, 200, 640};
    }
}
