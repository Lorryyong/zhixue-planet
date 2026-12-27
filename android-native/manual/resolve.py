import os, re, sys, urllib.request, xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor

REPOS = ["https://dl.google.com/dl/android/maven2", "https://repo.maven.apache.org/maven2"]
CACHE = os.path.expanduser("~/workspace/zhixue-planet/android-native/manual/deps")
os.makedirs(CACHE, exist_ok=True)
NS = {'m': 'http://maven.apache.org/POM/4.0.0'}

def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()

def pom_url(g, a, v):
    path = f"{g.replace('.', '/')}/{a}/{v}/{a}-{v}.pom"
    for repo in REPOS:
        try:
            return fetch(f"{repo}/{path}")
        except Exception:
            continue
    raise RuntimeError(f"POM not found {g}:{a}:{v}")

def parse_pom(g, a, v, depth=0):
    data = pom_url(g, a, v)
    root = ET.fromstring(data)
    props = {}
    pel = root.find('m:properties', NS)
    if pel is not None:
        for c in pel:
            props[c.tag.split('}')[1]] = c.text or ''
    props['project.groupId'] = g; props['project.version'] = v; props['pom.version'] = v
    def sub(s):
        if not s: return s
        return re.sub(r'\$\{([^}]+)\}', lambda m: props.get(m.group(1), m.group(0)), s)
    managed = {}
    parent = root.find('m:parent', NS)
    if parent is not None and depth < 4:
        pg = sub(parent.findtext('m:groupId', '', NS)); pa = sub(parent.findtext('m:artifactId', '', NS)); pv = sub(parent.findtext('m:version', '', NS))
        try:
            _, pmanaged, _ = parse_pom(pg, pa, pv, depth + 1)
            managed.update(pmanaged)
        except Exception as e:
            print("parent pom fail", pg, pa, pv, e, file=sys.stderr)
    dm = root.find('m:dependencyManagement/m:dependencies', NS)
    if dm is not None:
        for d in dm.findall('m:dependency', NS):
            dg = sub(d.findtext('m:groupId', '', NS)); da = sub(d.findtext('m:artifactId', '', NS))
            dv = sub(d.findtext('m:version', '', NS)); scope = d.findtext('m:scope', '', NS)
            typ = d.findtext('m:type', 'jar', NS)
            if scope == 'import' and typ == 'pom' and depth < 4:
                try:
                    _, bm, _ = parse_pom(dg, da, dv, depth + 1)
                    for k, val in bm.items(): managed.setdefault(k, val)
                except Exception as e:
                    print("bom import fail", dg, da, dv, e, file=sys.stderr)
            elif dv:
                managed[(dg, da)] = dv
    packaging = root.findtext('m:packaging', 'jar', NS)
    deps = []
    del_ = root.find('m:dependencies', NS)
    if del_ is not None:
        for d in del_.findall('m:dependency', NS):
            dg = sub(d.findtext('m:groupId', '', NS)); da = sub(d.findtext('m:artifactId', '', NS))
            dv = sub(d.findtext('m:version', '', NS))
            scope = d.findtext('m:scope', 'compile', NS)
            optional = d.findtext('m:optional', 'false', NS)
            if scope in ('test', 'provided', 'system') or optional == 'true':
                continue
            if not dv or dv.startswith('${'):
                dv = managed.get((dg, da), '')
            dv = dv.strip('[]()').split(',')[0].strip() if dv else dv
            if dv:
                deps.append((dg, da, dv))
    return packaging, managed, deps

_, bom_managed, _ = parse_pom('androidx.compose', 'compose-bom', '2024.09.00')
def bom(g, a):
    return bom_managed[(g, a)]

ROOTS = [
    ('androidx.activity', 'activity-compose', '1.9.2'),
    ('androidx.compose.ui', 'ui', bom('androidx.compose.ui', 'ui')),
    ('androidx.compose.ui', 'ui-graphics', bom('androidx.compose.ui', 'ui-graphics')),
    ('androidx.compose.material3', 'material3', bom('androidx.compose.material3', 'material3')),
    ('androidx.compose.material', 'material-icons-extended', bom('androidx.compose.material', 'material-icons-extended')),
    ('org.jetbrains.kotlinx', 'kotlinx-coroutines-android', '1.8.1'),
    ('org.jetbrains.kotlin', 'kotlin-stdlib', '1.9.24'),
]

def ver_key(v):
    parts = re.split(r'[.\-]', v)
    return [(0, int(p)) if p.isdigit() else (1, p) for p in parts]

resolved = {}
packaging_of = {}
queue = list(ROOTS)
seen_poms = {}
while queue:
    g, a, v = queue.pop(0)
    cur = resolved.get((g, a))
    if cur and ver_key(cur) >= ver_key(v):
        continue
    resolved[(g, a)] = v
    if (g, a, v) in seen_poms:
        deps = seen_poms[(g, a, v)]
    else:
        try:
            packaging, _, deps = parse_pom(g, a, v)
        except Exception as e:
            print("POM FAIL", g, a, v, e, file=sys.stderr); deps = []; packaging = 'jar'
        seen_poms[(g, a, v)] = deps
        packaging_of[(g, a)] = packaging
    for dg, da, dv in deps:
        if (dg, da) not in resolved or ver_key(dv) > ver_key(resolved[(dg, da)]):
            queue.append((dg, da, dv))

items = [(g, a, resolved[(g, a)]) for (g, a) in resolved]
print(f"{len(items)} artifacts")
for g, a, v in sorted(items):
    print(g, a, v, packaging_of.get((g, a), 'jar'))

def download(item):
    g, a, v = item
    packaging = packaging_of.get((g, a), 'jar')
    ext = 'aar' if packaging == 'aar' else 'jar'
    for e in [ext, 'jar' if ext == 'aar' else 'aar']:
        fname = f"{g}__{a}__{v}.{e}"
        dest = os.path.join(CACHE, fname)
        if os.path.exists(dest) and os.path.getsize(dest) > 0:
            return fname + " cached"
        path = f"{g.replace('.', '/')}/{a}/{v}/{a}-{v}.{e}"
        for repo in REPOS:
            try:
                data = fetch(f"{repo}/{path}")
                open(dest, 'wb').write(data)
                return f"{fname} {len(data)}"
            except Exception:
                continue
    return f"FAILED {g}:{a}:{v}"

with ThreadPoolExecutor(max_workers=8) as ex:
    for r in ex.map(download, items):
        print(r)
