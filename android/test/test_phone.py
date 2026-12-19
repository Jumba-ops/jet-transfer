"""Laptop engine (net.py) against the phone engine (Net.java) on a virtual phone. Made-up files only.
Run: python build.py test, start the virtual phone, then  ..\\app\\.venv\\Scripts\\python test\\test_phone.py"""
import hashlib, os, subprocess, sys, tempfile, threading, time
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "..", "..", "app")); import net
ADB = os.path.join(os.environ["LOCALAPPDATA"], "Android", "Sdk", "platform-tools", "adb.exe"); D = "/data/local/tmp/jet"
def adb(*a): return subprocess.run([ADB, "-s", "emulator-5554", *a], capture_output=True, text=True, encoding="utf-8").stdout
def cli(args): return subprocess.Popen([ADB, "-s", "emulator-5554", "shell", f"CLASSPATH={D}/t.dex app_process /system/bin jet.transfer.Cli {args} 2>&1"], stdout=subprocess.PIPE, text=True, encoding="utf-8")
def until(f, s=40):
    e = time.monotonic() + s
    while time.monotonic() < e:
        if x := f(): return x
        time.sleep(0.02)
    raise AssertionError("took too long")
sha = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()
phone_sha = lambda p: adb("shell", f"sha256sum '{p}'").split(" ")[0]
def check(what, ok): print(("ok    " if ok else "WRONG ") + what, flush=True); bad.append(what) if not ok else None
bad = []; tmp = tempfile.mkdtemp(); adb("shell", f"rm -rf {D}; mkdir -p {D}"); adb("push", os.path.join(HERE, "..", "out", "test-dex", "classes.dex"), D + "/t.dex")
def file(n, size): p = os.path.join(tmp, n); open(p, "wb").write(os.urandom(size)); return p
big, small, empty = file("big.bin", 120_000_000), file("Grüße 日本.txt", 999), file("empty.txt", 0)
print(cli("names").communicate()[0].strip())
def to_phone(paths, password, passwords, mode="yes"):
    s = net.Sender("Laptop", password, paths, port=0, find=False); p = cli(f"recv 10.0.2.2 {s.port} Phone {passwords} {D}/{mode} {mode}"); seen = {}
    def allow():
        while p.poll() is None:
            for x in s.snapshot()["peers"]:
                if x["state"] == "ask": seen["n"] = x["number"]; s.allow(x["id"])
            time.sleep(0.05)
    threading.Thread(target=allow, daemon=True).start(); t = time.time(); out = p.communicate()[0]; seen["t"] = time.time() - t; end = s.snapshot(); s.stop(); return out, seen, end
out, seen, end = to_phone([big, small, empty], "correct horse", "wrong_word,correct_horse")
check("laptop to phone, wrong then right password", out.count("saved") == 3 and "checking\npassword" in out); check("same number on both", "NUMBER " + seen["n"] in out)
check("identical files", all(phone_sha(f"{D}/yes/{os.path.basename(p)}") == sha(p) for p in (big, small, empty))); check("laptop sees saved", [f["state"] for f in end["peers"][-1]["files"]] == ["saved"] * 3)
out, seen, end = to_phone([small], None, "-", "no"); check("phone declines", "declined" in out and end["peers"][0]["files"][0]["state"] == "declined")
out, seen, end = to_phone([big, small], None, "-", "cancel"); check("phone stops a file, next one still arrives", "stopped" in out and adb("shell", f"ls {D}/cancel").strip() == os.path.basename(small))
out, seen, end = to_phone([small], "correct horse", "a_a,b_b,c_c,d_d,e_e,f_f"); check("5 wrong tries block the phone", "REASON blocked" in out and out.count("checking") == 5)
adb("forward", "tcp:48771", "tcp:48766"); adb("push", big, D + "/send1.bin"); adb("push", small, D + "/send2.txt")
p = cli(f"send 48766 Phone correct_horse 45 {D}/send1.bin {D}/send2.txt"); lines = []; threading.Thread(target=lambda: [lines.append(x.strip()) for x in p.stdout], daemon=True).start(); time.sleep(4)
def recv(name): return net.Receiver(name, "127.0.0.1", 48771, os.path.join(tmp, "got" + name))
a = recv("Amy"); until(lambda: a.state == "password"); a.give_password("nope nope"); until(lambda: a.left == 4); a.give_password("correct horse"); until(lambda: a.state == "joined" and len(a.order) == 2)
check("same number on both, phone sends", any(x == f"NUMBER Amy {a.number}" for x in lines)); [a.answer(i, True) for i in a.order]
b = recv("Bob"); until(lambda: b.state == "password"); b.give_password("correct horse"); until(lambda: len(b.order) == 2); b.answer(b.order[0], False); b.answer(b.order[1], True)
st = lambda r: [f["state"] for f in r.snapshot()["files"]]; until(lambda: st(a) == ["saved"] * 2 and st(b) == ["declined", "saved"]); check("phone to 2 receivers, one declines a file", True)
check("identical files from phone", sha(os.path.join(a.folder, "send1.bin")) == sha(big) and sha(os.path.join(b.folder, "send2.txt")) == sha(small))
l = net.Link(__import__("socket").create_connection(("127.0.0.1", 48771)), False); l.say("hello", name="evil"); l.hear(); l.say("answer", id=a.order[0], yes=True)
try: l.hear(); check("password can't be skipped", False)
except net.BROKEN: check("password can't be skipped", True)
xs = [recv(f"x{i}") for i in range(6)]
for x in xs: until(lambda: x.state in ("password", "ended")); x.give_password("bad guess")
until(lambda: all(x.state == "ended" or x.left for x in xs)); time.sleep(1); check("phone blocks after 5 wrong tries", any(x.reason == "blocked" for x in xs)); c = recv("late"); until(lambda: c.state == "ended"); check("blocked device can't come back", c.number == "")
p.wait(60); print(lines[-1]); print("ALL GOOD" if not bad else bad)
