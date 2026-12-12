package com.daocan.myclock;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/**
 * 原生倒计时状态（只跟踪顶部条当前显示的这一个倒计时）。
 * 存在 SharedPreferences 里，进程被杀后通知/闹钟仍能恢复。
 */
final class TimerStore {
    private static final String PREFS = "myclock_timer";
    private static final String KEY_ID = "id";
    private static final String KEY_NAME = "name";
    private static final String KEY_END = "end_at";
    private static final String KEY_REMAINING = "remaining_ms";
    private static final String KEY_RUNNING = "running";
    private static final String KEY_MODE = "alert_mode";
    private static final String KEY_VOLUME = "volume";
    private static final String KEY_VIBRATE = "vibrate_pattern";
    private static final String KEY_RING = "ring_duration";
    private static final String KEY_ROUND = "round_seconds";
    private static final String KEY_OVERLAY = "overlay_enabled";
    private static final String KEY_NAME_SIZE = "name_size";
    private static final String KEY_SHOW_NAME = "show_name";
    private static final String KEY_SHOW_DISMISS = "show_dismiss";
    private static final String KEY_TOP_OFFSET = "top_offset";
    private static final String KEY_DRAG_Y = "overlay_drag_y";
    private static final String KEY_TOUCH_THROUGH = "overlay_touch_through";
    private static final String KEY_OVERLAY_SCALE = "overlay_scale";
    private static final String KEY_PAD_TOP = "overlay_pad_top";
    private static final String KEY_PAD_BOTTOM = "overlay_pad_bottom";
    private static final String KEY_PAD_SIDE = "overlay_pad_side";
    private static final String KEY_ROW_GAP = "overlay_row_gap";
    private static final String KEY_OVERLAY_WIDTH = "overlay_width";
    private static final String KEY_OVERLAY_RADIUS = "overlay_radius";
    private static final String KEY_FONT = "overlay_font";
    private static final String KEY_TIME_FONT = "overlay_time_font";
    private static final String KEY_FONT_WEIGHT = "overlay_font_weight";
    private static final String KEY_ALIGN = "overlay_align";
    private static final String KEY_LINE_HEIGHT = "overlay_line_height";
    private static final String KEY_LETTER_SPACING = "overlay_letter_spacing";
    private static final String KEY_NAME_COLOR_ON = "overlay_name_color_on";
    private static final String KEY_NAME_COLOR = "overlay_name_color";
    private static final String KEY_TIME_COLOR_ON = "overlay_time_color_on";
    private static final String KEY_TIME_COLOR = "overlay_time_color";
    private static final String KEY_TIME_SIZE = "time_size";
    private static final String KEY_BTN_SIZE = "btn_size";
    private static final String KEY_SHOW_RESET = "show_reset";
    private static final String KEY_ACCENT = "accent_color";
    private static final String KEY_OVERLAY_BG = "overlay_bg";
    private static final String KEY_OVERLAY_OPACITY = "overlay_opacity";
    private static final String KEY_FINISHED = "finished";
    private static final String KEY_CANCELLED = "cancelled_id";
    private static final String KEY_PENDING_ID = "pending_id";
    private static final String KEY_PENDING_NAME = "pending_name";
    private static final String KEY_OVERLAY_DISMISSED = "overlay_dismissed";

    private TimerStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static JSONObject load(Context context) {
        SharedPreferences p = prefs(context);
        JSONObject state = new JSONObject();
        try {
            state.put("id", p.getString(KEY_ID, ""));
            state.put("name", p.getString(KEY_NAME, ""));
            state.put("endAt", p.getLong(KEY_END, 0L));
            state.put("remainingMs", p.getLong(KEY_REMAINING, 0L));
            state.put("running", p.getBoolean(KEY_RUNNING, false));
            state.put("alertMode", p.getString(KEY_MODE, "both"));
            state.put("volume", p.getInt(KEY_VOLUME, 70));
            state.put("vibratePattern", p.getString(KEY_VIBRATE, "normal"));
            state.put("ringDuration", p.getInt(KEY_RING, 0));
            state.put("roundSeconds", p.getLong(KEY_ROUND, 600L));
            state.put("overlayEnabled", p.getBoolean(KEY_OVERLAY, true));
            state.put("nameSize", p.getInt(KEY_NAME_SIZE, 14));
            state.put("showName", p.getBoolean(KEY_SHOW_NAME, true));
            state.put("showDismiss", p.getBoolean(KEY_SHOW_DISMISS, true));
            state.put("topOffset", p.getInt(KEY_TOP_OFFSET, 0));
            state.put("dragY", p.getInt(KEY_DRAG_Y, -1));
            state.put("touchThrough", p.getBoolean(KEY_TOUCH_THROUGH, false));
            state.put("scale", p.getFloat(KEY_OVERLAY_SCALE, 1f));
            state.put("padTop", p.getInt(KEY_PAD_TOP, 10));
            state.put("padBottom", p.getInt(KEY_PAD_BOTTOM, 10));
            state.put("padSide", p.getInt(KEY_PAD_SIDE, 14));
            state.put("rowGap", p.getInt(KEY_ROW_GAP, 6));
            state.put("overlayWidth", p.getString(KEY_OVERLAY_WIDTH, "full"));
            state.put("overlayRadius", p.getInt(KEY_OVERLAY_RADIUS, 14));
            state.put("font", p.getString(KEY_FONT, "system"));
            state.put("timeFont", p.getString(KEY_TIME_FONT, "mono"));
            state.put("weight", p.getString(KEY_FONT_WEIGHT, "bold"));
            state.put("align", p.getString(KEY_ALIGN, "left"));
            state.put("lineHeight", p.getFloat(KEY_LINE_HEIGHT, 1.3f));
            state.put("letterSpacing", p.getFloat(KEY_LETTER_SPACING, 0.01f));
            state.put("nameColorOn", p.getBoolean(KEY_NAME_COLOR_ON, false));
            state.put("nameColor", p.getString(KEY_NAME_COLOR, "#f2f6ff"));
            state.put("timeColorOn", p.getBoolean(KEY_TIME_COLOR_ON, false));
            state.put("timeColor", p.getString(KEY_TIME_COLOR, "#2f6bdf"));
            state.put("timeSize", p.getInt(KEY_TIME_SIZE, 24));
            state.put("buttonSize", p.getInt(KEY_BTN_SIZE, 34));
            state.put("showReset", p.getBoolean(KEY_SHOW_RESET, true));
            state.put("accentColor", p.getString(KEY_ACCENT, "#2f6bdf"));
            state.put("overlayBgColor", p.getString(KEY_OVERLAY_BG, "#1b2430"));
            state.put("overlayOpacity", p.getInt(KEY_OVERLAY_OPACITY, 82));
            state.put("finished", p.getBoolean(KEY_FINISHED, false));
            state.put("cancelledId", p.getString(KEY_CANCELLED, ""));
        } catch (Exception e) {
            // JSONObject.put 不会失败，这里只是兜底
        }
        return state;
    }

    static void save(Context context, JSONObject state) {
        prefs(context)
                .edit()
                .putString(KEY_ID, state.optString("id", ""))
                .putString(KEY_NAME, state.optString("name", ""))
                .putLong(KEY_END, state.optLong("endAt", 0L))
                .putLong(KEY_REMAINING, state.optLong("remainingMs", 0L))
                .putBoolean(KEY_RUNNING, state.optBoolean("running", false))
                .putString(KEY_MODE, state.optString("alertMode", "both"))
                .putInt(KEY_VOLUME, state.optInt("volume", 70))
                .putString(KEY_VIBRATE, state.optString("vibratePattern", "normal"))
                .putInt(KEY_RING, state.optInt("ringDuration", 0))
                .putLong(KEY_ROUND, state.optLong("roundSeconds", 600L))
                .putBoolean(KEY_OVERLAY, state.optBoolean("overlayEnabled", true))
                .putInt(KEY_NAME_SIZE, state.optInt("nameSize", 14))
                .putBoolean(KEY_SHOW_NAME, state.optBoolean("showName", true))
                .putBoolean(KEY_SHOW_DISMISS, state.optBoolean("showDismiss", true))
                .putInt(KEY_TOP_OFFSET, state.optInt("topOffset", 0))
                .putBoolean(KEY_TOUCH_THROUGH, state.optBoolean("touchThrough", false))
                .putInt(KEY_PAD_TOP, state.optInt("padTop", 10))
                .putInt(KEY_PAD_BOTTOM, state.optInt("padBottom", 10))
                .putInt(KEY_PAD_SIDE, state.optInt("padSide", 14))
                .putInt(KEY_ROW_GAP, state.optInt("rowGap", 6))
                .putString(KEY_OVERLAY_WIDTH, state.optString("overlayWidth", "full"))
                .putInt(KEY_OVERLAY_RADIUS, state.optInt("overlayRadius", 14))
                .putString(KEY_FONT, state.optString("font", "system"))
                .putString(KEY_TIME_FONT, state.optString("timeFont", "mono"))
                .putString(KEY_FONT_WEIGHT, state.optString("weight", "bold"))
                .putString(KEY_ALIGN, state.optString("align", "left"))
                .putFloat(KEY_LINE_HEIGHT, (float) state.optDouble("lineHeight", 1.3))
                .putFloat(KEY_LETTER_SPACING, (float) state.optDouble("letterSpacing", 0.01))
                .putBoolean(KEY_NAME_COLOR_ON, state.optBoolean("nameColorOn", false))
                .putString(KEY_NAME_COLOR, state.optString("nameColor", "#f2f6ff"))
                .putBoolean(KEY_TIME_COLOR_ON, state.optBoolean("timeColorOn", false))
                .putString(KEY_TIME_COLOR, state.optString("timeColor", "#2f6bdf"))
                .putInt(KEY_TIME_SIZE, state.optInt("timeSize", 24))
                .putInt(KEY_BTN_SIZE, state.optInt("buttonSize", 34))
                .putBoolean(KEY_SHOW_RESET, state.optBoolean("showReset", true))
                .putString(KEY_ACCENT, state.optString("accentColor", "#2f6bdf"))
                .putString(KEY_OVERLAY_BG, state.optString("overlayBgColor", "#1b2430"))
                .putInt(KEY_OVERLAY_OPACITY, state.optInt("overlayOpacity", 82))
                .putBoolean(KEY_FINISHED, state.optBoolean("finished", false))
                .putBoolean(KEY_RUNNING, state.optBoolean("running", false))
                .apply();
    }

    static void updateFromService(Context context, String name, long endAt, long remainingMs, boolean running) {
        JSONObject state = load(context);
        try {
            state.put("name", name);
            state.put("endAt", endAt);
            state.put("remainingMs", remainingMs);
            state.put("running", running);
        } catch (Exception e) {
            // ignore
        }
        save(context, state);
    }

    static void markFinished(Context context) {
        JSONObject state = load(context);
        try {
            state.put("running", false);
            state.put("endAt", 0L);
            state.put("remainingMs", 0L);
            state.put("finished", true);
        } catch (Exception e) {
            // ignore
        }
        save(context, state);
    }

    static void clearTimer(Context context) {
        prefs(context)
                .edit()
                .remove(KEY_ID)
                .remove(KEY_NAME)
                .remove(KEY_END)
                .remove(KEY_REMAINING)
                .remove(KEY_RUNNING)
                .remove(KEY_MODE)
                .remove(KEY_VOLUME)
                .remove(KEY_VIBRATE)
                .remove(KEY_RING)
                .remove(KEY_ROUND)
                .remove(KEY_OVERLAY)
                .remove(KEY_NAME_SIZE)
                .remove(KEY_SHOW_NAME)
                .remove(KEY_SHOW_DISMISS)
                .remove(KEY_TOP_OFFSET)
                .remove(KEY_DRAG_Y)
                .remove(KEY_TOUCH_THROUGH)
                .remove(KEY_OVERLAY_SCALE)
                .remove(KEY_PAD_TOP)
                .remove(KEY_PAD_BOTTOM)
                .remove(KEY_PAD_SIDE)
                .remove(KEY_ROW_GAP)
                .remove(KEY_OVERLAY_WIDTH)
                .remove(KEY_OVERLAY_RADIUS)
                .remove(KEY_FONT)
                .remove(KEY_TIME_FONT)
                .remove(KEY_FONT_WEIGHT)
                .remove(KEY_ALIGN)
                .remove(KEY_LINE_HEIGHT)
                .remove(KEY_LETTER_SPACING)
                .remove(KEY_NAME_COLOR_ON)
                .remove(KEY_NAME_COLOR)
                .remove(KEY_TIME_COLOR_ON)
                .remove(KEY_TIME_COLOR)
                .remove(KEY_TIME_SIZE)
                .remove(KEY_BTN_SIZE)
                .remove(KEY_SHOW_RESET)
                .remove(KEY_ACCENT)
                .remove(KEY_OVERLAY_BG)
                .remove(KEY_OVERLAY_OPACITY)
                .remove(KEY_FINISHED)
                .remove(KEY_OVERLAY_DISMISSED)
                .apply();
    }

    static void clearAll(Context context) {
        prefs(context).edit().clear().apply();
    }

    static void setCancelled(Context context, String id) {
        prefs(context).edit().putString(KEY_CANCELLED, id == null ? "" : id).apply();
    }

    static void setPendingAlarm(Context context, String id, String name) {
        prefs(context)
                .edit()
                .putString(KEY_PENDING_ID, id == null ? "" : id)
                .putString(KEY_PENDING_NAME, name == null ? "" : name)
                .apply();
    }

    static void clearPendingAlarm(Context context) {
        prefs(context)
                .edit()
                .remove(KEY_PENDING_ID)
                .remove(KEY_PENDING_NAME)
                .apply();
    }

    /** 用户点了悬浮条上的“消去”：在 App 里重新暂停/继续之前不再自动弹出。 */
    static boolean isOverlayDismissed(Context context) {
        return prefs(context).getBoolean(KEY_OVERLAY_DISMISSED, false);
    }

    /** 用户拖动悬浮条后的位置；-1 表示没拖过，按设置里的“距屏幕顶端”来。 */
    static int getOverlayDragY(Context context) {
        return prefs(context).getInt(KEY_DRAG_Y, -1);
    }

    static void setOverlayDragY(Context context, int y) {
        prefs(context).edit().putInt(KEY_DRAG_Y, Math.max(0, y)).apply();
    }

    /** 悬浮条整体缩放倍数（右下角手柄拖出来的）。 */
    static float getOverlayScale(Context context) {
        return prefs(context).getFloat(KEY_OVERLAY_SCALE, 1f);
    }

    static void setOverlayScale(Context context, float scale) {
        prefs(context).edit().putFloat(KEY_OVERLAY_SCALE, scale).apply();
    }

    static void clearOverlayDragY(Context context) {
        prefs(context).edit().remove(KEY_DRAG_Y).apply();
    }

    static void setOverlayDismissed(Context context, boolean dismissed) {
        prefs(context).edit().putBoolean(KEY_OVERLAY_DISMISSED, dismissed).apply();
    }

    /** 给 JS 的当前状态；顺带清掉一次性的 cancelled 标记。 */
    static String stateJson(Context context) {
        JSONObject state = load(context);
        SharedPreferences p = prefs(context);
        String cancelled = p.getString(KEY_CANCELLED, "");
        if (!cancelled.isEmpty()) {
            p.edit().putString(KEY_CANCELLED, "").apply();
        }
        return state.toString();
    }

    static String consumePendingAlarm(Context context) {
        SharedPreferences p = prefs(context);
        String id = p.getString(KEY_PENDING_ID, "");
        String name = p.getString(KEY_PENDING_NAME, "");
        if (id.isEmpty() && name.isEmpty()) return "";
        p.edit().remove(KEY_PENDING_ID).remove(KEY_PENDING_NAME).apply();
        JSONObject out = new JSONObject();
        try {
            out.put("id", id);
            out.put("name", name);
        } catch (Exception e) {
            // ignore
        }
        return out.toString();
    }
}
