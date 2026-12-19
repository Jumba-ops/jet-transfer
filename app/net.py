"""Sending and receiving files between two devices on the same Wi-Fi.

How a connection works:
1. Both sides make a fresh secret key (X25519) and agree on an encryption key.
2. Both screens show the same 6-digit number. A device in the middle would cause different numbers.
3. If the password is on, each side proves it knows the password. The password itself is never sent.
4. The sender taps Allow or Block. Only then are file names shown.
5. The receiver accepts or declines each file. Everything is encrypted with AES-256-GCM.
"""
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import shutil
import socket
import struct
import threading
import time
import unicodedata

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

MAGIC = b"JETX1"
FIND_PORT = 48765          # UDP: "is there a sender here?"
FILE_PORT = 48766          # TCP: the encrypted connection
CHUNK = 256 * 1024
MAX_FRAME = 1024 * 1024
MAX_FILES = 500
MAX_TRIES = 5
MIN_PASSWORD = 8
PING_EVERY = 5
DEAD_AFTER = 20            # seconds without a sign of life
PASSWORD_TIME = 180        # seconds to type the password
MAX_PEERS = 24
MAX_PEERS_PER_DEVICE = 8
CONTROL, DATA = 0, 1


class Refused(Exception):
    """The other side broke the rules or the connection can't be trusted."""


# ---------- Small helpers ----------
def clean_text(text, limit=40):
    """Removes hidden characters, for example ones that make 'exe.gpj' read as 'jpg.exe'."""
    text = "".join(c for c in str(text) if unicodedata.category(c)[0] != "C")
    return " ".join(text.split())[:limit]


def safe_name(name):
    """Turns a name from another device into a plain file name that can't leave the folder."""
    name = clean_text(str(name).replace("\\", "/").split("/")[-1], 255)
    name = "".join("_" if c in '<>:"|?*' else c for c in name).strip(" .")
    stem, ext = os.path.splitext(name)
    ext = ext[:20]
    stem = stem[:150].rstrip(" .") or "file"
    devices = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"} | {f"{d}{n}" for d in ("COM", "LPT") for n in "0123456789¹²³"}
    if stem.split(".")[0].strip().upper() in devices:
        stem = "_" + stem
    return stem + ext


def is_local(ip):
    try:
        a = ipaddress.ip_address(ip)
        return a.is_private or a.is_loopback or a.is_link_local
    except ValueError:
        return False


def my_addresses():
    found = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.add(info[4][0])
    except OSError:
        pass
    return sorted(ip for ip in found if is_local(ip) and not ip.startswith("127."))


def main_address():
    """The address other devices on the Wi-Fi would use. Nothing is sent by this check."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        if is_local(ip) and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        s.close()
    every = my_addresses()
    return every[0] if every else "127.0.0.1"


def password_key(password, salt):
    text = unicodedata.normalize("NFC", password).encode()
    return hashlib.scrypt(text, salt=salt, n=2 ** 15, r=8, p=1, maxmem=64 * 1024 * 1024, dklen=32)


def proof(key, who, salt):
    return hmac.new(key, who + salt, hashlib.sha256).hexdigest()


# ---------- Encrypted connection ----------
class Link:
    def __init__(self, sock, is_sender):
        self.sock = sock
        self.lock = threading.Lock()
        self.closed = threading.Event()
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        sock.settimeout(10)
        me = X25519PrivateKey.generate()
        my_key, my_nonce = me.public_key().public_bytes_raw(), secrets.token_bytes(32)
        if is_sender:
            first = self._read(len(MAGIC) + 32)
            if first[:len(MAGIC)] != MAGIC:
                raise Refused("not our app")
            promise = first[len(MAGIC):]
            sock.sendall(MAGIC + my_key + my_nonce)
            reply = self._read(64)
            if not hmac.compare_digest(hashlib.sha256(b"promise" + reply).digest(), promise):
                raise Refused("broken promise")
            their_key, story = reply[:32], promise + my_key + my_nonce + reply
        else:
            # The receiver promises its key before seeing the sender's key, so nobody can try
            # many keys until the 6-digit numbers happen to match.
            promise = hashlib.sha256(b"promise" + my_key + my_nonce).digest()
            sock.sendall(MAGIC + promise)
            reply = self._read(len(MAGIC) + 64)
            if reply[:len(MAGIC)] != MAGIC:
                raise Refused("not our app")
            their_key, story = reply[len(MAGIC):len(MAGIC) + 32], promise + reply[len(MAGIC):] + my_key + my_nonce
            sock.sendall(my_key + my_nonce)
        self.id = hashlib.sha256(b"jet-transfer 1" + story).digest()
        shared = me.exchange(X25519PublicKey.from_public_bytes(their_key))
        keys = HKDF(hashes.SHA256(), 64, self.id, b"jet-transfer keys").derive(shared)
        number = int.from_bytes(hashlib.sha256(b"number" + self.id).digest()[:8], "big") % 1000000
        self.number = f"{number // 1000:03d} {number % 1000:03d}"
        down, up = AESGCM(keys[:32]), AESGCM(keys[32:])
        self.out, self.into = (down, up) if is_sender else (up, down)
        self.sent = self.got = 0
        sock.settimeout(DEAD_AFTER)
        threading.Thread(target=self._ping, daemon=True).start()

    def _read(self, n):
        data = bytearray(n)
        view, at = memoryview(data), 0
        while at < n:
            k = self.sock.recv_into(view[at:])
            if not k:
                raise ConnectionError("closed")
            at += k
        return bytes(data)

    def _send(self, kind, payload):
        with self.lock:
            box = self.out.encrypt(self.sent.to_bytes(12, "big"), bytes([kind]) + payload, None)
            self.sent += 1
            self.sock.sendall(struct.pack(">I", len(box)) + box)

    def say(self, t, **more):
        self._send(CONTROL, json.dumps({"t": t, **more}).encode())

    def data(self, payload):
        self._send(DATA, payload)

    def hear(self):
        """Next message: a dict, or bytes for a piece of a file. Pings are skipped."""
        while True:
            size = struct.unpack(">I", self._read(4))[0]
            if not 17 <= size <= MAX_FRAME:
                raise Refused("bad size")
            plain = self.into.decrypt(self.got.to_bytes(12, "big"), self._read(size), None)
            self.got += 1
            if plain[0] == DATA:
                return plain[1:]
            message = json.loads(plain[1:])
            if not isinstance(message, dict):
                raise Refused("bad message")
            if message.get("t") != "ping":
                return message

    def _ping(self):
        while not self.closed.wait(PING_EVERY):
            try:
                self.say("ping")
            except OSError:
                return

    def close(self):
        self.closed.set()
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.sock.close()


BROKEN = (OSError, Refused, InvalidTag, ValueError, KeyError, TypeError, AttributeError, RecursionError)


# ---------- Sender ----------
class Peer:
    """One receiver, as the sender sees it."""

    def __init__(self, ip):
        self.id = secrets.token_hex(8)
        self.ip = ip
        self.name = ""
        self.link = None
        self.state = "joining"     # joining, ask, allowed, gone
        self.files = {}            # file id -> {"state", "done"}
        self.queue = []
        self.wake = threading.Condition()


class Sender:
    def __init__(self, name, password=None, paths=(), port=FILE_PORT, find=True):
        if password is not None and len(password) < MIN_PASSWORD:
            raise ValueError("password too short")
        self.name = clean_text(name) or "Sender"
        self.password = password
        self.id = secrets.token_hex(8)
        self.files = []
        self.peers = []
        self.wrong = {}            # address -> wrong passwords
        self.blocked = set()
        self.lock = threading.RLock()
        self.over = threading.Event()
        self.add(paths)
        self.server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.server.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            self.server.bind(("0.0.0.0", port))
        except OSError:
            self.server.bind(("0.0.0.0", 0))
        self.server.listen(16)
        self.port = self.server.getsockname()[1]
        threading.Thread(target=self._welcome, daemon=True).start()
        self.finder = None
        if find:
            try:
                self.finder = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                self.finder.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                self.finder.bind(("0.0.0.0", FIND_PORT))
                threading.Thread(target=self._answer_finders, daemon=True).start()
            except OSError:
                self.finder = None      # can still be reached by typing the address

    # --- called by the window ---
    def add(self, paths):
        new = []
        with self.lock:
            for path in paths:
                path = os.path.abspath(path)
                if len(self.files) >= MAX_FILES or not os.path.isfile(path) or any(f["path"] == path for f in self.files):
                    continue
                f = {"id": secrets.token_hex(8), "path": path, "name": os.path.basename(path), "size": os.path.getsize(path)}
                self.files.append(f)
                new.append(f)
            ready = [p for p in self.peers if p.state == "allowed"]
        for p in ready:
            self._offer(p, new)

    def allow(self, peer_id):
        with self.lock:
            p = self._find(peer_id)
            if not p or p.state != "ask":
                return
            p.state = "allowed"
            files = list(self.files)
        try:
            p.link.say("allowed")
        except OSError:
            return
        self._offer(p, files)
        threading.Thread(target=self._work, args=(p,), daemon=True).start()

    def block(self, peer_id):
        with self.lock:
            p = self._find(peer_id)
            if not p:
                return
            self.blocked.add(p.ip)
            same = [q for q in self.peers if q.ip == p.ip and q.state != "gone"]
        for q in same:
            self._drop(q, "blocked")

    def stop(self):
        self.over.set()
        self.server.close()
        if self.finder:
            self.finder.close()
        with self.lock:
            peers = list(self.peers)
        for p in peers:
            self._drop(p, "ended")

    def snapshot(self):
        with self.lock:
            return {
                "name": self.name, "address": main_address() + ("" if self.port == FILE_PORT else f":{self.port}"),
                "password": self.password is not None, "findable": self.finder is not None,
                "files": [{"id": f["id"], "name": f["name"], "size": f["size"]} for f in self.files],
                "peers": [{"id": p.id, "name": p.name, "state": p.state, "number": p.link.number,
                           "files": [{"id": i, **f} for i, f in p.files.items()]}
                          for p in self.peers if p.state in ("ask", "allowed") or p.files],
            }

    # --- inside ---
    def _find(self, peer_id):
        return next((p for p in self.peers if p.id == peer_id), None)

    def _drop(self, p, why):
        if p.link and p.state != "gone":
            # Say why, but never let a stuck device hold up the window
            def bye():
                try:
                    p.link.sock.settimeout(2)
                    p.link.say(why)
                except OSError:
                    pass
                p.link.close()
            threading.Thread(target=bye, daemon=True).start()
        self._gone(p)

    def _gone(self, p):
        with self.lock:
            p.state = "gone"
            for f in p.files.values():
                if f["state"] in ("asked", "queued", "sending"):
                    f["state"] = "lost"
        with p.wake:
            p.wake.notify_all()

    def _offer(self, p, files):
        if not files:
            return
        with self.lock:
            for f in files:
                p.files[f["id"]] = {"state": "asked", "done": 0}
        try:
            p.link.say("files", files=[{k: f[k] for k in ("id", "name", "size")} for f in files])
        except OSError:
            pass

    def _answer_finders(self):
        while not self.over.is_set():
            try:
                text, who = self.finder.recvfrom(64)
                if text == MAGIC + b"?" and is_local(who[0]) and who[0] not in self.blocked:
                    card = {"id": self.id, "name": self.name, "port": self.port, "password": self.password is not None}
                    self.finder.sendto(MAGIC + b"!" + json.dumps(card).encode(), who)
            except OSError:
                if self.over.is_set():
                    return
                time.sleep(0.05)

    def _welcome(self):
        while not self.over.is_set():
            try:
                sock, (ip, _) = self.server.accept()
            except OSError:
                if self.over.is_set():
                    return
                time.sleep(0.05)
                continue
            with self.lock:
                here = [p for p in self.peers if p.state != "gone"]
                full = len(here) >= MAX_PEERS or sum(p.ip == ip for p in here) >= MAX_PEERS_PER_DEVICE
                if full or not is_local(ip) or ip in self.blocked:
                    sock.close()
                    continue
                self.peers = [p for p in self.peers if p.state != "gone" or p.files]
                p = Peer(ip)
                self.peers.append(p)
            threading.Thread(target=self._serve, args=(p, sock), daemon=True).start()

    def _serve(self, p, sock):
        link = None
        try:
            link = Link(sock, True)
            p.link = link
            hello = link.hear()
            if hello.get("t") != "hello":
                raise Refused("no hello")
            p.name = clean_text(hello.get("name", "")) or "No name"
            link.say("hello", name=self.name, password=self.password is not None)
            if self.password is not None and not self._check_password(p):
                return
            with self.lock:
                if p.state != "joining" or p.ip in self.blocked:
                    return
                p.state = "ask"
            while True:
                self._listen(p, link.hear())
        except BROKEN:
            pass
        finally:
            self._gone(p)
            if link:
                # Give a last message (such as "blocked") a moment to arrive
                time.sleep(0.3)
                link.close()
            else:
                sock.close()

    def _check_password(self, p):
        late = threading.Timer(PASSWORD_TIME, p.link.close)
        late.daemon = True
        late.start()
        try:
            while True:
                m = p.link.hear()
                if m.get("t") != "password":
                    raise Refused("password expected")
                with self.lock:        # one check at a time, so many connections can't win extra tries
                    if p.ip in self.blocked or self.over.is_set():
                        p.link.say("blocked")
                        return False
                    key = password_key(self.password, p.link.id)
                    right = hmac.compare_digest(str(m.get("proof", "")).encode(), proof(key, b"receiver", p.link.id).encode())
                    if right:
                        self.wrong.pop(p.ip, None)
                        p.link.say("right", proof=proof(key, b"sender", p.link.id))
                        return True
                    self.wrong[p.ip] = self.wrong.get(p.ip, 0) + 1
                    left = MAX_TRIES - self.wrong[p.ip]
                    if left <= 0:
                        self.blocked.add(p.ip)
                p.link.say("wrong" if left > 0 else "blocked", left=left)
                if left <= 0:
                    return False
        finally:
            late.cancel()

    def _listen(self, p, m):
        if not isinstance(m, dict):
            raise Refused("unexpected data")
        with self.lock:
            f = p.files.get(m.get("id"))
            if p.state != "allowed" or not f:
                return
            t, size = m.get("t"), next(x["size"] for x in self.files if x["id"] == m["id"])
            if t == "answer" and f["state"] == "asked":
                f["state"] = "queued" if m.get("yes") is True else "declined"
                if f["state"] == "queued":
                    with p.wake:
                        p.queue.append(m["id"])
                        p.wake.notify_all()
            elif t == "stop" and f["state"] in ("queued", "sending"):
                f["state"] = "stopped"
            elif t == "progress" and f["state"] == "sending":
                f["done"] = max(f["done"], min(size, int(m["done"])))
            elif t == "saved" and f["state"] == "sending":
                f["state"], f["done"] = "saved", size
            elif t == "failed" and f["state"] in ("queued", "sending"):
                f["state"] = "failed"

    def _work(self, p):
        """Sends the accepted files to one receiver, one after the other."""
        while True:
            with p.wake:
                while not p.queue and p.state == "allowed":
                    p.wake.wait(1)
                if p.state != "allowed":
                    return
                file_id = p.queue.pop(0)
            with self.lock:
                f, state = next(x for x in self.files if x["id"] == file_id), p.files[file_id]
                if state["state"] != "queued":
                    continue
                state["state"] = "sending"
            try:
                try:
                    source = open(f["path"], "rb")
                except OSError:
                    self._cannot(p, file_id, state)
                    continue
                with source:
                    p.link.say("start", id=file_id)
                    left = f["size"]
                    while left and state["state"] == "sending":
                        try:
                            piece = source.read(min(CHUNK, left))
                        except OSError:
                            piece = b""
                        if not piece:        # the file got shorter or can't be read any more
                            break
                        p.link.data(piece)
                        left -= len(piece)
                if p.state != "allowed":
                    return
                if state["state"] != "sending":
                    p.link.say("cut", id=file_id)
                elif left:
                    self._cannot(p, file_id, state)
                else:
                    p.link.say("end", id=file_id)
            except OSError:
                p.link.close()
                return

    def _cannot(self, p, file_id, state):
        with self.lock:
            state["state"] = "failed"
        p.link.say("cut", id=file_id)


# ---------- Finding senders ----------
class Finder:
    """Asks the Wi-Fi every 1.5 seconds which senders are live."""

    def __init__(self):
        self.seen = {}
        self.over = threading.Event()
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while not self.over.is_set():
            socks = []
            for ip in my_addresses() + ["127.0.0.1"]:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                try:
                    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                    s.bind((ip, 0))
                    s.setblocking(False)
                    s.sendto(MAGIC + b"?", ("127.0.0.1" if ip == "127.0.0.1" else "255.255.255.255", FIND_PORT))
                    socks.append(s)
                except OSError:
                    s.close()
            end = time.monotonic() + 1.5
            while time.monotonic() < end and not self.over.is_set():
                for s in socks:
                    for _ in range(50):
                        try:
                            text, who = s.recvfrom(1024)
                        except OSError:
                            break
                        self._note(text, who[0])
                time.sleep(0.05)
            for s in socks:
                s.close()

    def _note(self, text, ip):
        if not text.startswith(MAGIC + b"!") or not is_local(ip):
            return
        try:
            card = json.loads(text[len(MAGIC) + 1:])
            key, port = str(card["id"])[:32], int(card["port"])
            if not 0 < port < 65536:
                return
            old = self.seen.get(key)
            if old and old["ip"] != ip and ip.startswith("127.") and time.monotonic() - old["time"] < 5:
                return
            if old or len(self.seen) < 50:
                self.seen[key] = {"id": key, "name": clean_text(card["name"]) or "No name", "ip": ip, "port": port,
                                  "password": bool(card["password"]), "time": time.monotonic()}
        except BROKEN:
            pass

    def snapshot(self):
        now = time.monotonic()
        for key, s in list(self.seen.items()):
            if now - s["time"] > 5:
                self.seen.pop(key, None)
        return sorted(({k: v for k, v in s.items() if k != "time"} for s in list(self.seen.values())), key=lambda s: (s["name"], s["id"]))

    def stop(self):
        self.over.set()


# ---------- Receiver ----------
class Receiver:
    def __init__(self, name, ip, port, folder, make=True):
        self.name = clean_text(name) or "Receiver"
        self.folder, self.make = folder, make      # make: create the folder if it is missing
        self.ip, self.port = ip, port
        self.state = "connecting"   # connecting, password, checking, waiting, joined, ended
        self.reason = ""            # why it ended
        self.left = None            # password tries left after a wrong one
        self.sender = ""
        self.number = ""
        self.files = {}
        self.order = []
        self.link = None
        self.key = None
        self.part = None            # the file being written now
        self.lock = threading.RLock()
        threading.Thread(target=self._run, daemon=True).start()

    # --- called by the window ---
    def save_to(self, folder, make):
        """Files that start after this go to the new folder."""
        with self.lock:
            self.folder, self.make = folder, make

    def give_password(self, password):
        with self.lock:
            if self.state != "password":
                return
            self.state = "checking"

        def check():
            try:
                self.key = password_key(password, self.link.id)
                self.link.say("password", proof=proof(self.key, b"receiver", self.link.id))
            except OSError:
                self.link.close()
        threading.Thread(target=check, daemon=True).start()

    def answer(self, file_id, yes):
        with self.lock:
            f = self.files.get(file_id)
            if self.state != "joined" or not f or f["state"] != "asked":
                return
            f["state"] = "queued" if yes else "declined"
        self._say("answer", id=file_id, yes=bool(yes))

    def cancel(self, file_id):
        with self.lock:
            f = self.files.get(file_id)
            if not f or f["state"] not in ("queued", "sending"):
                return
            f["state"] = "stopped"
        self._say("stop", id=file_id)

    def leave(self):
        self._end("left")
        if self.link:
            self.link.close()

    def snapshot(self):
        with self.lock:
            return {"state": self.state, "reason": self.reason, "left": self.left, "sender": self.sender, "number": self.number,
                    "files": [dict(self.files[i]) for i in self.order]}

    # --- inside ---
    def _say(self, t, **more):
        try:
            self.link.say(t, **more)
        except OSError:
            self.link.close()

    def _end(self, reason):
        with self.lock:
            if self.state == "ended":
                return
            self.state, self.reason = "ended", reason
            for f in self.files.values():
                if f["state"] in ("asked", "queued", "sending"):
                    f["state"] = "lost"

    def _run(self):
        try:
            if not is_local(self.ip):
                raise Refused("not on this network")
            sock = socket.create_connection((self.ip, self.port), timeout=6)
        except (OSError, Refused):
            return self._end("unreachable")
        try:
            self.link = Link(sock, False)
        except BROKEN:
            sock.close()
            return self._end("refused")
        reason = "lost"
        try:
            if self.state == "ended":
                return
            self.link.say("hello", name=self.name)
            m = self.link.hear()
            if m.get("t") != "hello":
                raise Refused("no hello")
            with self.lock:
                self.sender, self.number = clean_text(m.get("name", "")) or "No name", self.link.number
                if self.state == "connecting":
                    self.state = "password" if m.get("password") is True else "waiting"
            while self.state != "ended":
                m = self.link.hear()
                if isinstance(m, bytes):
                    self._write(m)
                elif m.get("t") in ("blocked", "ended"):
                    reason = m["t"]
                    break
                else:
                    self._listen(m)
        except Refused as e:
            reason = "fake" if str(e) == "fake" else "lost"
        except BROKEN:
            pass
        finally:
            self._end(reason)
            self._throw_away()
            self.link.close()

    def _listen(self, m):
        t = m.get("t")
        if t == "wrong" and self.state == "checking":
            with self.lock:
                self.state, self.left = "password", int(m["left"])
        elif t == "right" and self.state == "checking":
            # The sender must prove it knows the password too
            if not hmac.compare_digest(str(m.get("proof", "")).encode(), proof(self.key, b"sender", self.link.id).encode()):
                raise Refused("fake")
            with self.lock:
                self.state = "waiting"
        elif t == "allowed" and self.state == "waiting":
            with self.lock:
                self.state = "joined"
        elif t == "files" and self.state == "joined":
            with self.lock:
                for f in m["files"]:
                    i, size = str(f["id"])[:32], int(f["size"])
                    if size < 0 or i in self.files or len(self.files) >= MAX_FILES:
                        raise Refused("bad file")
                    self.files[i] = {"id": i, "name": safe_name(f["name"]), "size": size, "state": "asked", "done": 0}
                    self.order.append(i)
        elif t == "start":
            self._start(m["id"])
        elif t == "end":
            self._finish(m["id"])
        elif t == "cut":
            self._throw_away()
            with self.lock:
                f = self.files.get(m["id"])
                if f and f["state"] in ("queued", "sending"):
                    f["state"] = "failed"

    def _start(self, i):
        with self.lock:
            f = self.files.get(i)
            if self.part or not f or f["state"] not in ("queued", "stopped"):
                raise Refused("file was not accepted")
            if f["state"] == "stopped":
                return
            f["state"] = "sending"
            folder, make = self.folder, self.make
        try:
            if make:
                os.makedirs(folder, exist_ok=True)
            if shutil.disk_usage(folder).free < f["size"] + 50 * 1024 * 1024:
                raise OSError("disk full")
            path = os.path.join(folder, f"{secrets.token_hex(6)}.part")
            self.part = {"f": f, "path": path, "folder": folder, "file": open(path, "xb"), "told": 0}
        except OSError:
            self._fail(f)

    def _fail(self, f):
        self._throw_away()
        with self.lock:
            f["state"] = "failed"
        self._say("failed", id=f["id"])

    def _write(self, piece):
        if not self.part:
            return                # a file we stopped: the rest is ignored until the sender notices
        f = self.part["f"]
        if f["state"] != "sending":
            return self._throw_away()
        if f["done"] + len(piece) > f["size"]:
            raise Refused("more data than promised")
        try:
            self.part["file"].write(piece)
        except OSError:
            return self._fail(f)
        with self.lock:
            f["done"] += len(piece)
        if time.monotonic() - self.part["told"] > 0.1:
            self.part["told"] = time.monotonic()
            self._say("progress", id=f["id"], done=f["done"])

    def _finish(self, i):
        part = self.part
        if not part or part["f"]["id"] != i:
            return
        f = part["f"]
        if f["state"] != "sending":
            return self._throw_away()
        if f["done"] != f["size"]:
            raise Refused("file is not complete")
        try:
            part["file"].close()
            try:                  # same mark a browser sets, so Windows warns before opening risky files
                with open(part["path"] + ":Zone.Identifier", "w") as z:
                    z.write("[ZoneTransfer]\nZoneId=3\n")
            except OSError:
                pass
            stem, ext = os.path.splitext(f["name"])
            for n in range(10000):
                name = f["name"] if n == 0 else f"{stem} ({n}){ext}"
                try:
                    os.rename(part["path"], os.path.join(part["folder"], name))      # never replaces an existing file
                    break
                except FileExistsError:
                    continue
            else:
                raise OSError("no free name")
        except OSError:
            return self._fail(f)
        self.part = None
        with self.lock:
            f["state"], f["saved_as"], f["folder"] = "saved", name, part["folder"]
        self._say("saved", id=i)

    def _throw_away(self):
        part, self.part = self.part, None
        if part:
            try:
                part["file"].close()
                os.remove(part["path"])
            except OSError:
                pass
