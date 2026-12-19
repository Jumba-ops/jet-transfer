# Jet Transfer

Send files between Android phones and Windows laptops on the same Wi-Fi. No account, no cloud, no internet needed.

A fighter jet shows how the transfer is going: it speeds up when the receiver accepts, lands when the file is saved, and crashes when the file is declined.

![Jet Transfer on a phone](docs/phone.png)

![Jet Transfer on a laptop](docs/laptop.png)

## Install

Get the files from the [download page](https://github.com/Jumba-ops/jet-transfer/releases/latest).

### Android (10 or newer)

1. Download **Jet-Transfer.apk** on the phone.
2. Open it.
3. If Android asks, allow your browser to install apps.
4. Tap **Install**.

Xiaomi phones: set the app's battery saver to **No restrictions**, or transfers may stop when the screen is off.

### Windows (10 or 11)

1. Download **Jet-Transfer.exe**.
2. Open it. Nothing gets installed.
3. If Windows Firewall asks, click **Allow**. Without it, others can't connect to you.

Windows may warn about or block the file, because it isn't signed (signing is a paid proof of who made an app). If it is blocked, don't switch off your protection. [Start it with Python](#start-it-with-python) instead.

## Send files

1. Connect both devices to the same Wi-Fi.
2. Open Jet Transfer and tap **Send files**.
3. Choose your files.
4. Type a password (at least 8 characters), or switch **Password** off.
5. Tap **Go live**.
6. Someone wants to join? Check that both screens show the **same 6-digit number**, then tap **Allow**. If the numbers differ, tap **Block**.

Several people can receive at the same time. Each one gets a jet.

## Receive files

1. Open Jet Transfer and tap **Receive files**.
2. Pick the sender from the list.
3. Type the password, if there is one. The sender tells you what it is.
4. Wait until the sender allows you.
5. Check the name, type and size of each file, then tap **Accept** or **Decline**.

### Choose where files are saved

Files go to **Downloads / Jet Transfer** until you choose another folder.

1. Tap **Receive files**.
2. Under **Save files to**, tap **Change** and pick a folder.

The app remembers your choice. You can also change it just before you accept a file. **Use Downloads** goes back to the normal folder.

On Android you can't pick the main Downloads folder itself or the top level of the storage. Pick or create a folder inside them.

## Safety

- Files are encrypted on the way (X25519 and AES-256-GCM). The sender and receiver make new keys for every connection.
- The 6-digit number shows whether someone is sitting in between. **Always compare it**, especially without a password.
- The password is never sent or saved. Five wrong tries block the device until the sender stops sharing.
- Nothing is saved on your device until you accept it.
- The app only connects to addresses inside your own network.
- Others on the same Wi-Fi can see that a sender is live, and its name. They can't see the files.
- No independent expert has checked the security.

## Problems?

| Problem | Try this |
|---|---|
| The sender isn't in the list | Check that both use the same Wi-Fi. Wake the phone and wait a few seconds. |
| Still not there | Type the address shown at the bottom of the sender's screen. |
| "Couldn't reach that device" | Allow Jet Transfer in Windows Firewall on the sender's laptop. |
| It never works on this Wi-Fi | Guest, school and hotel Wi-Fi often keeps devices apart. Use a phone hotspot. |
| "This folder isn't there any more" | The folder was deleted, or its SD card or USB drive was removed. Choose another one. |
| The jets are jerky | Tap **Quality** in the picture until it runs smoothly. |

## Start it with Python

Tested with Python 3.15 on Windows 11. Download the code (**Code → Download ZIP**), unpack it, open a terminal in the `app` folder and run these one at a time:

```powershell
python -m pip install -r requirements.txt
```

```powershell
python main.py
```

## For developers

| Folder | What is in it |
|---|---|
| `app/` | Windows app. `net.py` does the sending and receiving, `ui/` holds the screens and jets |
| `android/` | Android app in Java. It uses the same `ui/` folder |

`app/net.py` and `android/src/jet/transfer/Net.java` follow the same rules. If you change one, change the other.

- **Laptop tests:** in `app`, run `python -m unittest test_net`
- **Windows app:** in `app`, run `pip install pyinstaller`, then `pyinstaller "Jet Transfer.spec"`
- **Android app:** run `python android/build.py` on Windows. It needs Android Studio, Android SDK platform 35 and build-tools 36.0.0. Open Android Studio once first, so that it makes a test key for signing.
- **Phone tests:** run `python android/build.py test`, start a virtual phone, then run `python android/test/test_phone.py` and `python android/test/test_attacks.py`

## Licence

[MIT](LICENSE). Parts made by others are listed in [THIRD-PARTY.txt](app/THIRD-PARTY.txt).
