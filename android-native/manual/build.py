#!/usr/bin/env python3
"""手动构建流水线（Gradle daemon 的 TCP 通信被沙箱拦截，改走 aapt2+kotlinc+d8+apksigner）"""
import os, re, shutil, subprocess, sys, zipfile, xml.etree.ElementTree as ET

ROOT = os.path.expanduser("~/workspace/zhixue-planet/android-native")
MANUAL = os.path.join(ROOT, "manual")
DEPS = os.path.join(MANUAL, "deps")
WORK = os.path.join(MANUAL, "work")
TOOLS = os.path.expanduser("~/workspace/tools")
SDK = os.path.join(TOOLS, "android-sdk")
BT = os.path.join(SDK, "build-tools", "34.0.0")
ANDROID_JAR = os.path.join(SDK, "platforms", "android-34", "android.jar")
JAVA = os.path.join(TOOLS, "jdk17", "bin", "java")
JAVAC = os.path.join(TOOLS, "jdk17", "bin", "javac")
KOTLINC = os.path.join(TOOLS, "kotlinc", "bin", "kotlinc")
_gradle = open(os.path.join(ROOT, "app/build.gradle")).read()
VERSION_CODE = re.search(r"versionCode\s+(\d+)", _gradle).group(1)
VERSION_NAME = re.search(r"versionName\s+'([^']+)'", _gradle).group(1)
print(f"version {VERSION_NAME} ({VERSION_CODE})")
ENV = dict(os.environ, JAVA_HOME=os.path.join(TOOLS, "jdk17"), PATH=os.path.join(TOOLS, "jdk17", "bin") + ":" + os.environ.get("PATH", ""))

def run(cmd, **kw):
    print("+", " ".join(cmd)[:220], flush=True)
    r = subprocess.run(cmd, env=ENV, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        print(r.stdout[-4000:]); print(r.stderr[-4000:], file=sys.stderr)
        raise SystemExit(f"FAILED rc={r.returncode}: {cmd[0]}")
    return r

# 依赖清单：从 deps 目录生成（原 /tmp/resolve2.log 已失效），同名构件取最高版本
def _vkey(v):
    return tuple(int(x) if x.isdigit() else 0 for x in re.split(r"[.\-]", v))
_best = {}
for fname in os.listdir(DEPS):
    m = re.match(r"^(.+)__(.+)__([\w.\-]+)\.(aar|jar)$", fname)
    if not m:
        continue
    g, a, v, packaging = m.groups()
    if (g, a) not in _best or _vkey(v) > _vkey(_best[(g, a)][2]):
        _best[(g, a)] = (g, a, v, packaging)
artifacts = sorted(_best.values())
print(f"{len(artifacts)} artifacts from deps dir")

if os.path.exists(WORK):
    shutil.rmtree(WORK)
os.makedirs(WORK)

# 解 AAR / 收集 jar
jars = []
res_dirs = []       # (dir, package)
lib_packages = []
services = {}       # name -> set(lines)
for g, a, v, packaging in artifacts:
    if a in ("kotlin-stdlib-jdk7", "kotlin-stdlib-jdk8", "collection-ktx"):
        continue
    fname = f"{g}__{a}__{v}.{packaging}"
    path = os.path.join(DEPS, fname)
    if not os.path.exists(path):
        alt = fname.rsplit(".", 1)[0] + (".jar" if packaging == "aar" else ".aar")
        path = os.path.join(DEPS, alt)
        packaging = alt.rsplit(".", 1)[1]
    if packaging == "jar":
        jars.append(path)
        with zipfile.ZipFile(path) as z:
            for n in z.namelist():
                if n.startswith("META-INF/services/") and not n.endswith("/"):
                    services.setdefault(n, set()).update(
                        z.read(n).decode("utf-8", "ignore").splitlines())
    else:
        out = os.path.join(WORK, "aar", f"{g}__{a}")
        os.makedirs(out)
        with zipfile.ZipFile(path) as z:
            z.extractall(out)
            for n in z.namelist():
                if n.startswith("META-INF/services/") and not n.endswith("/"):
                    services.setdefault(n, set()).update(
                        z.read(n).decode("utf-8", "ignore").splitlines())
        cj = os.path.join(out, "classes.jar")
        if os.path.exists(cj):
            jars.append(cj)
        # libs/*.jar
        libs = os.path.join(out, "libs")
        if os.path.isdir(libs):
            for f in os.listdir(libs):
                if f.endswith(".jar"):
                    jars.append(os.path.join(libs, f))
        # 包名
        pkg = None
        mf = os.path.join(out, "AndroidManifest.xml")
        if os.path.exists(mf):
            try:
                pkg = ET.parse(mf).getroot().get("package")
            except Exception:
                pkg = None
        res = os.path.join(out, "res")
        if os.path.isdir(res) and os.listdir(res):
            res_dirs.append(res)
            if pkg and pkg != "com.zhixue.planet":
                lib_packages.append(pkg)
print(f"{len(jars)} jars, {len(res_dirs)} lib res dirs, {len(lib_packages)} lib packages")

# aapt2 compile
compiled = os.path.join(WORK, "compiled")
os.makedirs(compiled)
flat_files = []
app_res = os.path.join(ROOT, "app/src/main/res")
for i, res in enumerate([app_res] + res_dirs):
    out_zip = os.path.join(compiled, f"res{i}.zip")
    run([os.path.join(BT, "aapt2"), "compile", "--dir", res, "-o", out_zip])
    flat_files.append(out_zip)

# aapt2 link
gen = os.path.join(WORK, "gen")
os.makedirs(gen)
unsigned = os.path.join(WORK, "unsigned.apk")
link_cmd = [
    os.path.join(BT, "aapt2"), "link",
    "-I", ANDROID_JAR,
    "--manifest", os.path.join(ROOT, "app/src/main/AndroidManifest.xml"),
    "--java", gen,
    "--min-sdk-version", "26",
    "--target-sdk-version", "34",
    "--version-code", VERSION_CODE,
    "--version-name", VERSION_NAME,
    "--auto-add-overlay",
    "-o", unsigned,
]
if lib_packages:
    link_cmd += ["--extra-packages", ":".join(sorted(set(lib_packages)))]
link_cmd += flat_files
run(link_cmd)
print("aapt2 link OK")

# 编译 R.java
r_sources = []
for dirpath, _, files in os.walk(gen):
    for f in files:
        if f.endswith(".java"):
            r_sources.append(os.path.join(dirpath, f))
print(f"{len(r_sources)} R.java files")
r_classes = os.path.join(WORK, "r-classes")
os.makedirs(r_classes)
if r_sources:
    run([JAVAC, "-source", "17", "-target", "17", "-cp", ANDROID_JAR, "-d", r_classes] + r_sources)

# kotlinc 编译源码
src_dir = os.path.join(ROOT, "app/src/main/java/com/zhixue/planet")
kt_sources = [os.path.join(src_dir, f) for f in os.listdir(src_dir) if f.endswith(".kt")]
classes = os.path.join(WORK, "classes")
os.makedirs(classes)
cp = ":".join([ANDROID_JAR, r_classes] + jars)
lib = os.path.join(TOOLS, "kotlinc2", "kotlinc", "lib")
cor = [os.path.join(DEPS, f) for f in os.listdir(DEPS) if "kotlinx-coroutines-core-jvm" in f][0]
compiler_cp = ":".join([
    os.path.join(MANUAL, "kotlin-embeddable.jar"),
    os.path.join(lib, "kotlin-stdlib.jar"),
    os.path.join(lib, "annotations-13.0.jar"),
    os.path.join(lib, "trove4j.jar"),
    cor,
])
print("+ kotlinc(embeddable)", kt_sources, flush=True)
r = subprocess.run(
    [JAVA, "-Xmx1300m", "-cp", compiler_cp,
     "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
     "-jvm-target", "17", "-no-stdlib", "-no-reflect",
     "-Xplugin=" + os.path.join(lib, "compose-compiler.jar"),
     "-cp", cp, "-d", classes] + kt_sources,
    env=ENV, capture_output=True, text=True)
print(r.stdout[-3000:]); print(r.stderr[-6000:], file=sys.stderr)
if r.returncode != 0:
    raise SystemExit("kotlinc FAILED")
print("kotlinc OK")

# d8 dex
dex_dir = os.path.join(WORK, "dex")
os.makedirs(dex_dir)
# classes 目录打包成 jar 供 d8
app_jar = os.path.join(WORK, "app-classes.jar")
with zipfile.ZipFile(app_jar, "w", zipfile.ZIP_DEFLATED) as z:
    for base in [classes, r_classes]:
        for dirpath, _, files in os.walk(base):
            for f in files:
                full = os.path.join(dirpath, f)
                z.write(full, os.path.relpath(full, base))
d8_cmd = [JAVA, "-Xmx1300m", "-cp", os.path.join(BT, "lib", "d8.jar"),
          "com.android.tools.r8.D8",
          "--lib", ANDROID_JAR, "--min-api", "26", "--output", dex_dir,
          app_jar] + jars
run(d8_cmd)
dex_files = sorted(f for f in os.listdir(dex_dir) if f.endswith(".dex"))
print("dex:", dex_files)

# 组装 APK：unsigned + dex + services
assembled = os.path.join(WORK, "assembled.apk")
shutil.copy(unsigned, assembled)
with zipfile.ZipFile(assembled, "a", zipfile.ZIP_DEFLATED) as z:
    existing = set(z.namelist())
    for df in dex_files:
        if df not in existing:
            z.write(os.path.join(dex_dir, df), df)
    for name, lines in services.items():
        content = "\n".join(sorted(l.strip() for l in lines if l.strip() and not l.strip().startswith("#"))) + "\n"
        if name not in existing and content.strip():
            z.writestr(name, content)

# zipalign + 签名
aligned = os.path.join(WORK, "aligned.apk")
run([os.path.join(BT, "zipalign"), "-f", "-p", "4", assembled, aligned])
ks_env = {}
for line in open(os.path.expanduser("~/.miniprogram-ci/shixing-keystore.env")):
    if "=" in line:
        k, v = line.strip().split("=", 1)
        ks_env[k] = v
final = os.path.expanduser(f"~/workspace/your_files/拾星手账-v{VERSION_NAME}.apk")
os.makedirs(os.path.dirname(final), exist_ok=True)
run([os.path.join(BT, "apksigner"), "sign",
     "--ks", ks_env["ZX_KEYSTORE"],
     "--ks-pass", "pass:" + ks_env["ZX_KS_PASS"],
     "--key-pass", "pass:" + ks_env["ZX_KS_PASS"],
     "--ks-key-alias", ks_env.get("ZX_KEY_ALIAS", "shixing"),
     "--out", final, aligned])
print("APK:", final, os.path.getsize(final), "bytes")
