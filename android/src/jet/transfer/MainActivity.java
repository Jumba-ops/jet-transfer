package jet.transfer;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONException;

/** The window. It shows the same screens as the laptop app, from files inside the app. */
public class MainActivity extends Activity {
    private static final int PICK = 1, FOLDER = 3;
    private Core core;
    private WebView web;
    private ConnectivityManager net;
    private final Handler clock = new Handler(Looper.getMainLooper());

    /** The only door between the screens and the phone. */
    public final class Door {
        @JavascriptInterface public String call(String name, String args) {
            try { return core.call(name, args); } catch (JSONException e) { return "null"; }
        }
    }
    private final ConnectivityManager.NetworkCallback wifi = new ConnectivityManager.NetworkCallback() {
        // Stay on the Wi-Fi even if it has no internet, where Android would prefer mobile data
        @Override public void onAvailable(Network n) { net.bindProcessToNetwork(n); }
        @Override public void onLost(Network n) { net.bindProcessToNetwork(null); }
    };
    private final Runnable screenLight = new Runnable() {
        @Override public void run() {
            if (core.sendingNow()) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            clock.postDelayed(this, 1000);
        }
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        core = Core.get(this);
        core.screen = this;
        net = getSystemService(ConnectivityManager.class);
        net.registerNetworkCallback(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), wifi);

        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(22, 32, 43));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setTextZoom(Math.round(100 * Math.min(1.5f, getResources().getConfiguration().fontScale)));
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }      // never leaves the app's own page
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsConfirm(WebView v, String url, String text, JsResult r) {
                new AlertDialog.Builder(MainActivity.this).setMessage(text).setPositiveButton(android.R.string.ok, (d, w) -> r.confirm())
                    .setNegativeButton(android.R.string.cancel, (d, w) -> r.cancel()).setOnCancelListener(d -> r.cancel()).show();
                return true;
            }
        });
        web.addJavascriptInterface(new Door(), "Phone");
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(22, 32, 43));
        root.addView(web);
        root.setOnApplyWindowInsetsListener((v, i) -> {       // keep clear of the status bar, camera hole and keyboard
            if (Build.VERSION.SDK_INT >= 30) {
                Insets s = i.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(s.left, s.top, s.right, s.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(i.getSystemWindowInsetLeft(), i.getSystemWindowInsetTop(), i.getSystemWindowInsetRight(), i.getSystemWindowInsetBottom());
            return i.consumeSystemWindowInsets();
        });
        setContentView(root);
        web.loadUrl("file:///android_asset/index.html");
    }
    @Override protected void onStart() { super.onStart(); web.onResume(); clock.post(screenLight); }
    @Override protected void onStop() { super.onStop(); web.onPause(); clock.removeCallbacks(screenLight); }
    @Override protected void onDestroy() {
        if (core.screen == this) core.screen = null;
        net.unregisterNetworkCallback(wifi);
        web.destroy();
        super.onDestroy();
    }
    @Override public void onBackPressed() {
        web.evaluateJavascript("window.goBack ? goBack() : false", r -> { if (!"true".equals(r)) moveTaskToBack(true); });
    }

    void pickFiles() {
        runOnUiThread(() -> {
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK);
            } catch (ActivityNotFoundException ignored) { }
        });
    }
    void pickFolder(Uri now) {
        runOnUiThread(() -> {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).putExtra(Intent.EXTRA_LOCAL_ONLY, true);
            if (now != null) i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, now);
            try { startActivityForResult(i, FOLDER); } catch (ActivityNotFoundException ignored) { }
        });
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request == FOLDER && result == RESULT_OK && data != null && data.getData() != null) core.chose(data.getData());
        if (request != PICK || result != RESULT_OK || data == null) return;
        List<Uri> uris = new ArrayList<>();
        ClipData many = data.getClipData();
        if (many != null) for (int i = 0; i < many.getItemCount(); i++) uris.add(many.getItemAt(i).getUri());
        else if (data.getData() != null) uris.add(data.getData());
        core.add(uris);
    }
    void askForNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2));
    }
}
