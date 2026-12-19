"""Attacks against the phone engine on the virtual phone: changed data, a spy in the middle, a fake sender. Run after test_phone.py."""
import os, re, socket, subprocess, sys, tempfile, threading, time
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, "..", "..", "app")); import net
ADB = os.path.join(os.environ["LOCALAPPDATA"], "Android", "Sdk", "platform-tools", "adb.exe"); D = "/data/local/tmp/jet"; bad = []
def check(what, ok):
    print(("ok    " if ok else "WRONG ") + what, flush=True)
    if not ok: bad.append(what)
def phone(port, passwords, folder): return subprocess.Popen([ADB, "-s", "emulator-5554", "shell", f"CLASSPATH={D}/t.dex app_process /system/bin jet.transfer.Cli recv 10.0.2.2 {port} Phone {passwords} {D}/{folder} yes 2>&1"], stdout=subprocess.PIPE, text=True, encoding="utf-8")
def listen(): s = socket.socket(); s.bind(("0.0.0.0", 0)); s.listen(); return s, s.getsockname()[1]
big = os.path.join(tempfile.mkdtemp(), "big.bin"); open(big, "wb").write(os.urandom(30_000_000))
def allower(s, seen, stop):
    while not stop.is_set():
        for x in s.snapshot()["peers"]:
            if x["state"] == "ask": seen.append(x["number"]); s.allow(x["id"])
        time.sleep(0.05)

# 1. Someone flips one bit in the middle of a file
s = net.Sender("Laptop", None, [big], port=0, find=False); stop = threading.Event(); seen = []; threading.Thread(target=allower, args=(s, seen, stop), daemon=True).start()
srv, port = listen()
def flip():
    a = srv.accept()[0]; b = socket.create_connection(("127.0.0.1", s.port))
    def back():
        try:
            while d := a.recv(65536): b.sendall(d)
        except OSError: pass
    threading.Thread(target=back, daemon=True).start(); n = 0
    try:
        while d := b.recv(65536):
            if n < 9_000_000 <= n + len(d): d = bytes([d[0] ^ 1]) + d[1:]
            n += len(d); a.sendall(d)
    except OSError: pass
    a.close(); b.close()
threading.Thread(target=flip, daemon=True).start(); out = phone(port, "-", "flip").communicate()[0]; stop.set(); s.stop()
left = subprocess.run([ADB, "-s", "emulator-5554", "shell", f"ls -A {D}/flip"], capture_output=True, text=True).stdout.strip()
check("one changed bit: phone stops and keeps nothing", "REASON lost" in out and "saved" not in out and left == "")

# 2. A spy connects to both sides with its own keys
s = net.Sender("Laptop", None, [big], port=0, find=False); stop = threading.Event(); seen = []; threading.Thread(target=allower, args=(s, seen, stop), daemon=True).start()
srv, port = listen()
def spy():
    v = net.Link(srv.accept()[0], True); v.hear(); t = net.Link(socket.create_connection(("127.0.0.1", s.port)), False); t.say("hello", name="Phone"); v.say("hello", name="Laptop", password=False); time.sleep(3); v.close(); t.close()
threading.Thread(target=spy, daemon=True).start(); out = phone(port, "-", "spy").communicate()[0]; stop.set(); s.stop()
mine = re.search(r"NUMBER (\d{3} \d{3})", out).group(1); check(f"spy in the middle: the numbers differ ({mine} / {seen[0]})", mine != seen[0])

# 3. A fake sender that doesn't know the password says "right"
srv, port = listen()
def fake():
    v = net.Link(srv.accept()[0], True); v.hear(); v.say("hello", name="Laptop", password=True); v.hear(); v.say("right", proof="0" * 64); time.sleep(2); v.close()
threading.Thread(target=fake, daemon=True).start(); out = phone(port, "blue_jets_22", "fake").communicate()[0]; check("fake sender is recognised", "REASON fake" in out)

# 4. A sender pushes a file nobody accepted
srv, port = listen()
def push():
    v = net.Link(srv.accept()[0], True); v.hear(); v.say("hello", name="Laptop", password=False); v.say("allowed"); v.say("start", id="x"); time.sleep(2); v.close()
threading.Thread(target=push, daemon=True).start(); out = phone(port, "-", "push").communicate()[0]; check("file without permission is refused", "REASON lost" in out and "saved" not in out)
print("ALL GOOD" if not bad else bad)
