package jet.transfer;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.bouncycastle.crypto.digests.SHA256Digest;
import org.bouncycastle.crypto.generators.HKDFBytesGenerator;
import org.bouncycastle.crypto.generators.SCrypt;
import org.bouncycastle.crypto.params.HKDFParameters;
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters;
import org.bouncycastle.crypto.params.X25519PublicKeyParameters;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The same rules as net.py on the laptop: if you change one, change the other.
 * Keys: X25519 + HKDF. Password: scrypt proof, never sent. Everything after that: AES-256-GCM.
 */
final class Net {
    static final byte[] MAGIC = raw("JETX1");
    static final int FIND_PORT = 48765, FILE_PORT = 48766, CHUNK = 256 * 1024, MAX_FRAME = 1024 * 1024, MAX_FILES = 500;
    static final int MAX_TRIES = 5, MIN_PASSWORD = 8, DEAD_AFTER = 20000, PASSWORD_TIME = 180000, MAX_PEERS = 24, MAX_PEERS_PER_DEVICE = 8;
    static final int CONTROL = 0, DATA = 1;
    static final SecureRandom RANDOM = new SecureRandom();

    /** A file that can be sent. */
    interface Source { String key(); String name(); long size(); InputStream open() throws IOException; }
    /** A file being received. It only becomes visible under its real name in finish(). */
    interface Target { OutputStream out(); String place(); String finish() throws IOException; void discard(); }
    interface Store { Target create(String name, long size) throws IOException; }      // fails if there is no room

    static class Refused extends IOException { Refused(String why) { super(why); } }

    // ---------- Small helpers ----------
    static byte[] raw(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    static byte[] join(byte[]... parts) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (byte[] p : parts) o.write(p, 0, p.length);
        return o.toByteArray();
    }
    static byte[] random(int n) { byte[] b = new byte[n]; RANDOM.nextBytes(b); return b; }
    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x));
        return s.toString();
    }
    static byte[] sha(byte[]... parts) {
        try { return MessageDigest.getInstance("SHA-256").digest(join(parts)); }
        catch (GeneralSecurityException e) { throw new IllegalStateException(e); }
    }
    static JSONObject json(Object... pairs) {
        JSONObject o = new JSONObject();
        try { for (int i = 0; i < pairs.length; i += 2) o.put((String) pairs[i], pairs[i + 1] == null ? JSONObject.NULL : pairs[i + 1]); }
        catch (JSONException e) { throw new IllegalStateException(e); }
        return o;
    }
    static void sleep(long ms) { try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
    static void go(Runnable r) { Thread t = new Thread(r); t.setDaemon(true); t.start(); }
    static void shut(Closeable c) { try { if (c != null) c.close(); } catch (IOException ignored) { } }

    /** Removes hidden characters, for example ones that make "exe.gpj" read as "jpg.exe". */
    static String cleanText(String text, int limit) {
        StringBuilder s = new StringBuilder();
        text.codePoints().forEach(c -> {
            int t = Character.getType(c);
            if (t != Character.CONTROL && t != Character.FORMAT && t != Character.SURROGATE && t != Character.PRIVATE_USE && t != Character.UNASSIGNED) s.appendCodePoint(c);
        });
        return cut(s.toString().trim().replaceAll("\\s+", " "), limit);
    }
    static String cut(String s, int limit) { return s.codePointCount(0, s.length()) <= limit ? s : s.substring(0, s.offsetByCodePoints(0, limit)); }
    static String trimEnd(String s) { return s.replaceAll("[ .]+$", ""); }

    /** Turns a name from another device into a plain file name that can't leave the folder. */
    static String safeName(String name) {
        name = name.replace('\\', '/');
        name = cleanText(name.substring(name.lastIndexOf('/') + 1), 255).replaceAll("[<>:\"|?*]", "_");
        name = trimEnd(name).replaceAll("^[ .]+", "");
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? cut(name.substring(dot), 20) : "";
        stem = trimEnd(cut(stem, 60));
        return (stem.isEmpty() ? "file" : stem) + ext;
    }

    /** Only addresses inside a home network. Never asks the internet for a name. */
    static boolean isLocal(String ip) {
        if (!ip.matches("\\d{1,3}(\\.\\d{1,3}){3}")) return false;
        String[] p = ip.split("\\.");
        for (String x : p) if (Integer.parseInt(x) > 255) return false;
        int a = Integer.parseInt(p[0]), b = Integer.parseInt(p[1]);
        return a == 10 || a == 127 || (a == 172 && b >= 16 && b < 32) || (a == 192 && b == 168) || (a == 169 && b == 254);
    }
    static List<InterfaceAddress> myAddresses() {
        List<InterfaceAddress> out = new ArrayList<>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                for (InterfaceAddress a : n.getInterfaceAddresses()) {
                    if (!(a.getAddress() instanceof Inet4Address) || !isLocal(a.getAddress().getHostAddress())) continue;
                    // Wi-Fi and hotspot first, so the right address is shown
                    if (n.getName().matches("(wlan|ap|swlan).*")) out.add(0, a); else out.add(a);
                }
            }
        } catch (SocketException ignored) { }
        return out;
    }
    static String mainAddress() {
        List<InterfaceAddress> a = myAddresses();
        return a.isEmpty() ? "127.0.0.1" : a.get(0).getAddress().getHostAddress();
    }

    static byte[] passwordKey(String password, byte[] salt) {
        return SCrypt.generate(raw(Normalizer.normalize(password, Normalizer.Form.NFC)), salt, 1 << 15, 8, 1, 32);
    }
    static String proof(byte[] key, String who, byte[] salt) {
        try {
            Mac m = Mac.getInstance("HmacSHA256");
            m.init(new SecretKeySpec(key, "HmacSHA256"));
            return hex(m.doFinal(join(raw(who), salt)));
        } catch (GeneralSecurityException e) { throw new IllegalStateException(e); }
    }
    static boolean same(String a, String b) { return MessageDigest.isEqual(raw(a), raw(b)); }

    // ---------- Encrypted connection ----------
    static final class Link {
        final byte[] id;
        final String number;
        private final Socket sock;
        private final DataInputStream in;
        private final OutputStream out;
        private final SecretKeySpec outKey, inKey;
        private long sent, got;
        private final CountDownLatch closed = new CountDownLatch(1);

        Link(Socket sock, boolean isSender) throws IOException {
            this.sock = sock;
            sock.setTcpNoDelay(true);
            sock.setSoTimeout(10000);
            in = new DataInputStream(new BufferedInputStream(sock.getInputStream(), 1 << 16));
            out = sock.getOutputStream();
            X25519PrivateKeyParameters me = new X25519PrivateKeyParameters(RANDOM);
            byte[] mine = join(me.generatePublicKey().getEncoded(), random(32)), promise, theirs, story;
            int m = MAGIC.length;
            if (isSender) {
                byte[] first = read(m + 32);
                if (!Arrays.equals(Arrays.copyOf(first, m), MAGIC)) throw new Refused("not our app");
                promise = Arrays.copyOfRange(first, m, first.length);
                out.write(join(MAGIC, mine));
                theirs = read(64);
                if (!MessageDigest.isEqual(sha(raw("promise"), theirs), promise)) throw new Refused("broken promise");
                story = join(promise, mine, theirs);
            } else {
                // The receiver promises its key before seeing the sender's key, so nobody can try
                // many keys until the 6-digit numbers happen to match.
                promise = sha(raw("promise"), mine);
                out.write(join(MAGIC, promise));
                byte[] reply = read(m + 64);
                if (!Arrays.equals(Arrays.copyOf(reply, m), MAGIC)) throw new Refused("not our app");
                theirs = Arrays.copyOfRange(reply, m, reply.length);
                story = join(promise, theirs, mine);
                out.write(mine);
            }
            id = sha(raw("jet-transfer 1"), story);
            byte[] shared = new byte[32], keys = new byte[64];
            try { me.generateSecret(new X25519PublicKeyParameters(theirs, 0), shared, 0); }
            catch (IllegalStateException e) { throw new Refused("bad key"); }
            HKDFBytesGenerator h = new HKDFBytesGenerator(new SHA256Digest());
            h.init(new HKDFParameters(shared, id, raw("jet-transfer keys")));
            h.generateBytes(keys, 0, 64);
            long n = Long.remainderUnsigned(ByteBuffer.wrap(sha(raw("number"), id)).getLong(), 1000000);
            number = String.format(Locale.ROOT, "%03d %03d", n / 1000, n % 1000);
            SecretKeySpec down = new SecretKeySpec(keys, 0, 32, "AES"), up = new SecretKeySpec(keys, 32, 32, "AES");
            outKey = isSender ? down : up;
            inKey = isSender ? up : down;
            sock.setSoTimeout(DEAD_AFTER);      // a dead device is noticed because its pings stop
            go(() -> {
                try { while (!closed.await(5, TimeUnit.SECONDS)) say("ping"); } catch (IOException | InterruptedException ignored) { }
            });
        }
        private byte[] read(int n) throws IOException { byte[] b = new byte[n]; in.readFully(b); return b; }
        private static Cipher cipher(int mode, SecretKeySpec key, long count) throws GeneralSecurityException {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(mode, key, new GCMParameterSpec(128, ByteBuffer.allocate(12).putInt(0).putLong(count).array()));
            return c;
        }
        private synchronized void send(int kind, byte[] data, int n) throws IOException {
            byte[] plain = new byte[n + 1], box = new byte[4 + n + 17];
            plain[0] = (byte) kind;
            System.arraycopy(data, 0, plain, 1, n);
            ByteBuffer.wrap(box).putInt(n + 17);
            try { cipher(Cipher.ENCRYPT_MODE, outKey, sent++).doFinal(plain, 0, plain.length, box, 4); }
            catch (GeneralSecurityException e) { throw new IOException(e); }
            out.write(box);
        }
        void say(String t, Object... more) throws IOException {
            JSONObject o = json(more);
            try { o.put("t", t); } catch (JSONException e) { throw new IOException(e); }
            byte[] b = raw(o.toString());
            send(CONTROL, b, b.length);
        }
        void data(byte[] piece, int n) throws IOException { send(DATA, piece, n); }
        /** Next message: a JSONObject, or a byte[] for a piece of a file (its first byte is the kind). */
        Object hear() throws IOException {
            while (true) {
                int size = in.readInt();
                if (size < 17 || size > MAX_FRAME) throw new Refused("bad size");
                byte[] box = read(size), plain;
                try { plain = cipher(Cipher.DECRYPT_MODE, inKey, got++).doFinal(box); }
                catch (GeneralSecurityException e) { throw new Refused("changed on the way"); }
                if (plain[0] == DATA) return plain;
                try {
                    JSONObject m = new JSONObject(new String(plain, 1, plain.length - 1, StandardCharsets.UTF_8));
                    if (!m.optString("t").equals("ping")) return m;
                } catch (JSONException e) { throw new Refused("bad message"); }
            }
        }
        JSONObject message() throws IOException {
            Object m = hear();
            if (!(m instanceof JSONObject)) throw new Refused("unexpected data");
            return (JSONObject) m;
        }
        void close() { closed.countDown(); shut(sock); }
    }

    /** One file and how far it is. */
    static final class Item {
        String id, name, savedAs, folder = "", state = "asked";      // asked, queued, sending, saved, declined, stopped, failed, lost
        long size, done;
        boolean is(String... any) { for (String s : any) if (state.equals(s)) return true; return false; }
        JSONObject view() { return json("id", id, "name", name, "size", size, "state", state, "done", done, "saved_as", savedAs == null ? name : savedAs, "folder", folder); }
    }

    // ---------- Sender ----------
    static final class Shared { final String id = hex(random(8)); final Source source; Shared(Source s) { source = s; } }
    static final class Peer {
        final String id = hex(random(8)), ip;
        String name = "", state = "joining";      // joining, ask, allowed, gone
        Link link;
        final LinkedHashMap<String, Item> files = new LinkedHashMap<>();
        final ArrayDeque<String> queue = new ArrayDeque<>();
        Peer(String ip) { this.ip = ip; }
    }

    static final class Sender {
        final String name, id = hex(random(8));
        final int port;
        final List<Shared> files = new ArrayList<>();
        final List<Peer> peers = new ArrayList<>();
        final Map<String, Integer> wrong = new HashMap<>();
        final Set<String> blocked = new HashSet<>();
        private final String password;
        private final Object checking = new Object();
        private final ServerSocket server;
        private DatagramSocket finder;
        private volatile boolean over;

        Sender(String name, String password, List<? extends Source> sources, int wish, boolean find) throws IOException {
            if (password != null && password.codePointCount(0, password.length()) < MIN_PASSWORD) throw new IllegalArgumentException("password too short");
            String n = cleanText(name, 40);
            this.name = n.isEmpty() ? "Sender" : n;
            this.password = password;
            add(sources);
            ServerSocket s = new ServerSocket();
            try { s.bind(new InetSocketAddress("0.0.0.0", wish), 16); }
            catch (IOException e) { shut(s); s = new ServerSocket(); s.bind(new InetSocketAddress("0.0.0.0", 0), 16); }
            server = s;
            port = s.getLocalPort();
            if (find) {
                try {
                    finder = new DatagramSocket(null);
                    finder.setReuseAddress(true);
                    finder.bind(new InetSocketAddress("0.0.0.0", FIND_PORT));
                    go(this::answerFinders);
                } catch (IOException e) { shut(finder); finder = null; }       // can still be reached by typing the address
            }
            go(this::welcome);
        }

        // --- called by the screen ---
        void add(List<? extends Source> sources) {
            List<Shared> fresh = new ArrayList<>();
            List<Peer> ready = new ArrayList<>();
            synchronized (this) {
                for (Source s : sources) {
                    boolean known = false;
                    for (Shared f : files) known |= f.source.key().equals(s.key());
                    if (known || files.size() >= MAX_FILES) continue;
                    Shared f = new Shared(s);
                    files.add(f);
                    fresh.add(f);
                }
                for (Peer p : peers) if (p.state.equals("allowed")) ready.add(p);
            }
            for (Peer p : ready) go(() -> offer(p, fresh));
        }
        void allow(String peerId) {
            Peer p;
            List<Shared> all;
            synchronized (this) {
                p = find(peerId);
                if (p == null || !p.state.equals("ask")) return;
                p.state = "allowed";
                all = new ArrayList<>(files);
            }
            go(() -> {
                try { p.link.say("allowed"); } catch (IOException e) { return; }
                offer(p, all);
                work(p);
            });
        }
        void block(String peerId) {
            List<Peer> same = new ArrayList<>();
            synchronized (this) {
                Peer p = find(peerId);
                if (p == null) return;
                blocked.add(p.ip);
                for (Peer q : peers) if (q.ip.equals(p.ip) && !q.state.equals("gone")) same.add(q);
            }
            for (Peer q : same) drop(q, "blocked");
        }
        void stop() {
            over = true;
            shut(server);
            shut(finder);
            List<Peer> all;
            synchronized (this) { all = new ArrayList<>(peers); }
            for (Peer p : all) drop(p, "ended");
        }
        synchronized JSONObject snapshot() {
            JSONArray f = new JSONArray(), ps = new JSONArray();
            for (Shared x : files) f.put(json("id", x.id, "name", x.source.name(), "size", x.source.size()));
            for (Peer p : peers) {
                if (!p.state.equals("ask") && !p.state.equals("allowed") && p.files.isEmpty()) continue;
                JSONArray mine = new JSONArray();
                for (Item i : p.files.values()) mine.put(i.view());
                ps.put(json("id", p.id, "name", p.name, "state", p.state, "number", p.link.number, "files", mine));
            }
            return json("name", name, "address", mainAddress() + (port == FILE_PORT ? "" : ":" + port),
                "password", password != null, "findable", finder != null, "files", f, "peers", ps);
        }

        // --- inside ---
        private Peer find(String peerId) { for (Peer p : peers) if (p.id.equals(peerId)) return p; return null; }
        private Shared shared(String fileId) { for (Shared f : files) if (f.id.equals(fileId)) return f; return null; }
        private void drop(Peer p, String why) {
            Link l;
            synchronized (this) { l = p.state.equals("gone") ? null : p.link; }
            if (l != null) {
                go(() -> { try { l.say(why); } catch (IOException ignored) { } l.close(); });
                go(() -> { sleep(2000); l.close(); });      // never let a stuck device hold things up
            }
            gone(p);
        }
        private synchronized void gone(Peer p) {
            p.state = "gone";
            for (Item i : p.files.values()) if (i.is("asked", "queued", "sending")) i.state = "lost";
            notifyAll();
        }
        private void offer(Peer p, List<Shared> list) {
            JSONArray a = new JSONArray();
            synchronized (this) {
                for (Shared f : list) {
                    if (p.files.containsKey(f.id)) continue;
                    Item i = new Item();
                    i.id = f.id; i.name = f.source.name(); i.size = f.source.size();
                    p.files.put(f.id, i);
                    a.put(json("id", i.id, "name", i.name, "size", i.size));
                }
            }
            if (a.length() > 0) try { p.link.say("files", "files", a); } catch (IOException ignored) { }
        }
        private void answerFinders() {
            byte[] ask = join(MAGIC, raw("?")), b = new byte[64];
            while (!over) {
                try {
                    DatagramPacket d = new DatagramPacket(b, b.length);
                    finder.receive(d);
                    String ip = d.getAddress().getHostAddress();
                    boolean no;
                    synchronized (this) { no = blocked.contains(ip); }
                    if (no || !isLocal(ip) || !Arrays.equals(Arrays.copyOf(b, d.getLength()), ask)) continue;
                    byte[] card = join(MAGIC, raw("!" + json("id", id, "name", name, "port", port, "password", password != null)));
                    finder.send(new DatagramPacket(card, card.length, d.getSocketAddress()));
                } catch (IOException e) { if (over) return; sleep(50); }
            }
        }
        private void welcome() {
            while (!over) {
                Socket sock;
                try { sock = server.accept(); } catch (IOException e) { if (over) return; sleep(50); continue; }
                String ip = sock.getInetAddress().getHostAddress();
                Peer p;
                synchronized (this) {
                    int here = 0, sameDevice = 0;
                    for (Peer q : peers) if (!q.state.equals("gone")) { here++; if (q.ip.equals(ip)) sameDevice++; }
                    if (here >= MAX_PEERS || sameDevice >= MAX_PEERS_PER_DEVICE || !isLocal(ip) || blocked.contains(ip)) { shut(sock); continue; }
                    peers.removeIf(q -> q.state.equals("gone") && q.files.isEmpty());
                    p = new Peer(ip);
                    peers.add(p);
                }
                go(() -> serve(p, sock));
            }
        }
        private void serve(Peer p, Socket sock) {
            Link link = null;
            try {
                link = new Link(sock, true);
                synchronized (this) { p.link = link; }
                JSONObject hello = link.message();
                if (!hello.optString("t").equals("hello")) throw new Refused("no hello");
                String n = cleanText(hello.optString("name"), 40);
                synchronized (this) { p.name = n.isEmpty() ? "No name" : n; }
                link.say("hello", "name", name, "password", password != null);
                if (password != null && !checkPassword(p, link)) return;
                synchronized (this) {
                    if (!p.state.equals("joining") || blocked.contains(p.ip) || over) return;
                    p.state = "ask";
                }
                while (true) listen(p, link.message());
            } catch (IOException | RuntimeException ignored) {
                // The other side left or broke the rules: both end the connection
            } finally {
                gone(p);
                sleep(300);        // give a last message (such as "blocked") a moment to arrive
                if (link != null) link.close(); else shut(sock);
            }
        }
        private boolean checkPassword(Peer p, Link link) throws IOException {
            CountDownLatch done = new CountDownLatch(1);
            go(() -> { try { if (!done.await(PASSWORD_TIME, TimeUnit.MILLISECONDS)) link.close(); } catch (InterruptedException ignored) { } });
            try {
                while (true) {
                    JSONObject m = link.message();
                    if (!m.optString("t").equals("password")) throw new Refused("password expected");
                    int left;
                    synchronized (checking) {        // one check at a time, so many connections can't win extra tries
                        boolean no;
                        synchronized (this) { no = blocked.contains(p.ip); }
                        if (no || over) { link.say("blocked"); return false; }
                        byte[] key = passwordKey(password, link.id);
                        if (same(m.optString("proof"), proof(key, "receiver", link.id))) {
                            synchronized (this) { wrong.remove(p.ip); }
                            link.say("right", "proof", proof(key, "sender", link.id));
                            return true;
                        }
                        synchronized (this) {
                            int n = wrong.getOrDefault(p.ip, 0) + 1;
                            wrong.put(p.ip, n);
                            left = MAX_TRIES - n;
                            if (left <= 0) blocked.add(p.ip);
                        }
                    }
                    link.say(left > 0 ? "wrong" : "blocked", "left", left);
                    if (left <= 0) return false;
                }
            } finally { done.countDown(); }
        }
        private synchronized void listen(Peer p, JSONObject m) {
            Item f = p.files.get(m.optString("id"));
            if (!p.state.equals("allowed") || f == null) return;
            switch (m.optString("t")) {
                case "answer":
                    if (!f.is("asked")) return;
                    f.state = Boolean.TRUE.equals(m.opt("yes")) ? "queued" : "declined";
                    if (f.is("queued")) { p.queue.add(f.id); notifyAll(); }
                    break;
                case "stop": if (f.is("queued", "sending")) f.state = "stopped"; break;
                case "progress": if (f.is("sending")) f.done = Math.max(f.done, Math.min(f.size, m.optLong("done"))); break;
                case "saved": if (f.is("sending")) { f.state = "saved"; f.done = f.size; } break;
                case "failed": if (f.is("queued", "sending")) f.state = "failed"; break;
                default:
            }
        }
        private synchronized boolean sending(Item f) { return f.is("sending"); }
        /** Sends the accepted files to one receiver, one after the other. */
        private void work(Peer p) {
            byte[] b = new byte[CHUNK];
            while (true) {
                Item f;
                Source source;
                synchronized (this) {
                    while (p.queue.isEmpty() && p.state.equals("allowed")) try { wait(1000); } catch (InterruptedException e) { return; }
                    if (!p.state.equals("allowed")) return;
                    f = p.files.get(p.queue.poll());
                    if (!f.is("queued")) continue;
                    f.state = "sending";
                    source = shared(f.id).source;
                }
                try {
                    InputStream in;
                    try { in = source.open(); if (in == null) throw new IOException("gone"); }
                    catch (IOException | RuntimeException e) { cannot(p, f); continue; }
                    long left = f.size;
                    try {
                        p.link.say("start", "id", f.id);
                        while (left > 0 && sending(f)) {
                            int n;
                            try { n = in.read(b, 0, (int) Math.min(CHUNK, left)); } catch (IOException e) { n = -1; }
                            if (n <= 0) break;            // the file got shorter or can't be read any more
                            p.link.data(b, n);
                            left -= n;
                        }
                    } finally { shut(in); }
                    synchronized (this) { if (!p.state.equals("allowed")) return; }
                    if (!sending(f)) p.link.say("cut", "id", f.id);
                    else if (left > 0) cannot(p, f);
                    else p.link.say("end", "id", f.id);
                } catch (IOException e) { p.link.close(); return; }
            }
        }
        private void cannot(Peer p, Item f) throws IOException {
            synchronized (this) { f.state = "failed"; }
            p.link.say("cut", "id", f.id);
        }
    }

    // ---------- Finding senders ----------
    /** Asks the Wi-Fi every 1.5 seconds which senders are live. */
    static final class Finder {
        static final class Card { String id, name, ip; int port; boolean password; long time; }
        private final Map<String, Card> seen = new HashMap<>();
        private volatile boolean over;
        Finder() { go(this::run); }

        private void run() {
            byte[] ask = join(MAGIC, raw("?")), b = new byte[1024];
            while (!over) {
                try (DatagramSocket s = new DatagramSocket()) {
                    s.setBroadcast(true);
                    Set<InetAddress> to = new LinkedHashSet<>();
                    for (InterfaceAddress a : myAddresses()) if (a.getBroadcast() != null) to.add(a.getBroadcast());
                    to.add(InetAddress.getByAddress(new byte[]{-1, -1, -1, -1}));
                    for (InetAddress a : to) try { s.send(new DatagramPacket(ask, ask.length, a, FIND_PORT)); } catch (IOException ignored) { }
                    long end = System.nanoTime() + 1500000000L, left;
                    while (!over && (left = (end - System.nanoTime()) / 1000000) > 0) {
                        s.setSoTimeout((int) left);
                        DatagramPacket d = new DatagramPacket(b, b.length);
                        try { s.receive(d); } catch (SocketTimeoutException e) { break; }
                        note(new String(b, 0, d.getLength(), StandardCharsets.UTF_8), d.getAddress().getHostAddress());
                    }
                } catch (IOException e) { sleep(1000); }
            }
        }
        private synchronized void note(String text, String ip) {
            if (!text.startsWith("JETX1!") || !isLocal(ip)) return;
            try {
                JSONObject o = new JSONObject(text.substring(6));
                Card c = new Card();
                c.id = cut(o.getString("id"), 32); c.port = o.getInt("port"); c.password = o.getBoolean("password"); c.ip = ip;
                c.name = cleanText(o.getString("name"), 40); c.time = System.nanoTime();
                if (c.name.isEmpty()) c.name = "No name";
                if (c.port > 0 && c.port < 65536 && (seen.containsKey(c.id) || seen.size() < 50)) seen.put(c.id, c);
            } catch (JSONException ignored) { }
        }
        synchronized List<Card> cards() {
            seen.values().removeIf(c -> System.nanoTime() - c.time > 5000000000L);
            List<Card> l = new ArrayList<>(seen.values());
            l.sort(Comparator.comparing((Card c) -> c.name).thenComparing(c -> c.id));
            return l;
        }
        JSONArray snapshot() {
            JSONArray a = new JSONArray();
            for (Card c : cards()) a.put(json("id", c.id, "name", c.name, "ip", c.ip, "port", c.port, "password", c.password));
            return a;
        }
        void stop() { over = true; }
    }

    // ---------- Receiver ----------
    static final class Receiver {
        String state = "connecting", reason = "", sender = "", number = "";     // connecting, password, checking, waiting, joined, ended
        final LinkedHashMap<String, Item> files = new LinkedHashMap<>();
        private final String name, ip;
        private final int port;
        private final Store store;
        private int left = -1;
        private volatile Link link;
        private volatile byte[] key;
        // Messages from the screen go out here one by one, because Android forbids network use on the screen's thread
        private final ExecutorService voice = Executors.newSingleThreadExecutor(r -> { Thread t = new Thread(r); t.setDaemon(true); return t; });
        // Only touched by the reading thread:
        private Target part;
        private Item partOf;
        private long told;

        Receiver(String name, String ip, int port, Store store) {
            String n = cleanText(name, 40);
            this.name = n.isEmpty() ? "Receiver" : n;
            this.ip = ip;
            this.port = port;
            this.store = store;
            go(this::run);
        }

        // --- called by the screen ---
        void givePassword(String password) {
            synchronized (this) { if (!state.equals("password")) return; state = "checking"; }
            go(() -> {
                key = passwordKey(password, link.id);
                say("password", "proof", proof(key, "receiver", link.id));
            });
        }
        void answer(String id, boolean yes) {
            synchronized (this) {
                Item f = files.get(id);
                if (!state.equals("joined") || f == null || !f.is("asked")) return;
                f.state = yes ? "queued" : "declined";
            }
            say("answer", "id", id, "yes", yes);
        }
        void cancel(String id) {
            synchronized (this) {
                Item f = files.get(id);
                if (f == null || !f.is("queued", "sending")) return;
                f.state = "stopped";
            }
            say("stop", "id", id);
        }
        void leave() { end("left"); Link l = link; if (l != null) go(l::close); }
        synchronized JSONObject snapshot() {
            JSONArray a = new JSONArray();
            for (Item i : files.values()) a.put(i.view());
            return json("state", state, "reason", reason, "left", left < 0 ? null : (Object) left, "sender", sender, "number", number, "files", a);
        }

        // --- inside ---
        private void say(String t, Object... more) {
            try { voice.execute(() -> { try { link.say(t, more); } catch (IOException e) { link.close(); } }); }
            catch (RejectedExecutionException ignored) { }
        }
        private synchronized void end(String why) {
            if (state.equals("ended")) return;
            state = "ended";
            reason = why;
            for (Item i : files.values()) if (i.is("asked", "queued", "sending")) i.state = "lost";
        }
        private synchronized boolean in(String s) { return state.equals(s); }
        private synchronized boolean sending(Item f) { return f.is("sending"); }

        private void run() {
            Socket sock = new Socket();
            String why = "unreachable";
            try {
                if (!isLocal(ip)) throw new Refused("not on this network");
                sock.connect(new InetSocketAddress(ip, port), 6000);
                why = "refused";
                link = new Link(sock, false);
                why = "lost";
                link.say("hello", "name", name);
                JSONObject h = link.message();
                if (!h.optString("t").equals("hello")) throw new Refused("no hello");
                synchronized (this) {
                    sender = cleanText(h.optString("name"), 40);
                    if (sender.isEmpty()) sender = "No name";
                    number = link.number;
                    if (state.equals("connecting")) state = Boolean.TRUE.equals(h.opt("password")) ? "password" : "waiting";
                }
                while (!in("ended")) {
                    Object m = link.hear();
                    if (m instanceof byte[]) { write((byte[]) m); continue; }
                    String t = ((JSONObject) m).optString("t");
                    if (t.equals("blocked") || t.equals("ended")) { why = t; break; }
                    listen(t, (JSONObject) m);
                }
            } catch (Refused e) {
                if ("fake".equals(e.getMessage())) why = "fake";
            } catch (IOException | JSONException | RuntimeException ignored) {
                // "why" already says how far we got
            } finally {
                end(why);
                throwAway();
                if (link != null) link.close(); else shut(sock);
                voice.shutdown();
            }
        }
        private void listen(String t, JSONObject m) throws IOException, JSONException {
            switch (t) {
                case "wrong":
                    synchronized (this) { if (state.equals("checking")) { left = m.getInt("left"); state = "password"; } }
                    break;
                case "right":
                    if (!in("checking")) return;
                    // The sender must prove it knows the password too
                    if (!same(m.optString("proof"), proof(key, "sender", link.id))) throw new Refused("fake");
                    synchronized (this) { if (state.equals("checking")) state = "waiting"; }
                    break;
                case "allowed":
                    synchronized (this) { if (state.equals("waiting")) state = "joined"; }
                    break;
                case "files":
                    synchronized (this) {
                        if (!state.equals("joined")) return;
                        JSONArray a = m.getJSONArray("files");
                        for (int k = 0; k < a.length(); k++) {
                            JSONObject o = a.getJSONObject(k);
                            Item i = new Item();
                            i.id = cut(o.getString("id"), 32);
                            i.size = o.getLong("size");
                            i.name = safeName(o.getString("name"));
                            if (i.size < 0 || files.containsKey(i.id) || files.size() >= MAX_FILES) throw new Refused("bad file");
                            files.put(i.id, i);
                        }
                    }
                    break;
                case "start": start(m.getString("id")); break;
                case "end": finish(m.getString("id")); break;
                case "cut":
                    throwAway();
                    synchronized (this) {
                        Item f = files.get(m.getString("id"));
                        if (f != null && f.is("queued", "sending")) f.state = "failed";
                    }
                    break;
                default:
            }
        }
        private void start(String id) throws IOException {
            Item f;
            synchronized (this) {
                f = files.get(id);
                if (part != null || f == null || !f.is("queued", "stopped")) throw new Refused("file was not accepted");
                if (f.is("stopped")) return;
                f.state = "sending";
            }
            try {
                part = store.create(f.name, f.size);
                partOf = f;
                told = 0;
            } catch (IOException | RuntimeException e) { fail(f); }
        }
        private void fail(Item f) {
            throwAway();
            synchronized (this) { f.state = "failed"; }
            say("failed", "id", f.id);
        }
        private void write(byte[] piece) throws IOException {
            if (part == null) return;         // a file we stopped: the rest is ignored until the sender notices
            Item f = partOf;
            if (!sending(f)) { throwAway(); return; }
            int n = piece.length - 1;
            if (f.done + n > f.size) throw new Refused("more data than promised");
            try { part.out().write(piece, 1, n); } catch (IOException e) { fail(f); return; }
            synchronized (this) { f.done += n; }
            if (System.nanoTime() - told > 100000000L) { told = System.nanoTime(); say("progress", "id", f.id, "done", f.done); }
        }
        private void finish(String id) throws IOException {
            if (part == null || !partOf.id.equals(id)) return;
            Item f = partOf;
            if (!sending(f)) { throwAway(); return; }
            if (f.done != f.size) throw new Refused("file is not complete");
            String as;
            try { part.out().close(); as = part.finish(); } catch (IOException | RuntimeException e) { fail(f); return; }
            synchronized (this) { f.state = "saved"; f.savedAs = as; f.folder = part.place(); }
            part = null;
            say("saved", "id", id);
        }
        private void throwAway() {
            Target p = part;
            part = null;
            if (p != null) { shut(p.out()); p.discard(); }
        }
    }
}
