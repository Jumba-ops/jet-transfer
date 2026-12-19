package jet.transfer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/** Keeps a transfer going while the screen is off or another app is open. Stops by itself when nothing is connected. */
public class StayAwake extends Service {
    private PowerManager.WakeLock power;
    private WifiManager.WifiLock wifi;
    private WifiManager.MulticastLock finding;
    private final Handler clock = new Handler(Looper.getMainLooper());
    private final Runnable check = new Runnable() {
        @Override public void run() { if (Core.get(StayAwake.this).inUse()) clock.postDelayed(this, 3000); else stopSelf(); }
    };

    @Override public void onCreate() {
        super.onCreate();
        power = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jet:transfer");
        WifiManager w = getSystemService(WifiManager.class);
        wifi = w.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "jet:transfer");
        finding = w.createMulticastLock("jet:find");       // without it many phones ignore "is there a sender here?"
        power.acquire();
        wifi.acquire();
        finding.acquire();
    }
    @Override public int onStartCommand(Intent i, int flags, int id) {
        NotificationManager m = getSystemService(NotificationManager.class);
        m.createNotificationChannel(new NotificationChannel("on", "Connected", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        startForeground(1, new Notification.Builder(this, "on").setSmallIcon(R.drawable.jet).setContentTitle("Jet Transfer is connected")
            .setContentText("Tap to open").setContentIntent(open).setOngoing(true).build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        clock.removeCallbacks(check);
        clock.postDelayed(check, 3000);
        return START_NOT_STICKY;
    }
    @Override public void onTaskRemoved(Intent i) { Core.get(this).home(); stopSelf(); }       // app swiped away: stop sharing
    @Override public void onDestroy() {
        clock.removeCallbacks(check);
        finding.release();
        wifi.release();
        power.release();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent i) { return null; }
}
