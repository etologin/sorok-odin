package io.github.etologin.sorokodin;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.WindowInsets;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONException;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String GAME = "https://etologin.github.io/sorok-odin/";
    private static final String UPDATE = "https://github.com/etologin/sorok-odin/releases/latest/download/Sorok-odin.apk";
    private static final int FELT = Color.rgb(16, 44, 38);
    private static final int MICROPHONE_REQUEST = 1;
    private static final int AVATAR_REQUEST = 2;

    private FrameLayout root;
    private WebView gameView;
    private LinearLayout offline;
    private PermissionRequest pendingMicrophone;
    private ValueCallback<Uri[]> pendingAvatar;
    private ConnectivityManager connectivity;
    private Network currentNetwork;
    private boolean registered, resumed, loading, loadFailed;
    private int loadFailures;
    private String pageAddress = GAME;
    private String notificationRoom;
    private boolean openedPushSetup;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable retryPage = this::retryFailedPage;
    private final Runnable pageDeadline = () -> {
        if (loading && gameView != null) failPage(true);
    };

    private final ConnectivityManager.NetworkCallback connection = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
            if (!resumed || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return;
            boolean changed = !network.equals(currentNetwork);
            currentNetwork = network;
            if (loadFailed) scheduleRetry(350);
            else if (changed && gameView != null && gameView.getUrl() != null
                    && isGameAddress(Uri.parse(gameView.getUrl()))) {
                gameView.evaluateJavascript("window.dispatchEvent(new Event('online'))", null);
            }
        }

        @Override
        public void onLost(Network network) {
            if (network.equals(currentNetwork)) currentNetwork = null;
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        connectivity = getSystemService(ConnectivityManager.class);
        setOrientation(getPreferences(MODE_PRIVATE).getString("orientation", "auto"));
        root = new FrameLayout(this);
        root.setBackgroundColor(FELT);
        getWindow().setStatusBarColor(FELT);
        getWindow().setNavigationBarColor(FELT);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, Math.max(safe.bottom, keyboard.bottom));
                return insets;
            });
        }
        setContentView(root);
        acceptPushIntent(getIntent());
        attachGame(saved);
    }

    private void attachGame(Bundle saved) {
        gameView = new WebView(this);
        gameView.setBackgroundColor(FELT);
        WebSettings settings = gameView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " SorokOdinAndroid/1.4.0 SorokOdinUpdates/1 SorokOdinPush/1");
        gameView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                String currentUrl = view.getUrl();
                if (currentUrl == null || !isGameAddress(Uri.parse(currentUrl)) || pendingAvatar != null) {
                    callback.onReceiveValue(null);
                    return true;
                }

                pendingAvatar = callback;
                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                picker.addCategory(Intent.CATEGORY_OPENABLE);
                picker.setType("image/*");
                try {
                    startActivityForResult(picker, AVATAR_REQUEST);
                } catch (ActivityNotFoundException error) {
                    completeAvatar(null);
                }
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                String[] resources = request.getResources();
                if (!isGameOrigin(request.getOrigin()) || resources.length != 1
                        || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0]) || pendingMicrophone != null) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(resources);
                } else {
                    pendingMicrophone = request;
                    requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE_REQUEST);
                }
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingMicrophone == request) pendingMicrophone = null;
            }
        });
        gameView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                if ("sorok-push".equals(target.getScheme())) {
                    String current = view.getUrl();
                    if (request.isForMainFrame() && current != null && isGameAddress(Uri.parse(current))
                            && "subscribe".equals(target.getHost())) {
                        startPushSetup(target.getQueryParameter("state"), target.getQueryParameter("key"));
                    }
                    return true;
                }
                if (UPDATE.equals(target.toString())) {
                    String current = view.getUrl();
                    if (request.isForMainFrame() && request.hasGesture() && current != null && isGameAddress(Uri.parse(current))) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, target).addCategory(Intent.CATEGORY_BROWSABLE));
                        } catch (ActivityNotFoundException error) {
                            Toast.makeText(MainActivity.this, "Браузер для скачивания APK не найден.", Toast.LENGTH_LONG).show();
                        }
                    }
                    return true;
                }
                if ("sorok-orientation".equals(target.getScheme())) {
                    String current = view.getUrl();
                    if (request.isForMainFrame() && current != null && isGameAddress(Uri.parse(current))) {
                        String value = target.getHost();
                        if ("auto".equals(value) || "landscape".equals(value) || "portrait".equals(value)) {
                            getPreferences(MODE_PRIVATE).edit().putString("orientation", value).apply();
                            setOrientation(value);
                        }
                    }
                    return true;
                }
                return request.isForMainFrame() && !isGameAddress(request.getUrl());
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (view != gameView) return;
                if (isGameAddress(Uri.parse(url))) pageAddress = url;
                loading = true;
                loadFailed = false;
                main.removeCallbacks(retryPage);
                startDeadline();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (view != gameView || loadFailed || !isGameAddress(Uri.parse(url))) return;
                view.evaluateJavascript("Boolean(document.querySelector('#screen > :first-child:not(#bootStatus)'))", ready -> {
                    if (view != gameView || loadFailed || !url.equals(view.getUrl())) return;
                    if (!"true".equals(ready)) {
                        failPage(false);
                        return;
                    }
                    loading = false;
                    loadFailures = 0;
                    main.removeCallbacks(pageDeadline);
                    hideOffline();
                    deliverPushIntent();
                });
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (view == gameView && request.isForMainFrame()) failPage(false);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
                if (view == gameView && request.isForMainFrame()) failPage(false);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                pendingMicrophone = null;
                pendingAvatar = null;
                main.removeCallbacks(retryPage);
                main.removeCallbacks(pageDeadline);
                loading = loadFailed = false;
                hideOffline();
                root.removeView(view);
                view.destroy();
                attachGame(null);
                return true;
            }
        });
        root.addView(gameView, new FrameLayout.LayoutParams(-1, -1));
        if (saved == null || gameView.restoreState(saved) == null) gameView.loadUrl(GAME);
    }

    private static boolean isGameAddress(Uri address) {
        String path = address.getPath();
        return isGameOrigin(address) && path != null && (path.equals("/sorok-odin") || path.startsWith("/sorok-odin/"));
    }

    private void setOrientation(String value) {
        int orientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        if ("landscape".equals(value)) orientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
        else if ("portrait".equals(value)) orientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        setRequestedOrientation(orientation);
    }

    private static boolean isGameOrigin(Uri address) {
        return "https".equals(address.getScheme()) && "etologin.github.io".equals(address.getHost())
            && (address.getPort() == -1 || address.getPort() == 443);
    }

    private void startPushSetup(String state, String key) {
        if (state == null || !state.matches("[0-9a-f-]{36}") || key == null || !key.matches("[A-Za-z0-9_-]{87}")) return;
        getPreferences(MODE_PRIVATE).edit().putString("pushState", state)
            .putLong("pushTime", System.currentTimeMillis()).remove("pushResult").apply();
        Uri url = Uri.parse(GAME + "android-push/").buildUpon().encodedFragment("state=" + state + "&key=" + key).build();
        try {
            openedPushSetup = true;
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException error) {
            openedPushSetup = false;
            getPreferences(MODE_PRIVATE).edit().putString("pushResult", "{}").apply();
            deliverPushIntent();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        acceptPushIntent(intent);
        deliverPushIntent();
    }

    private void acceptPushIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() == null
                || !"sorok41".equals(intent.getData().getScheme())) return;
        String host = intent.getData().getHost();
        if ("table".equals(host)) {
            String room = intent.getStringExtra("room");
            if (room != null && room.matches("[0-9]{6}")) notificationRoom = room;
            return;
        }
        String state = intent.getStringExtra("state");
        if (!"push-return".equals(host) || state == null || !state.equals(getPreferences(MODE_PRIVATE).getString("pushState", ""))
                || getPreferences(MODE_PRIVATE).contains("pushResult")
                || System.currentTimeMillis() - getPreferences(MODE_PRIVATE).getLong("pushTime", 0) > 600000) return;
        openedPushSetup = false;
        JSONObject result = new JSONObject();
        String json = intent.getStringExtra("subscription");
        if (json != null && json.length() < 4096) {
            try {
                JSONObject subscription = new JSONObject(json);
                JSONObject keys = subscription.getJSONObject("keys");
                if (subscription.getString("endpoint").startsWith("https://") && keys.has("auth") && keys.has("p256dh")) {
                    result.put("subscription", subscription);
                }
            } catch (JSONException ignored) {}
        }
        getPreferences(MODE_PRIVATE).edit().putString("pushResult", result.toString()).apply();
        // A recreated activity reads the private pending result only.
        intent.removeExtra("subscription");
        intent.removeExtra("state");
    }

    private void deliverPushIntent() {
        if (gameView == null || loading || loadFailed || gameView.getUrl() == null || !isGameAddress(Uri.parse(gameView.getUrl()))) return;
        String state = getPreferences(MODE_PRIVATE).getString("pushState", null);
        String json = getPreferences(MODE_PRIVATE).getString("pushResult", null);
        if (state != null && json != null) {
            gameView.evaluateJavascript("window.AndroidTablePush && AndroidTablePush.complete(" + JSONObject.quote(state)
                + ",JSON.parse(" + JSONObject.quote(json) + "))", handled -> {
                    if ("true".equals(handled) && state.equals(getPreferences(MODE_PRIVATE).getString("pushState", null))) {
                        getPreferences(MODE_PRIVATE).edit().remove("pushState").remove("pushTime").remove("pushResult").apply();
                    }
                });
        }
        if (notificationRoom != null) {
            String code = notificationRoom;
            notificationRoom = null;
            gameView.evaluateJavascript("window.AndroidTablePush && AndroidTablePush.openRoom(" + JSONObject.quote(code) + ")", handled -> {
                if ("false".equals(handled)) Toast.makeText(this, "Уведомление со стола " + code + ". У тебя открыт другой стол.", Toast.LENGTH_LONG).show();
            });
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != AVATAR_REQUEST) return;
        Uri image = result == RESULT_OK && data != null ? data.getData() : null;
        completeAvatar(image != null && "content".equals(image.getScheme()) ? image : null);
    }

    private void completeAvatar(Uri image) {
        if (pendingAvatar == null) return;
        ValueCallback<Uri[]> callback = pendingAvatar;
        pendingAvatar = null;
        callback.onReceiveValue(image == null ? null : new Uri[] {image});
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != MICROPHONE_REQUEST || pendingMicrophone == null) return;
        PermissionRequest request = pendingMicrophone;
        pendingMicrophone = null;
        if (results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            request.deny();
        }
    }

    private void showOffline() {
        if (offline != null) return;
        offline = new LinearLayout(this);
        offline.setOrientation(LinearLayout.VERTICAL);
        offline.setGravity(Gravity.CENTER);
        offline.setBackgroundColor(FELT);
        TextView message = new TextView(this);
        message.setText("Не удалось открыть игру");
        message.setTextColor(Color.WHITE);
        message.setTextSize(20);
        Button retry = new Button(this);
        retry.setText("Попробовать снова");
        retry.setOnClickListener(view -> retryFailedPage());
        offline.addView(message);
        offline.addView(retry);
        root.addView(offline, new FrameLayout.LayoutParams(-1, -1));
    }

    private void hideOffline() {
        if (offline == null) return;
        root.removeView(offline);
        offline = null;
    }

    private void startDeadline() {
        main.removeCallbacks(pageDeadline);
        if (resumed && loading) main.postDelayed(pageDeadline, 20000);
    }

    private void failPage(boolean stopLoading) {
        if (loadFailed) return;
        loadFailed = true;
        loading = false;
        main.removeCallbacks(pageDeadline);
        if (stopLoading) gameView.stopLoading();
        showOffline();
        scheduleRetry(Math.min(30000, 2000L << Math.min(loadFailures++, 4)));
    }

    private void scheduleRetry(long delay) {
        main.removeCallbacks(retryPage);
        if (resumed && loadFailed && (connectivity == null || connectivity.getActiveNetwork() != null)) {
            main.postDelayed(retryPage, delay);
        }
    }

    private void retryFailedPage() {
        if (!resumed || !loadFailed || gameView == null) return;
        main.removeCallbacks(retryPage);
        loadFailed = false;
        loading = true;
        startDeadline();
        gameView.loadUrl(pageAddress);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        gameView.saveState(out);
        super.onSaveInstanceState(out);
    }

    @Override
    protected void onPause() {
        resumed = false;
        main.removeCallbacks(retryPage);
        main.removeCallbacks(pageDeadline);
        if (registered) {
            connectivity.unregisterNetworkCallback(connection);
            registered = false;
        }
        currentNetwork = null;
        gameView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        gameView.onResume();
        if (openedPushSetup) {
            openedPushSetup = false;
            getPreferences(MODE_PRIVATE).edit().putString("pushResult", "{}").apply();
        }
        deliverPushIntent();
        if (connectivity != null) {
            connectivity.registerDefaultNetworkCallback(connection, main);
            registered = true;
        }
        if (loadFailed) scheduleRetry(350);
        else startDeadline();
    }

    @Override
    public void onBackPressed() {
        if (gameView.canGoBack()) gameView.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        if (pendingMicrophone != null) pendingMicrophone.deny();
        completeAvatar(null);
        root.removeView(gameView);
        gameView.destroy();
        super.onDestroy();
    }
}
