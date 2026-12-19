"""Run: .venv\\Scripts\\python -m unittest -v test_net   (uses made-up files in a temporary folder)"""
import hashlib, os, socket, tempfile, threading, time, unittest, unittest.mock
import net

def until(check, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        got = check()
        if got: return got
        time.sleep(0.02)
    raise AssertionError("took too long")
sha = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()

class Pipe:
    """A device in the middle that forwards everything, and can record or change it."""
    def __init__(self, port, change=None):
        self.port_to, self.change, self.seen = port, change, bytearray()
        self.s = socket.create_server(("127.0.0.1", 0)); self.port = self.s.getsockname()[1]
        threading.Thread(target=self.run, daemon=True).start()
    def run(self):
        a, _ = self.s.accept(); b = socket.create_connection(("127.0.0.1", self.port_to))
        def copy(x, y, down):
            n = 0
            try:
                while d := x.recv(65536):
                    self.seen += d
                    if self.change and down: d = self.change(d, n)
                    n += len(d); y.sendall(d)
            except OSError: pass
            for q in (x, y):
                try: q.shutdown(2)
                except OSError: pass
        threading.Thread(target=copy, args=(a, b, False), daemon=True).start()
        copy(b, a, True)

class Base(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory(ignore_cleanup_errors=True); self.d = self.t.name; self.open = []
    def tearDown(self):
        for x in self.open: x.stop() if hasattr(x, "stop") else x.leave()
        time.sleep(0.3); self.t.cleanup()
    def file(self, name, data):
        p = os.path.join(self.d, name); open(p, "wb").write(data); return p
    def sender(self, paths=(), password=None, **k):
        s = net.Sender("Laptop 1", password, paths, port=0, find=k.get("find", False)); self.open.append(s); return s
    def receiver(self, s, name="R", port=None):
        r = net.Receiver(name, "127.0.0.1", port or s.port, os.path.join(self.d, "got " + name)); self.open.append(r); return r
    def join(self, s, r):
        p = until(lambda: next((p for p in s.snapshot()["peers"] if p["name"] == r.name and p["state"] == "ask"), None))
        self.assertEqual(p["number"], until(lambda: r.snapshot()["number"]))
        s.allow(p["id"]); until(lambda: r.state == "joined" and (r.files or not s.files)); return p["id"]
    def states(self, r): return [f["state"] for f in r.snapshot()["files"]]

class Transfers(Base):
    def test_files_arrive_exactly(self):
        paths = [self.file("big.bin", os.urandom(40_000_000)), self.file("empty.txt", b""), self.file("Grüße 日本.txt", b"hi")]
        s = self.sender(paths); r = self.receiver(s); self.join(s, r)
        for i in r.order: r.answer(i, True)
        until(lambda: self.states(r) == ["saved"] * 3)
        for p in paths: self.assertEqual(sha(p), sha(os.path.join(r.folder, os.path.basename(p))))
        until(lambda: all(f["state"] == "saved" for f in s.snapshot()["peers"][0]["files"]))
        self.assertIn("ZoneId=3", open(os.path.join(r.folder, "big.bin:Zone.Identifier")).read())
        self.assertFalse([f for f in os.listdir(r.folder) if f.endswith(".part")])
    def test_four_receivers_mixed(self):
        p = self.file("a.bin", os.urandom(8_000_000)); s = self.sender([p]); rs = [self.receiver(s, f"R{i}") for i in range(4)]
        for r in rs: self.join(s, r)
        for i, r in enumerate(rs): r.answer(r.order[0], i != 2)
        until(lambda: [self.states(r)[0] for r in rs] == ["saved", "saved", "declined", "saved"])
        self.assertFalse(os.path.exists(rs[2].folder))
    def test_never_replaces_and_add_later(self):
        p = self.file("a.txt", b"new"); s = self.sender([p]); r = self.receiver(s)
        os.makedirs(r.folder); open(os.path.join(r.folder, "a.txt"), "w").write("old")
        self.join(s, r); r.answer(r.order[0], True); until(lambda: self.states(r) == ["saved"])
        self.assertEqual(open(os.path.join(r.folder, "a.txt")).read(), "old"); self.assertEqual(open(os.path.join(r.folder, "a (1).txt")).read(), "new")
        s.add([self.file("b.txt", b"b")]); until(lambda: len(r.order) == 2); r.answer(r.order[1], True); until(lambda: self.states(r) == ["saved"] * 2)
    def test_chosen_folder(self):
        s = self.sender([self.file(n, b"x") for n in ("a.txt", "b.txt", "c.txt")]); r = self.receiver(s); one, two = (os.path.join(self.d, n) for n in ("one", "two"))
        self.join(s, r); r.save_to(one, False); r.answer(r.order[0], True); until(lambda: self.states(r)[0] == "failed"); self.assertFalse(os.path.exists(one))      # missing: not created again
        os.makedirs(two); r.save_to(two, False); r.answer(r.order[1], True); until(lambda: self.states(r)[1] == "saved"); self.assertEqual(os.listdir(two), ["b.txt"])
        with unittest.mock.patch("shutil.disk_usage", return_value=unittest.mock.Mock(free=1000)):
            r.answer(r.order[2], True); until(lambda: self.states(r)[2] == "failed")
        self.assertEqual(os.listdir(two), ["b.txt"]); self.assertEqual(r.files[r.order[1]]["folder"], two)
    def test_cancel_then_next_file(self):
        s = self.sender([self.file("a.bin", os.urandom(150_000_000)), self.file("b.txt", b"b")]); r = self.receiver(s); self.join(s, r)
        for i in r.order: r.answer(i, True)
        until(lambda: r.files[r.order[0]]["done"] > 0); r.cancel(r.order[0])
        until(lambda: self.states(r) == ["stopped", "saved"]); self.assertEqual(os.listdir(r.folder), ["b.txt"])
    def test_sender_stops_midway(self):
        s = self.sender([self.file("a.bin", os.urandom(150_000_000))]); r = self.receiver(s); self.join(s, r); r.answer(r.order[0], True)
        until(lambda: r.files[r.order[0]]["done"] > 0); s.stop()
        until(lambda: r.state == "ended"); self.assertEqual(self.states(r), ["lost"]); until(lambda: not os.listdir(r.folder))
    def test_file_deleted_before_sending(self):
        p = self.file("a.txt", b"x"); s = self.sender([p, self.file("b.txt", b"b")]); r = self.receiver(s); self.join(s, r); os.remove(p)
        for i in r.order: r.answer(i, True)
        until(lambda: self.states(r) == ["failed", "saved"])
    def test_found_on_network(self):
        s = self.sender(password="long enough", find=True); f = net.Finder(); self.open.append(f)
        card = until(lambda: next((x for x in f.snapshot() if x["id"] == s.id), None)); self.assertTrue(card["password"]); self.assertEqual(card["port"], s.port)

class Safety(Base):
    def test_password(self):
        s = self.sender([self.file("a.txt", b"x")], "correct horse"); r = self.receiver(s); until(lambda: r.state == "password")
        r.give_password("wrong wrong"); until(lambda: r.state == "password" and r.left == 4); self.assertEqual(s.snapshot()["peers"], [])
        r.give_password("correct horse"); until(lambda: r.state == "waiting"); self.join(s, r)
    def test_five_wrong_tries_block(self):
        s = self.sender(password="correct horse"); r = self.receiver(s)
        for i in range(5):
            until(lambda: r.state == "password" and (i == 0 or r.left == 5 - i)); r.give_password("guess number %d" % i)
        until(lambda: r.state == "ended"); self.assertEqual(r.reason, "blocked")
        again = self.receiver(s, "again"); until(lambda: again.state == "ended"); self.assertNotEqual(again.reason, "left")
    def test_parallel_guesses_get_no_extra_tries(self):
        s = self.sender(password="correct horse"); rs = [self.receiver(s, f"x{i}") for i in range(8)]
        for r in rs: until(lambda: r.state == "password")
        for r in rs: r.give_password("guess")
        until(lambda: all(r.state == "ended" or r.left for r in rs)); time.sleep(1); self.assertLessEqual(s.wrong["127.0.0.1"], 5)
    def test_cannot_skip_password_or_allow(self):
        s = self.sender([self.file("secret name.txt", b"x")], "correct horse")
        l = net.Link(socket.create_connection(("127.0.0.1", s.port)), False); l.say("hello", name="evil"); l.hear()
        l.say("answer", id=s.files[0]["id"], yes=True)
        with self.assertRaises(net.BROKEN): l.hear()
        s2 = self.sender([self.file("b.txt", b"x")]); l = net.Link(socket.create_connection(("127.0.0.1", s2.port)), False)
        l.say("hello", name="evil"); l.hear(); l.say("answer", id=s2.files[0]["id"], yes=True); l.sock.settimeout(1)
        with self.assertRaises(OSError): l.hear()
        l.close()
    def test_short_password_refused(self):
        with self.assertRaises(ValueError): net.Sender("x", "1234567", port=0, find=False)
    def test_fake_sender_without_password_is_caught(self):
        srv = socket.create_server(("127.0.0.1", 0)); out = {}
        def fake():
            l = net.Link(srv.accept()[0], True); l.hear(); l.say("hello", name="Laptop 1", password=True); out["m"] = l.hear(); l.say("right", proof="00"); time.sleep(1)
        threading.Thread(target=fake, daemon=True).start()
        r = self.receiver(None, port=srv.getsockname()[1]); until(lambda: r.state == "password"); r.give_password("my password 1")
        until(lambda: r.state == "ended"); self.assertEqual(r.reason, "fake"); self.assertNotIn("my password 1", str(out["m"]))
    def test_spy_sees_nothing(self):
        data = b"TOP SECRET TEXT " * 5000; s = self.sender([self.file("secretname.txt", data)]); spy = Pipe(s.port); r = self.receiver(s, port=spy.port)
        self.join(s, r); r.answer(r.order[0], True); until(lambda: self.states(r) == ["saved"])
        self.assertGreater(len(spy.seen), len(data)); self.assertNotIn(b"SECRET", spy.seen); self.assertNotIn(b"secretname", spy.seen); self.assertNotIn(b"Laptop", spy.seen)
    def test_changed_bytes_are_refused(self):
        flip = lambda d, n: bytes([d[0] ^ 1]) + d[1:] if n > 5_000_000 else d
        s = self.sender([self.file("a.bin", os.urandom(20_000_000))]); m = Pipe(s.port, flip); r = self.receiver(s, port=m.port); self.join(s, r); r.answer(r.order[0], True)
        until(lambda: r.state == "ended"); self.assertEqual(self.states(r), ["lost"]); self.assertEqual(os.listdir(r.folder), [])
    def test_middle_device_gives_different_numbers(self):
        srv = socket.create_server(("127.0.0.1", 0)); s = self.sender(); got = {}
        def mitm():
            got["a"] = net.Link(srv.accept()[0], True); got["b"] = net.Link(socket.create_connection(("127.0.0.1", s.port)), False)
        t = threading.Thread(target=mitm, daemon=True); t.start(); self.receiver(None, port=srv.getsockname()[1]); t.join(5)
        self.assertNotEqual(got["a"].number, got["b"].number)
    def evil(self, steps):
        srv = socket.create_server(("127.0.0.1", 0))
        def run():
            l = net.Link(srv.accept()[0], True); l.hear(); l.say("hello", name="E", password=False); l.say("allowed"); steps(l)
            try:
                while True: l.hear()
            except net.BROKEN: pass
        threading.Thread(target=run, daemon=True).start(); return self.receiver(None, port=srv.getsockname()[1])
    def test_evil_sender(self):
        def more(l):
            l.say("files", files=[{"id": "1", "name": "..\\..\\x.txt", "size": 3}]); l.hear(); l.say("start", id="1"); l.data(b"12345")
        r = self.evil(more); until(lambda: r.order); self.assertEqual(r.files["1"]["name"], "x.txt"); r.answer("1", True); until(lambda: r.state == "ended")
        self.assertEqual(os.listdir(r.folder), [])
        def unasked(l): l.say("files", files=[{"id": "1", "name": "x", "size": 3}]); l.say("start", id="1"); l.data(b"123"); l.say("end", id="1")
        r = self.evil(unasked); until(lambda: r.state == "ended"); self.assertFalse(os.path.exists(r.folder) and os.listdir(r.folder))
    def test_rubbish_does_not_stop_the_sender(self):
        s = self.sender([self.file("a.txt", b"x")])
        for junk in (b"GET / HTTP/1.1\r\n\r\n" + b"x" * 200, os.urandom(5000), b""):
            c = socket.create_connection(("127.0.0.1", s.port)); c.sendall(junk); c.close()
        r = self.receiver(s); self.join(s, r); r.answer(r.order[0], True); until(lambda: self.states(r) == ["saved"])
    def test_block_button(self):
        s = self.sender(); r = self.receiver(s); p = until(lambda: s.snapshot()["peers"]); s.block(p[0]["id"]); until(lambda: r.state == "ended"); self.assertEqual(r.reason, "blocked")
    def test_names_and_addresses(self):
        for bad, good in {"../../a.txt": "a.txt", "C:\\Windows\\x.dll": "x.dll", "con.txt": "_con.txt", "a.txt:hidden": "a.txt_hidden", "photo\u202egpj.exe": "photogpj.exe", "..": "file", "": "file", "x. . ": "x"}.items(): self.assertEqual(net.safe_name(bad), good)
        self.assertFalse(net.is_local("8.8.8.8")); self.assertTrue(net.is_local("192.168.1.4"))
        r = net.Receiver("x", "8.8.8.8", 80, self.d); until(lambda: r.state == "ended"); self.assertEqual(r.reason, "unreachable")

if __name__ == "__main__": unittest.main()
