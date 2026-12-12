package com.daocan.myclock;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Vibrator;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * 我的时钟 · Android 壳。
 *
 * 页面本体是一套离线 Web App（android/web），这里用系统 WebView 承载：
 *  - 资源全部打包在 APK 内，断网可用；
 *  - 保持竖屏，状态栏与页面同色；
 *  - 返回键优先交给页面（关闭弹层/回到清单），否则退到后台继续计时。
 */
public class MainActivity extends Activity {
    private static final String START_URL = "file:///android_asset/index.html";
    private static final int BG_COLOR = 0xFFF5F7FB;
    private static final int REQUEST_FILE_CHOOSER = 1001;
    private static final int REQUEST_NOTIFICATIONS = 1002;

    /** 供后台服务/闹钟判断：应用是否在前台（前台时由网页自己响铃）。 */
    static volatile boolean isForeground = false;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (getIntent() != null && getIntent().getBooleanExtra("alarm", false)) {
            showOverLockScreen();
        }

        Window window = getWindow();
        window.setStatusBarColor(BG_COLOR);
        window.setNavigationBarColor(0xFFF7F9FC);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(BG_COLOR);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    startActivityForResult(intent, REQUEST_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });
        webView.addJavascriptInterface(new NativeBridge(), "AndroidBridge");
        setContentView(webView);
        webView.loadUrl(START_URL);
    }

    /** WebView 与原生倒计时/震动之间的桥。 */
    private class NativeBridge {
        @JavascriptInterface
        public void vibrate(String csv) {
            try {
                Vibrator vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (vibrator == null) {
                    return;
                }
                if (csv == null || csv.length() == 0 || "0".equals(csv)) {
                    vibrator.cancel();
                    return;
                }
                String[] parts = csv.split(",");
                long[] pattern = new long[parts.length];
                for (int i = 0; i < parts.length; i++) {
                    pattern[i] = Math.max(0, Long.parseLong(parts[i].trim()));
                }
                vibrator.vibrate(pattern, -1);
            } catch (Exception e) {
                // 忽略震动失败
            }
        }

        @JavascriptInterface
        public void startAlarmVibration(String pattern) {
            AlarmVibrator.start(MainActivity.this, pattern);
        }

        @JavascriptInterface
        public boolean isAlarmVibrating() {
            return AlarmVibrator.isVibrating(MainActivity.this);
        }

        /** 试听：走和到点提醒相同的震动路径，方便确认手机到底震不震。 */
        @JavascriptInterface
        public void previewAlarmVibration(String pattern) {
            AlarmVibrator.preview(MainActivity.this, pattern);
        }

        /** 恢复默认时把悬浮条的拖动位置和缩放一起还原。 */
        @JavascriptInterface
        public void resetOverlayExtras() {
            TimerStore.clearOverlayDragY(MainActivity.this);
            TimerStore.setOverlayScale(MainActivity.this, 1f);
        }

        @JavascriptInterface
        public boolean canVibrate() {
            try {
                Vibrator vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                return vibrator != null && vibrator.hasVibrator();
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void stopAlarmVibration() {
            AlarmVibrator.stop(MainActivity.this);
        }

        @JavascriptInterface
        public void syncTimer(String json) {
            if (json == null || json.isEmpty()) {
                TimerRuntime.clearState(MainActivity.this);
                return;
            }
            // 换了新倒计时 / 从暂停变成开始：之前“消去”过的悬浮条该重新出现
            try {
                org.json.JSONObject prev = TimerStore.load(MainActivity.this);
                org.json.JSONObject next = new org.json.JSONObject(json);
                String prevId = prev.optString("id", "");
                String nextId = next.optString("id", "");
                boolean started = next.optBoolean("running", false)
                        && !prev.optBoolean("running", false);
                if ((!prevId.isEmpty() && !prevId.equals(nextId)) || started) {
                    TimerStore.setOverlayDismissed(MainActivity.this, false);
                }
            } catch (Exception e) {
                // ignore
            }
            Intent intent = new Intent(MainActivity.this, CountdownService.class)
                    .setAction(CountdownService.ACTION_SYNC)
                    .putExtra("json", json);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isForeground) {
                    startForegroundService(intent);
                } else {
                    startService(intent);
                }
            } catch (Exception e) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startForegroundService(intent);
                    } else {
                        startService(intent);
                    }
                } catch (Exception ignored) {
                    // 后台限制时，之前已经启动的前台服务仍会继续
                }
            }
        }

        @JavascriptInterface
        public String getTimerState() {
            return TimerStore.stateJson(MainActivity.this);
        }

        @JavascriptInterface
        public String consumePendingAlarm() {
            return TimerStore.consumePendingAlarm(MainActivity.this);
        }

        @JavascriptInterface
        public void clearAlarmNotification() {
            Notifier.cancelAlarmNotification(MainActivity.this);
            TimerStore.clearPendingAlarm(MainActivity.this);
        }

        @JavascriptInterface
        public void stopAlarm() {
            clearAlarmNotification();
            AlarmVibrator.stop(MainActivity.this);
            TimerStore.setOverlayDismissed(MainActivity.this, false);
            stopService(new Intent(MainActivity.this, CountdownService.class));
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            if (Build.VERSION.SDK_INT < 33
                    || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                            == PackageManager.PERMISSION_GRANTED) {
                return;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestPermissions(
                            new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQUEST_NOTIFICATIONS);
                }
            });
        }

        @JavascriptInterface
        public boolean hasOverlayPermission() {
            return Settings.canDrawOverlays(MainActivity.this);
        }

        @JavascriptInterface
        public void requestOverlayPermission() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(
                                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                Uri.parse("package:" + getPackageName()));
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Exception e) {
                        // 部分 ROM 没有这个设置页
                    }
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQUEST_FILE_CHOOSER) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        if (filePathCallback == null) {
            return;
        }
        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                results = new Uri[count];
                for (int i = 0; i < count; i++) {
                    results[i] = data.getClipData().getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                results = new Uri[] { data.getData() };
            }
        }
        filePathCallback.onReceiveValue(results);
        filePathCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "window.__androidBack ? window.__androidBack() : false",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (!"true".equals(value)) {
                            // 退到后台而不是退出：倒计时会按真实时间继续
                            moveTaskToBack(true);
                        }
                    }
                });
    }

    @Override
    protected void onResume() {
        super.onResume();
        isForeground = true;
        if (webView != null) {
            webView.onResume();
            webView.evaluateJavascript("window.__onAndroidResume && window.__onAndroidResume()", null);
        }
    }

    @Override
    protected void onPause() {
        isForeground = false;
        super.onPause();
        if (webView != null) {
            webView.onPause();
            webView.evaluateJavascript("window.__onAndroidPause && window.__onAndroidPause()", null);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra("alarm", false)) {
            showOverLockScreen();
        }
        if (webView != null) {
            webView.evaluateJavascript("window.__onAndroidResume && window.__onAndroidResume()", null);
        }
    }

    private void showOverLockScreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
    }

    @Override
    protected void onDestroy() {
        isForeground = false;
        if (webView != null) {
            webView.loadUrl("about:blank");
            webView.removeAllViews();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
