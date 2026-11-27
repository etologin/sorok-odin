package io.github.etologin.sorokodin;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowInsets;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class MainActivity extends Activity {
    private static final String GAME = "https://etologin.github.io/sorok-odin/";
    private static final int FELT = Color.rgb(16, 44, 38);
    private static final int MICROPHONE_REQUEST = 1;

    private FrameLayout root;
    private WebView gameView;
    private LinearLayout offline;
    private PermissionRequest pendingMicrophone;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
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
        attachGame(saved);
    }

    private void attachGame(Bundle saved) {
        gameView = new WebView(this);
        gameView.setBackgroundColor(FELT);
        WebSettings settings = gameView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        gameView.setWebChromeClient(new WebChromeClient() {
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
                return request.isForMainFrame() && !isGameAddress(request.getUrl());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                pendingMicrophone = null;
                if (offline != null) {
                    root.removeView(offline);
                    offline = null;
                }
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

    private static boolean isGameOrigin(Uri address) {
        return "https".equals(address.getScheme()) && "etologin.github.io".equals(address.getHost())
            && (address.getPort() == -1 || address.getPort() == 443);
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
        retry.setOnClickListener(view -> {
            root.removeView(offline);
            offline = null;
            gameView.loadUrl(GAME);
        });
        offline.addView(message);
        offline.addView(retry);
        root.addView(offline, new FrameLayout.LayoutParams(-1, -1));
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        gameView.saveState(out);
        super.onSaveInstanceState(out);
    }

    @Override
    protected void onPause() {
        gameView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        gameView.onResume();
    }

    @Override
    public void onBackPressed() {
        if (gameView.canGoBack()) gameView.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        if (pendingMicrophone != null) pendingMicrophone.deny();
        root.removeView(gameView);
        gameView.destroy();
        super.onDestroy();
    }
}
