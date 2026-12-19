package jet.transfer;
import java.io.*; import java.util.*;
/** Test only: runs the engine from the command line on Android. */
public class Cli {
    static Net.Source file(String path) { File f = new File(path); return new Net.Source() {
        public String key() { return path; } public String name() { return f.getName(); } public long size() { return f.length(); }
        public InputStream open() throws IOException { return new FileInputStream(f); } }; }
    static Net.Store folder(String dir) { new File(dir).mkdirs(); return new Net.Store() {
        public Net.Target create(String name, long size) throws IOException { if (new File(dir).getUsableSpace() < size + 50_000_000) throw new IOException("full"); File p = new File(dir, UUID.randomUUID() + ".part"); OutputStream o = new FileOutputStream(p); return new Net.Target() {
            public OutputStream out() { return o; } public String place() { return dir; } public void discard() { p.delete(); }
            public String finish() { String n = name; for (int i = 1; new File(dir, n).exists(); i++) n = i + " " + name; p.renameTo(new File(dir, n)); return n; } }; } }; }
    static String pw(String s) { return s.equals("-") ? null : s.replace('_', ' '); }
    // send port name password seconds files...   |   recv ip port name passwords(comma) dir yes|no|cancel
    public static void main(String[] a) throws Exception {
        if (a[0].equals("names")) { for (String n : new String[]{"../../a.txt", "C:\\Windows\\x.dll", "a.txt:hidden", "photo\u202egpj.exe", "..", "", "x. . ", "/etc/passwd"}) System.out.print("[" + Net.safeName(n) + "]"); System.out.println(" " + Net.isLocal("8.8.8.8") + Net.isLocal("192.168.1.4") + Net.isLocal("evil.com")); return; }
        if (a[0].equals("send")) {
            List<Net.Source> l = new ArrayList<>(); for (int i = 5; i < a.length; i++) l.add(file(a[i]));
            Net.Sender s = new Net.Sender(a[2], pw(a[3]), l, Integer.parseInt(a[1]), true); String was = "";
            for (int t = 0; t < Integer.parseInt(a[4]) * 20; t++) { Net.sleep(50); synchronized (s) { for (Net.Peer p : s.peers) if (p.state.equals("ask")) { System.out.println("NUMBER " + p.name + " " + p.link.number); s.allow(p.id); } }
                StringBuilder b = new StringBuilder(); synchronized (s) { for (Net.Peer p : s.peers) if (!p.files.isEmpty()) { b.append(p.name); for (Net.Item i : p.files.values()) b.append(" ").append(i.state); b.append("; "); } } if (!b.toString().equals(was)) System.out.println("STATE " + (was = b.toString())); }
            s.stop(); Net.sleep(500); System.out.println("WRONG " + s.wrong); return; }
        Net.Receiver r = new Net.Receiver(a[3], a[1], Integer.parseInt(a[2]), folder(a[5])); Deque<String> ps = new ArrayDeque<>(Arrays.asList(a[4].split(","))); String was = ""; long end = System.nanoTime() + 90_000_000_000L;
        while (System.nanoTime() < end) { Net.sleep(20); String st; List<Net.Item> f; synchronized (r) { st = r.state; f = new ArrayList<>(r.files.values()); }
            if (!st.equals(was)) System.out.println(was = st); if (st.equals("ended")) break; if (st.equals("password") && !ps.isEmpty()) r.givePassword(pw(ps.poll()));
            boolean busy = f.isEmpty(); for (Net.Item i : f) { if (i.is("asked")) r.answer(i.id, !a[6].equals("no")); if (a[6].equals("cancel") && i.done > 0 && i.is("sending")) r.cancel(i.id); busy |= i.is("asked", "queued", "sending"); }
            if (!busy) { Net.sleep(700); break; } }
        System.out.println("NUMBER " + r.number + " REASON " + r.reason); for (Net.Item i : r.files.values()) System.out.println(i.state + " " + i.done + " " + i.savedAs); r.leave(); Net.sleep(300);
    }
}
