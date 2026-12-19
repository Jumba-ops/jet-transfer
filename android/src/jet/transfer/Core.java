package jet.transfer;

import android.app.DownloadManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.system.ErrnoException;
import android.system.Os;
import android.system.StructStatVfs;
import android.webkit.MimeTypeMap;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What the screens may ask for: the same list as in main.py on the laptop. Lives as long as the app, not the window. */
final class Core {
    static final String FOLDER = "Jet Transfer";
    private static Core one;
    static synchronized Core get(Context c) { if (one == null) one = new Core(c.getApplicationContext()); return one; }

    private final Context app;
    private final SharedPreferences saved;
    private final List<Net.Source> chosen = new ArrayList<>();
    private Net.Sender sender;
    private Net.Finder finder;
    private Net.Receiver receiver;
    private boolean gone;             // the chosen folder isn't there any more
    private String problem = "";      // something else about the folder
    private Uri newest;               // chosen folder of the newest file, or null for Downloads
    private static final int RIGHTS = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    MainActivity screen;      // only for things that need a window, such as choosing files

    private Core(Context app) {
        this.app = app;
        saved = app.getSharedPreferences("settings", Context.MODE_PRIVATE);
    }

    /** One call from the screens. The answer is JSON text. */
    synchronized String call(String name, String args) throws JSONException {
        JSONArray a = new JSONArray(args);
        switch (name) {
            case "settings": return settings().toString();
            case "save": save(a.getString(0), a.getBoolean(1)); break;
            case "pick_files": if (screen != null) screen.pickFiles(); break;
            case "remove_file": if (a.getInt(0) >= 0 && a.getInt(0) < chosen.size()) chosen.remove(a.getInt(0)); break;
            case "go_live": return JSONObject.quote(goLive(a.isNull(0) ? null : a.getString(0)));
            case "allow": if (sender != null) sender.allow(a.getString(0)); break;
            case "block": if (sender != null) sender.block(a.getString(0)); break;
            case "pick_folder": if (screen != null) screen.pickFolder(tree() == null ? null : top(tree())); break;
            case "default_folder": useDownloads(); break;
            case "look": checkFolder(); if (finder == null) finder = new Net.Finder(); break;
            case "join": if (finder != null) for (Net.Finder.Card c : finder.cards()) if (c.id.equals(a.getString(0))) join(c.ip, c.port); break;
            case "join_address": return JSONObject.quote(joinAddress(a.getString(0).trim()));
            case "password": if (receiver != null) receiver.givePassword(a.getString(0)); break;
            case "answer":
                if (a.getBoolean(1) && !checkFolder()) break;
                if (receiver != null) for (int i = 0; i < a.getJSONArray(0).length(); i++) receiver.answer(a.getJSONArray(0).getString(i), a.getBoolean(1));
                break;
            case "cancel": if (receiver != null) receiver.cancel(a.getString(0)); break;
            case "leave": leave(); break;
            case "open_folder": openFolder(); break;
            case "home": home(); break;
            case "state": return state().toString();
            default: throw new JSONException("unknown call");
        }
        return "null";
    }

    private String defaultName() {
        String n = Settings.Global.getString(app.getContentResolver(), Settings.Global.DEVICE_NAME);
        n = Net.cleanText(n == null ? Build.MODEL : n, 40);
        return n.isEmpty() ? "Phone" : n;
    }
    private String myName() { return saved.getString("name", defaultName()); }
    private JSONObject settings() {
        return Net.json("name", myName(), "password_on", saved.getBoolean("password_on", true), "min_password", Net.MIN_PASSWORD);
    }
    /** The password itself is never saved. */
    private void save(String name, boolean passwordOn) {
        name = Net.cleanText(name, 40);
        saved.edit().putString("name", name.isEmpty() ? myName() : name).putBoolean("password_on", passwordOn).apply();
    }
    private String goLive(String password) {
        if (sender != null) return "";
        if (password != null && password.codePointCount(0, password.length()) < Net.MIN_PASSWORD) return "The password needs at least " + Net.MIN_PASSWORD + " characters.";
        if (chosen.isEmpty()) return "Add at least one file first.";
        try { sender = new Net.Sender(myName(), password, chosen, Net.FILE_PORT, true); }
        catch (IOException e) { return "The phone couldn't use the network. Check the Wi-Fi and try again."; }
        connected();
        return "";
    }
    private String joinAddress(String text) {
        String[] p = text.split(":", 2);
        int port = Net.FILE_PORT;
        try { if (p.length == 2) port = Integer.parseInt(p[1]); } catch (NumberFormatException e) { port = 0; }
        if (!Net.isLocal(p[0]) || port < 1 || port > 65535) return "Type the address exactly as the sender's screen shows it, for example 192.168.1.20";
        join(p[0], port);
        return "";
    }
    private void join(String ip, int port) {
        if (receiver != null) receiver.leave();
        receiver = new Net.Receiver(myName(), ip, port, store);
        connected();
    }
    private void leave() { if (receiver != null) receiver.leave(); receiver = null; }
    synchronized void home() {
        if (sender != null) sender.stop();
        if (finder != null) finder.stop();
        leave();
        sender = null;
        finder = null;
        chosen.clear();
    }
    private JSONObject state() {
        JSONArray f = new JSONArray();
        for (Net.Source s : chosen) f.put(Net.json("name", s.name(), "size", s.size()));
        return Net.json("files", f, "live", sender == null ? null : sender.snapshot(), "found", finder == null ? new JSONArray() : finder.snapshot(), "joined", receiver == null ? null : receiver.snapshot(), "folder", folder());
    }
    private void connected() {
        if (screen != null) screen.askForNotifications();
        app.startForegroundService(new Intent(app, StayAwake.class));
    }
    synchronized boolean inUse() { return sender != null || (receiver != null && !receiver.snapshot().optString("state").equals("ended")); }
    synchronized boolean sendingNow() {
        return (sender != null && sender.snapshot().toString().contains("\"state\":\"sending\"")) || (receiver != null && receiver.snapshot().toString().contains("\"state\":\"sending\""));
    }

    // ---------- Files to send ----------
    void add(List<Uri> uris) {
        Net.go(() -> {
            List<Net.Source> ready = new ArrayList<>();
            for (Uri u : uris) { Net.Source s = source(u); if (s != null) ready.add(s); }
            synchronized (this) {
                if (sender != null) { sender.add(ready); return; }
                for (Net.Source s : ready) {
                    boolean known = false;
                    for (Net.Source c : chosen) known |= c.key().equals(s.key());
                    if (!known && chosen.size() < Net.MAX_FILES) chosen.add(s);
                }
            }
        });
    }
    private Net.Source source(Uri uri) {
        ContentResolver r = app.getContentResolver();
        String name = null;
        long size = -1;
        try (Cursor c = r.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) { name = c.getString(0); if (!c.isNull(1)) size = c.getLong(1); }
        } catch (RuntimeException ignored) { }
        try {
            if (size < 0) try (AssetFileDescriptor d = r.openAssetFileDescriptor(uri, "r")) { if (d != null) size = d.getLength(); }
            if (size < 0) try (InputStream in = r.openInputStream(uri)) {       // some apps don't tell the size: count it
                byte[] b = new byte[1 << 16];
                size = 0;
                for (int n; (n = in.read(b)) > 0; ) size += n;
            }
        } catch (IOException | RuntimeException e) { return null; }
        String shown = name == null || name.isEmpty() ? "file" : name;
        long full = size;
        return new Net.Source() {
            public String key() { return uri.toString(); }
            public String name() { return shown; }
            public long size() { return full; }
            public InputStream open() throws IOException { return r.openInputStream(uri); }
        };
    }

    // ---------- Where received files go: Downloads/Jet Transfer, or a folder you chose ----------
    private static final String DEFAULT = "Downloads/" + FOLDER;
    private String folderName() { return tree() == null ? DEFAULT : saved.getString("folder_name", "Your folder"); }
    private Uri tree() { String t = saved.getString("folder", ""); return t.isEmpty() ? null : Uri.parse(t); }
    private static Uri top(Uri tree) { return DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)); }
    private JSONObject folder() { return Net.json("name", folderName(), "chosen", tree() != null, "gone", gone, "problem", problem); }

    /** A folder you chose is never replaced by another one: you are told instead. */
    private boolean checkFolder() {
        Uri t = tree();
        gone = t != null && !exists(top(t));
        return !gone;
    }
    private boolean exists(Uri document) {
        try (Cursor c = app.getContentResolver().query(document, new String[]{Document.COLUMN_DOCUMENT_ID}, null, null, null)) { return c != null && c.moveToFirst(); }
        catch (RuntimeException e) { return false; }
    }
    private String nameOf(Uri document) {
        try (Cursor c = app.getContentResolver().query(document, new String[]{Document.COLUMN_DISPLAY_NAME}, null, null, null)) { return c != null && c.moveToFirst() ? c.getString(0) : null; }
        catch (RuntimeException e) { return null; }
    }
    /** "primary:Music/Jets" becomes "Music/Jets" and "12AB-34CD:Jets" becomes "SD card/Jets". */
    private String readable(Uri tree) {
        String id = DocumentsContract.getTreeDocumentId(tree);
        int dot = id.indexOf(':');
        if ("com.android.externalstorage.documents".equals(tree.getAuthority()) && dot > 0) {
            String path = id.substring(dot + 1), disk = id.substring(0, dot);
            if (disk.equals("primary")) return path;
            return (disk.equals("home") ? "Documents" : "SD card") + (path.isEmpty() ? "" : "/" + path);
        }
        String n = nameOf(top(tree));
        return n == null ? "Your folder" : n;
    }
    /** The folder chooser answered. Tries the folder out before using it. */
    void chose(Uri tree) {
        Net.go(() -> {
            ContentResolver r = app.getContentResolver();
            String name = readable(tree);
            try {
                r.takePersistableUriPermission(tree, RIGHTS);
                Net.Target test = inTree(tree, name, "jet-transfer-test.txt", 0);
                test.out().close();
                test.discard();
            } catch (IOException | RuntimeException e) {
                synchronized (this) {
                    problem = "The app can't save in " + name + ". Choose another folder.";
                    if (!tree.equals(tree())) release(tree);
                }
                return;
            }
            synchronized (this) {
                Uri old = tree();
                saved.edit().putString("folder", tree.toString()).putString("folder_name", name).apply();
                if (old != null && !old.equals(tree)) release(old);
                problem = "";
                gone = false;
            }
        });
    }
    private void release(Uri tree) { try { app.getContentResolver().releasePersistableUriPermission(tree, RIGHTS); } catch (RuntimeException ignored) { } }
    private void useDownloads() {
        Uri old = tree();
        saved.edit().remove("folder").remove("folder_name").apply();
        if (old != null) release(old);
        problem = "";
        gone = false;
    }
    private void openFolder() {
        Intent open = newest == null ? new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)
            : new Intent(Intent.ACTION_VIEW).setDataAndType(top(newest), Document.MIME_TYPE_DIR).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try { app.startActivity(open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); problem = ""; }
        catch (RuntimeException e) { problem = "This phone can't open the folder from here. Open it in your file manager."; }
    }

    private final Net.Store store = (name, size) -> {
        Uri tree;
        String place;
        synchronized (this) { tree = tree(); place = folderName(); }
        return tree == null ? inDownloads(name, size) : inTree(tree, place, name, size);
    };
    private static final long SPARE = 50L * 1024 * 1024;

    /** A folder you chose. The file gets its real name only when it is complete; Android then picks a free name. */
    private Net.Target inTree(Uri tree, String place, String name, long size) throws IOException {
        ContentResolver r = app.getContentResolver();
        Uri part;
        OutputStream out;
        try {
            part = DocumentsContract.createDocument(r, top(tree), "application/octet-stream", Net.hex(Net.random(6)) + ".part");
            if (part == null) throw new IOException("no place");
        } catch (RuntimeException e) { throw new IOException(e); }
        try {
            ParcelFileDescriptor d = r.openFileDescriptor(part, "w");
            if (d == null) throw new IOException("no place");
            out = new ParcelFileDescriptor.AutoCloseOutputStream(d);
            StructStatVfs disk = Os.fstatvfs(d.getFileDescriptor());
            if (size > 0 && disk.f_bavail * disk.f_frsize < size + SPARE) { out.close(); throw new IOException("storage full"); }
        } catch (IOException | RuntimeException | ErrnoException e) { delete(part); throw new IOException(e); }
        return new Net.Target() {
            public OutputStream out() { return out; }
            public String place() { return place; }
            public String finish() throws IOException {
                try {
                    Uri done = DocumentsContract.renameDocument(r, part, name);
                    String as = done == null ? null : nameOf(done);
                    synchronized (Core.this) { newest = tree; }
                    return as == null ? name : as;
                } catch (RuntimeException e) { throw new IOException(e); }
            }
            public void discard() { delete(part); }
        };
    }
    private void delete(Uri document) { try { DocumentsContract.deleteDocument(app.getContentResolver(), document); } catch (IOException | RuntimeException ignored) { } }

    private Net.Target inDownloads(String name, long size) throws IOException {
        if (new StatFs(Environment.getExternalStorageDirectory().getPath()).getAvailableBytes() < size + SPARE) throw new IOException("storage full");
        ContentResolver r = app.getContentResolver();
        int dot = name.lastIndexOf('.');
        String type = dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, type == null ? "application/octet-stream" : type);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);        // invisible to other apps until it is complete
        Uri uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);     // Android picks a free name, nothing is replaced
        if (uri == null) throw new IOException("no place");
        OutputStream out;
        try { out = r.openOutputStream(uri); if (out == null) throw new IOException("no place"); }
        catch (IOException e) { r.delete(uri, null, null); throw e; }
        return new Net.Target() {
            public OutputStream out() { return out; }
            public String place() { return DEFAULT; }
            public String finish() throws IOException {
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                if (r.update(uri, done, null, null) != 1) throw new IOException("not saved");
                synchronized (Core.this) { newest = null; }
                try (Cursor c = r.query(uri, new String[]{MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) { return c != null && c.moveToFirst() ? c.getString(0) : name; }
            }
            public void discard() { try { r.delete(uri, null, null); } catch (RuntimeException ignored) { } }
        };
    }
}
