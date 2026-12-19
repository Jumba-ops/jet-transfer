"""Jet Transfer: the app window. The sending and receiving itself is in net.py."""
import ctypes
import json
import os
import secrets
import socket
import sys
import threading
import uuid
from ctypes import wintypes

import net

APP = "Jet Transfer"
HERE = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
SETTINGS = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), APP, "settings.json")


def downloads():
    """The user's real Downloads folder, even if it was moved."""
    try:
        path = ctypes.c_wchar_p()
        folder = (ctypes.c_byte * 16).from_buffer_copy(uuid.UUID("374DE290-123F-4565-9164-39C4925E467B").bytes_le)
        if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(folder), 0, None, ctypes.byref(path)) == 0:
            found = path.value
            ctypes.windll.ole32.CoTaskMemFree(path)
            return found
    except (OSError, AttributeError):
        pass
    return os.path.join(os.path.expanduser("~"), "Downloads")


class Api:
    """Everything the window may ask for. Names that start with _ are not reachable from the window."""

    def __init__(self):
        self._window = None
        self._lock = threading.RLock()
        self._paths = []
        self._sender = self._finder = self._receiver = None
        self._default = os.path.join(downloads(), APP)
        self._gone, self._problem = False, ""      # about the folder for received files
        self._settings = {"name": net.clean_text(socket.gethostname()), "password_on": True, "folder": ""}      # no folder: the default one
        try:
            with open(SETTINGS, encoding="utf-8") as f:
                saved = json.load(f)
            self._settings["name"] = net.clean_text(saved["name"]) or self._settings["name"]
            self._settings["password_on"] = saved["password_on"] is not False
            self._settings["folder"] = str(saved.get("folder") or "")
        except (OSError, ValueError, KeyError, TypeError):
            pass

    # --- settings (the password is never saved) ---
    def settings(self):
        return {"name": self._settings["name"], "password_on": self._settings["password_on"], "min_password": net.MIN_PASSWORD}

    def save(self, name, password_on):
        self._settings.update(name=net.clean_text(name) or self._settings["name"], password_on=bool(password_on))
        self._write_settings()

    def _write_settings(self):
        try:
            os.makedirs(os.path.dirname(SETTINGS), exist_ok=True)
            with open(SETTINGS, "w", encoding="utf-8") as f:
                json.dump(self._settings, f)
        except OSError:
            pass

    # --- send ---
    def _ask_files(self):
        import webview
        return list(self._window.create_file_dialog(webview.FileDialog.OPEN, allow_multiple=True) or [])

    def pick_files(self):
        chosen = self._ask_files()
        with self._lock:
            if self._sender:
                self._sender.add(chosen)
            else:
                self._paths += [p for p in chosen if p not in self._paths]
                self._paths = self._paths[:net.MAX_FILES]

    def remove_file(self, number):
        with self._lock:
            if 0 <= number < len(self._paths):
                self._paths.pop(number)

    def go_live(self, password):
        """password is None when the switch is off. Returns an error text or an empty one."""
        with self._lock:
            if self._sender:
                return ""
            if password is not None and len(password) < net.MIN_PASSWORD:
                return f"The password needs at least {net.MIN_PASSWORD} characters."
            paths = [p for p in self._paths if os.path.isfile(p)]
            if not paths:
                return "Add at least one file first."
            try:
                self._sender = net.Sender(self._settings["name"], password, paths)
            except OSError:
                return "Windows didn't let the app use the network. Try again."
            return ""

    def allow(self, peer):
        if self._sender:
            self._sender.allow(peer)

    def block(self, peer):
        if self._sender:
            self._sender.block(peer)

    # --- where received files go ---
    def _folder(self):
        return self._settings["folder"] or self._default

    def _check_folder(self):
        """A folder you chose is never created again or replaced by another one: you are told instead."""
        self._gone = bool(self._settings["folder"]) and not os.path.isdir(self._settings["folder"])
        return not self._gone

    def _ask_folder(self):
        import webview
        here = self._folder()
        chosen = self._window.create_file_dialog(webview.FileDialog.FOLDER, directory=here if os.path.isdir(here) else "")
        return chosen[0] if chosen else ""

    def pick_folder(self):
        chosen = self._ask_folder()
        if not chosen:
            return
        test = os.path.join(chosen, f"{secrets.token_hex(6)}.part")
        try:
            with open(test, "xb"):
                pass
            os.remove(test)
        except OSError:
            self._problem = f"The app isn't allowed to save in {chosen}. Choose another folder."
            return
        self._use_folder(os.path.normpath(chosen))

    def default_folder(self):
        self._use_folder("")

    def _use_folder(self, folder):
        with self._lock:
            self._settings["folder"] = folder
            self._problem = ""
            self._check_folder()
            self._write_settings()
            if self._receiver:
                self._receiver.save_to(self._folder(), not folder)

    # --- receive ---
    def look(self):
        self._check_folder()
        with self._lock:
            if not self._finder:
                self._finder = net.Finder()

    def join(self, sender_id):
        with self._lock:
            card = next((s for s in self._finder.snapshot() if s["id"] == sender_id), None) if self._finder else None
            if card:
                self._join(card["ip"], card["port"])

    def join_address(self, text):
        ip, _, port = str(text).strip().partition(":")
        if not net.is_local(ip) or not (port or "1").isdigit() or not 0 < int(port or net.FILE_PORT) < 65536:
            return "Type the address exactly as the sender's screen shows it, for example 192.168.1.20"
        with self._lock:
            self._join(ip, int(port or net.FILE_PORT))
        return ""

    def _join(self, ip, port):
        if self._receiver:
            self._receiver.leave()
        self._receiver = net.Receiver(self._settings["name"], ip, port, self._folder(), not self._settings["folder"])

    def password(self, text):
        if self._receiver:
            self._receiver.give_password(str(text))

    def answer(self, files, yes):
        if yes and not self._check_folder():
            return
        if self._receiver:
            for f in files:
                self._receiver.answer(f, bool(yes))

    def cancel(self, file):
        if self._receiver:
            self._receiver.cancel(file)

    def leave(self):
        with self._lock:
            if self._receiver:
                self._receiver.leave()
            self._receiver = None

    def open_folder(self):
        """Opens the folder of the newest file."""
        r = self._receiver
        done = [f["folder"] for f in r.snapshot()["files"] if "folder" in f] if r else []
        folder = done[-1] if done else self._folder()
        if os.path.isdir(folder):
            os.startfile(folder)
        else:
            self._problem = f"{folder} is not there any more."

    # --- both ---
    def home(self):
        """Stops everything and goes back to the first screen."""
        with self._lock:
            for part in (self._sender, self._finder):
                if part:
                    part.stop()
            self.leave()
            self._sender = self._finder = None
            self._paths = []

    def state(self):
        s, f, r = self._sender, self._finder, self._receiver
        return {
            "files": [{"name": os.path.basename(p), "size": os.path.getsize(p) if os.path.isfile(p) else 0} for p in list(self._paths)],
            "live": s.snapshot() if s else None,
            "found": f.snapshot() if f else [],
            "joined": r.snapshot() if r else None,
            "folder": {"name": self._folder(), "chosen": bool(self._settings["folder"]), "gone": self._gone, "problem": self._problem},
        }


def main():
    import webview
    api = Api()
    api._window = webview.create_window(APP, os.path.join(HERE, "ui", "index.html"), js_api=api, width=1180, height=760, min_size=(760, 560))
    api._window.events.closed += api.home
    webview.start(http_server=False)


if __name__ == "__main__":
    main()
