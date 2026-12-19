"""Builds the Android app with the basic Android tools. Run: python build.py          (add "test" to also build the test tool)"""
import glob, os, shutil, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = os.path.join(HERE, "out")
SDK = os.path.join(os.environ["LOCALAPPDATA"], "Android", "Sdk"); TOOLS = os.path.join(SDK, "build-tools", "36.0.0"); ANDROID = os.path.join(SDK, "platforms", "android-35", "android.jar")
JAVA = r"C:\Program Files\Android\Android Studio\jbr\bin"; LIBS = glob.glob(os.path.join(HERE, "libs", "*.jar"))
def run(*a): subprocess.run([str(x) for x in a], check=True)
def java(*a): run(os.path.join(JAVA, "java.exe"), *a)
def compile(name, sources, rules):
    classes = os.path.join(OUT, name + "-classes"); dex = os.path.join(OUT, name + "-dex")
    for d in (classes, dex): shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
    run(os.path.join(JAVA, "javac.exe"), "-nowarn", "--release", "17", "-encoding", "UTF-8", "-cp", os.pathsep.join([ANDROID] + LIBS), "-d", classes, *sources)
    jar = os.path.join(OUT, name + ".jar"); run(os.path.join(JAVA, "jar.exe"), "cf", jar, "-C", classes, ".")
    java("-cp", os.path.join(TOOLS, "lib", "d8.jar"), "com.android.tools.r8.R8", "--release", "--min-api", "29", "--lib", ANDROID, "--pg-conf", rules, "--output", dex, jar, *LIBS)
    return dex
os.makedirs(OUT, exist_ok=True); SRC = glob.glob(os.path.join(HERE, "src", "jet", "transfer", "*.java"))
if "test" in sys.argv:
    compile("test", [os.path.join(HERE, "src", "jet", "transfer", "Net.java"), os.path.join(HERE, "test", "Cli.java")], os.path.join(HERE, "test", "rules.txt")); sys.exit()

# The app. "debug" lets the screens be inspected for testing; leave it out for your phone
debug = "debug" in sys.argv; name = "Jet Transfer" + (" test" if debug else "")
res, base, apk = os.path.join(OUT, "res.zip"), os.path.join(OUT, "base.apk"), os.path.join(OUT, name + ".apk"); gen = os.path.join(OUT, "gen"); auto = os.path.join(OUT, "auto-rules.txt")
run(os.path.join(TOOLS, "aapt2.exe"), "compile", "--dir", os.path.join(HERE, "res"), "-o", res)
run(os.path.join(TOOLS, "aapt2.exe"), "link", "-o", base, "-I", ANDROID, "--manifest", os.path.join(HERE, "AndroidManifest.xml"), "-A", os.path.join(HERE, "..", "app", "ui"), "--java", gen, "--proguard", auto,
    "--min-sdk-version", "29", "--target-sdk-version", "35", "--version-code", "1", "--version-name", "1.0", *(["--debug-mode"] if debug else []), res)
with open(os.path.join(HERE, "rules.txt"), encoding="utf-8") as a, open(auto, "a", encoding="utf-8") as b: b.write(a.read())
dex = compile("app", SRC + [os.path.join(gen, "jet", "transfer", "R.java")], auto)
import zipfile
with zipfile.ZipFile(base, "a", zipfile.ZIP_DEFLATED) as z:
    for f in glob.glob(os.path.join(dex, "*.dex")): z.write(f, os.path.basename(f))
    z.write(os.path.join(HERE, "..", "app", "THIRD-PARTY.txt"), "assets/THIRD-PARTY.txt")
run(os.path.join(TOOLS, "zipalign.exe"), "-f", "-p", "4", base, apk)
KEY = os.path.join(os.path.expanduser("~"), ".android", "debug.keystore")      # this computer's own test key; its password is the same on every computer
java("-jar", os.path.join(TOOLS, "lib", "apksigner.jar"), "sign", "--ks", KEY, "--ks-pass", "pass:android", apk)
print(apk, round(os.path.getsize(apk) / 1e6, 1), "MB")
