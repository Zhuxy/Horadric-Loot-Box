#!/usr/bin/env python3
"""Extract + decode classic monster DCC sprites (NU idle) for PN/CS/DM.
DCC decoder ported from OpenDiablo2/dcc (Go). Output: ~/dm-work/extracted/sprites/
"""
import hashlib, os, struct, zlib

DATA = os.path.expanduser("~/dm-work/data/switch/3.3.94012/Update/RomFS/data")
OUT = os.path.expanduser("~/dm-work/extracted/sprites")
os.makedirs(OUT, exist_ok=True)

# ---------- manifest extraction ----------
rows = {}
with open(os.path.join(DATA, "build_manifest.psv"), encoding="utf-8", errors="replace") as f:
    next(f)
    for line in f:
        if line.startswith("#"):
            continue
        c = line.rstrip("\n").split("|")
        if len(c) >= 11:
            rows[c[9].lower()] = c
_fh = {}
def extract(path):
    c = rows[path.lower()]
    chunk, arch, csize, esize, enc = int(c[2]), int(c[3]), int(c[5]), int(c[7]), c[8]
    off = int.from_bytes(bytes.fromhex(c[6])[11:16], "big")
    if (chunk, arch) not in _fh:
        _fh[(chunk, arch)] = open(os.path.join(DATA, f"{chunk:02d}-{arch:08d}.data"), "rb")
    f = _fh[(chunk, arch)]; f.seek(off); raw = f.read(esize)
    if raw[:4] == b"BLTE":
        hlen = struct.unpack(">I", raw[4:8])[0]; n = int.from_bytes(raw[9:12], "big")
        pos, out = hlen, []
        for i in range(n):
            es, cs = struct.unpack(">II", raw[12 + 24 * i:20 + 24 * i])
            blk = raw[pos:pos + es]; pos += es
            out.append(blk[1:] if blk[:1] == b"N" else zlib.decompress(blk[1:]))
        data = b"".join(out)
    elif enc == "n":
        data = raw
    else:
        data = zlib.decompress(raw)
    assert len(data) == csize and hashlib.md5(data).hexdigest() == c[4], path
    return data

# ---------- DCC decoder (port of OpenDiablo2/dcc) ----------
CRAZY = [0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 26, 28, 30, 32]
class Bits:
    def __init__(self, data, pos=0):
        self.d, self.pos = data, pos
    def read(self, n):
        v = 0
        for i in range(n):
            v |= ((self.d[(self.pos + i) // 8] >> ((self.pos + i) % 8)) & 1) << i
        self.pos += n
        return v
    def reads(self, n):
        v = self.read(n)
        return v - (1 << n) if n and v >> (n - 1) else v
    def copy(self):
        return Bits(self.d, self.pos)

def decode_dcc(data):
    assert data[0] == 0x74, hex(data[0])
    ndir = data[2]
    fpd = struct.unpack("<I", data[3:7])[0]
    offsets = [struct.unpack("<I", data[15 + 4 * i:19 + 4 * i])[0] for i in range(ndir)]
    return [decode_direction(data, off, fpd) for off in offsets]

def decode_direction(data, off, fpd):
    s = Bits(data, off * 8)
    s.read(32)  # out size coded
    comp_flags = s.read(2)
    var0, wb, hb, xb, yb, ob, cb = (CRAZY[s.read(4)] for _ in range(7))
    frames = []
    for _ in range(fpd):
        s.read(var0); w = s.read(wb); h = s.read(hb)
        xo = s.reads(xb); yo = s.reads(yb)
        s.read(ob); s.read(cb); bottom = s.read(1)
        assert not bottom
        frames.append({'w': w, 'h': h, 'xo': xo, 'yo': yo,
                       'minx': xo, 'miny': yo - h + 1})
    minx = min(f['minx'] for f in frames); miny = min(f['miny'] for f in frames)
    maxx = max(f['minx'] + f['w'] for f in frames); maxy = max(f['miny'] + f['h'] for f in frames)
    box_w, box_h = maxx - minx, maxy - miny
    ec_size = s.read(20) if comp_flags & 2 else 0
    pm_size = s.read(20)
    et_size = s.read(20) if comp_flags & 1 else 0
    rpc_size = s.read(20) if comp_flags & 1 else 0
    pal_entries = []
    for idx in range(256):
        if s.read(1):
            pal_entries.append(idx)
    ec = s.copy(); pm = Bits(data, s.pos + ec_size)
    et = Bits(data, pm.pos + pm_size); rpc = Bits(data, et.pos + et_size)
    pcd = Bits(data, rpc.pos + rpc_size)
    # direction cells
    hcc = 1 + (box_w - 1) // 4; vcc = 1 + (box_h - 1) // 4
    # frame cells
    for f in frames:
        first_w = 4 - ((f['minx'] - minx) % 4); first_h = 4 - ((f['miny'] - miny) % 4)
        rw, rh = f['w'] - first_w - 1, f['h'] - first_h - 1
        f['hcc'] = max(1, 2 + rw // 4 - (1 if rw % 4 == 0 else 0))
        f['vcc'] = max(1, 2 + rh // 4 - (1 if rh % 4 == 0 else 0))
        widths = [f['w']] if f['hcc'] == 1 else [first_w] + [4] * (f['hcc'] - 2) + [f['w'] - first_w - 4 * (f['hcc'] - 2)]
        heights = [f['h']] if f['vcc'] == 1 else [first_h] + [4] * (f['vcc'] - 2) + [f['h'] - first_h - 4 * (f['vcc'] - 2)]
        f['cells'] = []
        py = f['miny'] - miny
        for cy in range(f['vcc']):
            px = f['minx'] - minx
            for cx in range(f['hcc']):
                f['cells'].append((px, py, widths[cx], heights[cy]))
                px += widths[cx]
            py += heights[cy]
    # fill pixel buffer
    lookup = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4]
    cell_buffer = [None] * (hcc * vcc)
    pb = []  # (frame_idx, cell_idx, [v0..v3])
    for fi, f in enumerate(frames):
        ocx = (f['minx'] - minx) // 4; ocy = (f['miny'] - miny) // 4
        for cy in range(f['vcc']):
            for cx in range(f['hcc']):
                cur = ocx + cx + (ocy + cy) * hcc
                if cell_buffer[cur] is not None:
                    if ec_size > 0 and ec.read(1):
                        continue
                    mask = pm.read(4)
                else:
                    mask = 0x0F
                npix = lookup[mask]
                enc_type = et.read(1) if npix and et_size > 0 else 0
                stack = [0] * 4; last = 0; decoded = 0
                for i in range(npix):
                    if enc_type:
                        stack[i] = rpc.read(8)
                    else:
                        stack[i] = last
                        disp = pcd.read(4); stack[i] += disp
                        while disp == 15:
                            disp = pcd.read(4); stack[i] += disp
                    if stack[i] == last:
                        stack[i] = 0; break
                    last = stack[i]; decoded += 1
                old = cell_buffer[cur]
                vals = [0] * 4; cur_idx = decoded - 1
                for i in range(4):
                    if mask & (1 << i):
                        vals[i] = stack[cur_idx] if cur_idx >= 0 else 0
                        cur_idx -= 1
                    else:
                        vals[i] = old[i]
                cell_buffer[cur] = vals
                pb.append((fi, cx + cy * f['hcc'], vals))
    # Map palette-entry indices to real palette indices only after filling:
    # inherited cell values must not be mapped twice.
    for _, _, vals in pb:
        for i in range(4):
            vals[i] = pal_entries[vals[i]] if vals[i] < len(pal_entries) else 0
    # generate frames
    dir_pixels = bytearray(box_w * box_h)
    last_w = [-1] * (hcc * vcc); last_h = [-1] * (hcc * vcc)
    last_x = [0] * (hcc * vcc); last_y = [0] * (hcc * vcc)
    out_frames = []
    pb_idx = 0  # global across frames; resetting per frame garbles frames > 0
    for fi, f in enumerate(frames):
        fpix = bytearray(box_w * box_h)
        for ci, (px, py, cw, ch) in enumerate(f['cells']):
            cell_index = px // 4 + (py // 4) * hcc
            if pb_idx >= len(pb) or pb[pb_idx][0] != fi or pb[pb_idx][1] != ci:
                if cw != last_w[cell_index] or ch != last_h[cell_index]:
                    for y in range(ch):
                        for x in range(cw):
                            dir_pixels[x + px + (y + py) * box_w] = 0
                else:
                    for fy in range(ch):
                        for fx in range(cw):
                            dir_pixels[fx + px + (fy + py) * box_w] = dir_pixels[fx + last_x[cell_index] + (fy + last_y[cell_index]) * box_w]
                    for fy in range(ch):
                        for fx in range(cw):
                            fpix[fx + px + (fy + py) * box_w] = dir_pixels[px + fx + (py + fy) * box_w]
            else:
                vals = pb[pb_idx][2]
                if vals[0] == vals[1]:
                    for y in range(ch):
                        for x in range(cw):
                            dir_pixels[x + px + (y + py) * box_w] = vals[0]
                else:
                    bits = 2 if vals[1] != vals[2] else 1
                    for y in range(ch):
                        for x in range(cw):
                            dir_pixels[x + px + (y + py) * box_w] = vals[pcd.read(bits)]
                for fy in range(ch):
                    for fx in range(cw):
                        fpix[fx + px + (fy + py) * box_w] = dir_pixels[fx + px + (fy + py) * box_w]
                pb_idx += 1
            last_w[cell_index] = cw; last_h[cell_index] = ch
            last_x[cell_index] = px; last_y[cell_index] = py
        out_frames.append(bytes(fpix))
    return {'box_w': box_w, 'box_h': box_h, 'frames': out_frames, 'minx': minx, 'miny': miny}

# ---------- palette + PNG ----------
def load_palette():
    for p in ("data:data/global/palette/ACT1/pal.dat", "data:data/global/palette/act1/pal.dat"):
        if p.lower() in rows:
            d = extract(p)
            print("palette", p, len(d))
            return [(d[i * 3 + 2], d[i * 3 + 1], d[i * 3]) for i in range(256)]
    print("palette not found; candidates:")
    for k in sorted(rows):
        if "palette" in k and k.endswith("pal.dat"):
            print(" ", rows[k][9])
    return [(i, i, i) for i in range(256)]

def write_png(path, w, h, rgba_rows):
    raw = b"".join(b"\x00" + row for row in rgba_rows)
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) \
        + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
    open(path, "wb").write(png)

def render(direction, palette, palshift=None):
    w, h = direction['box_w'], direction['box_h']
    imgs = []
    for fpix in direction['frames']:
        rows_rgba = []
        for y in range(h):
            row = bytearray()
            for x in range(w):
                idx = fpix[y * w + x]
                if palshift:
                    idx = palshift[idx]
                if idx == 0:
                    row += b"\x00\x00\x00\x00"
                else:
                    r, g, b = palette[idx]
                    row += bytes((r, g, b, 255))
            rows_rgba.append(bytes(row))
        imgs.append(rows_rgba)
    return imgs

pal = load_palette()
for code, dcc_path in [
    ("pn", "data:data/global/monsters/PN/TR/PNTRLITNUHTH.dcc"),
    ("cs", "data:data/global/monsters/CS/TR/CSTRLITNUHTH.dcc"),
]:
    data = extract(dcc_path)
    dirs = decode_dcc(data)
    print(code, "directions", len(dirs), "frames/dir", len(dirs[0]['frames']),
          "box", dirs[0]['box_w'], dirs[0]['box_h'])
    # contact sheet: frame 0 of each direction side by side, scaled x2
    scale = 2
    imgs = [render(d, pal)[0] for d in dirs]
    w = max(d['box_w'] for d in dirs); h = max(d['box_h'] for d in dirs)
    sheet_w, sheet_h = w * len(dirs) * scale, h * scale
    sheet = []
    for y in range(sheet_h):
        row = bytearray()
        for d, img in zip(dirs, imgs):
            sy = min(y // scale, d['box_h'] - 1)
            for x in range(w * scale):
                sx = min(x // scale, d['box_w'] - 1)
                row += img[sy][sx * 4:sx * 4 + 4]
        sheet.append(bytes(row))
    write_png(os.path.join(OUT, f"{code}-nu-directions.png"), sheet_w, sheet_h, sheet)
    # animated webp/gif via PIL if available (direction 0)
    try:
        from PIL import Image
        frames = []
        for rows_rgba in render(dirs[0], pal):
            frames.append(Image.frombytes("RGBA", (dirs[0]['box_w'], dirs[0]['box_h']),
                                          b"".join(rows_rgba)))
        frames[0].save(os.path.join(OUT, f"{code}-nu-dir0.webp"), save_all=True,
                       append_images=frames[1:], duration=100, loop=0)
        print(code, "webp saved", len(frames), "frames")
    except Exception as e:
        print(code, "PIL/webp unavailable:", e)
print("done ->", OUT)

# ---------- v2: APNG + palshift + DM layers ----------
def write_apng(path, w, h, frames_rgba, delay_ms=100):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    out = [b"\x89PNG\r\n\x1a\n",
           chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)),
           chunk(b"acTL", struct.pack(">II", len(frames_rgba), 0))]
    seq = 0
    for i, rows_rgba in enumerate(frames_rgba):
        out.append(chunk(b"fcTL", struct.pack(">IIIIIHHBB", seq, w, h, 0, 0, delay_ms, 1000, 0, 0))); seq += 1
        raw = b"".join(b"\x00" + r for r in rows_rgba)
        if i == 0:
            out.append(chunk(b"IDAT", zlib.compress(raw)))
        else:
            out.append(chunk(b"fdAT", struct.pack(">I", seq) + zlib.compress(raw))); seq += 1
    out.append(chunk(b"IEND", b""))
    open(path, "wb").write(b"".join(out))

for code, dcc_path in [("pn", "data:data/global/monsters/PN/TR/PNTRLITNUHTH.dcc"),
                       ("cs", "data:data/global/monsters/CS/TR/CSTRLITNUHTH.dcc")]:
    dirs = decode_dcc(extract(dcc_path))
    d = dirs[4]  # front-facing
    frames = render(d, pal)
    write_apng(os.path.join(OUT, f"{code}-nu.png"), d['box_w'], d['box_h'], frames)
    print(code, "apng", len(frames), "frames", d['box_w'], d['box_h'])
    # palshift variants sheet (frame 0, direction 4)
    ps = extract(f"data:data/global/monsters/{code.upper()}/COF/palshift.dat")
    shifts = [list(ps[i * 256:(i + 1) * 256]) for i in range(len(ps) // 256)]
    print(code, "palshift count", len(shifts))
    scale = 2; w, h = d['box_w'], d['box_h']
    imgs = [render(d, pal, sh)[0] for sh in shifts]
    sheet = []
    for y in range(h * scale):
        row = bytearray()
        for img in imgs:
            for x in range(w * scale):
                row += img[y // scale][(x // scale) * 4:(x // scale) * 4 + 4]
        sheet.append(bytes(row))
    write_png(os.path.join(OUT, f"{code}-palshift.png"), w * len(shifts) * scale, h * scale, sheet)

# DM: list NU layers + parse COF
print("DM NU dcc files:")
for k in sorted(rows):
    if "/monsters/dm/" in k and "nu" in k and k.endswith(".dcc"):
        print(" ", rows[k][9])
cof = extract("data:data/global/monsters/DM/COF/DMNUHTH.COF")
layers, fpd, ndir = cof[0], cof[1], cof[2]
print("DM COF layers", layers, "frames", fpd, "directions", ndir, "version", cof[3])
for i in range(layers):
    e = cof[29 + 9 * i:29 + 9 * (i + 1)]
    print(" layer", i, "component", e[0], "shadow", e[1], "transparent", e[3],
          "drawEffect", e[4], "weaponClass", e[5:8])

# ---------- v3: DM composite ----------
open(os.path.join(OUT, "cof-dm.txt"), "w").write(
    "len %d\n" % len(cof) + " ".join("%02x" % b for b in cof[:80]))
def composite(layer_dirs):
    # layer_dirs: list of direction dicts in draw order (first = bottom)
    minx = min(d['minx'] for d in layer_dirs); miny = min(d['miny'] for d in layer_dirs)
    maxx = max(d['minx'] + d['box_w'] for d in layer_dirs)
    maxy = max(d['miny'] + d['box_h'] for d in layer_dirs)
    W, H = maxx - minx, maxy - miny
    frames = []
    for fi in range(len(layer_dirs[0]['frames'])):
        canvas = bytearray(W * H)
        for d in layer_dirs:
            fp = d['frames'][fi]; ox, oy = d['minx'] - minx, d['miny'] - miny
            for y in range(d['box_h']):
                for x in range(d['box_w']):
                    v = fp[y * d['box_w'] + x]
                    if v:
                        canvas[(oy + y) * W + ox + x] = v
        frames.append(bytes(canvas))
    return {'box_w': W, 'box_h': H, 'frames': frames}

dm_tr = decode_dcc(extract("data:data/global/monsters/DM/TR/DMTRLITNUHTH.dcc"))[4]
dm_rh = decode_dcc(extract("data:data/global/monsters/DM/RH/DMRHFLBNUHTH.dcc"))[4]
dm = composite([dm_tr, dm_rh])
ps = extract("data:data/global/monsters/DM/COF/palshift.dat")
shifts = [list(ps[i * 256:(i + 1) * 256]) for i in range(len(ps) // 256)]
print("dm composite", dm['box_w'], dm['box_h'], "palshift", len(shifts))
write_apng(os.path.join(OUT, "dm-nu.png"), dm['box_w'], dm['box_h'], render(dm, pal, shifts[2]))
scale = 2; w, h = dm['box_w'], dm['box_h']
imgs = [render(dm, pal, sh)[0] for sh in shifts]
sheet = []
for y in range(h * scale):
    row = bytearray()
    for img in imgs:
        for x in range(w * scale):
            row += img[y // scale][(x // scale) * 4:(x // scale) * 4 + 4]
    sheet.append(bytes(row))
write_png(os.path.join(OUT, "dm-palshift.png"), w * len(shifts) * scale, h * scale, sheet)
print("dm done")

# ---------- v4: full demon art pack ----------
import csv, io, json, zipfile
def tsv(path):
    return list(csv.DictReader(io.StringIO(extract(path).decode("utf-8", "replace")), delimiter="\t"))
monstats = tsv("data:data/global/excel/monstats.txt")
monstats2 = {r['Id']: r for r in tsv("data:data/global/excel/monstats2.txt")}
COMPS = ['HD', 'TR', 'LG', 'RA', 'LA', 'RH', 'LH', 'SH', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8']
pack_dir = os.path.expanduser("~/dm-work/hlb-art/monsters")
os.makedirs(pack_dir, exist_ok=True)
combos = {}
for r in monstats:
    if r['demon'] == '1' and r['Code']:
        combos.setdefault((r['Code'].lower(), int(r['TransLvl'] or 0)), r)
print("demon code/transLvl combos:", len(combos))
ok, failed = [], []
for (code, trans), r in sorted(combos.items()):
    try:
        m2 = monstats2.get(r['Id'], {})
        # COF for NU mode to get layer order
        cof_path = next((rows[k][9] for k in rows
                         if k.startswith(f"data:data/global/monsters/{code}/cof/{code}nu")
                         and k.endswith(".cof")), None)
        layer_comps = []
        if cof_path:
            c = extract(cof_path)
            for i in range(c[0]):
                layer_comps.append(COMPS[c[28 + 9 * i]])
        if not layer_comps:
            layer_comps = [c for c in COMPS if m2.get(c + 'v')]
        layer_dirs = []
        for comp in layer_comps:
            variants = [v.strip() for v in (m2.get(comp + 'v') or '').split(',') if v.strip()]
            dcc_path = None
            for var in variants or ['lit']:
                cand = f"data:data/global/monsters/{code}/{comp}/{code}{comp}{var}nuHTH.dcc".lower()
                if cand in rows:
                    dcc_path = rows[cand][9]; break
            if not dcc_path:  # any NU dcc for this component
                dcc_path = next((rows[k][9] for k in rows
                                 if k.startswith(f"data:data/global/monsters/{code}/{comp.lower()}/")
                                 and 'nu' in k and k.endswith('.dcc')), None)
            if dcc_path:
                layer_dirs.append(decode_dcc(extract(dcc_path))[4])
        if not layer_dirs:
            raise Exception("no layers")
        img = composite(layer_dirs)
        ps_path = f"data:data/global/monsters/{code}/cof/palshift.dat"
        shift = None
        if ps_path in rows:
            ps = extract(ps_path)
            if trans * 256 + 256 <= len(ps):
                shift = list(ps[trans * 256:(trans + 1) * 256])
        fname = f"{code}-{trans}.png"
        write_apng(os.path.join(pack_dir, fname), img['box_w'], img['box_h'],
                   render(img, pal, shift))
        ok.append(fname)
    except Exception as e:
        failed.append(f"{code}-{trans} ({r['Id']}): {e}")
print("pack ok", len(ok), "failed", len(failed))
for f in failed:
    print(" FAIL", f)
manifest = {"format": "HLB-MonsterArt-1", "version": 1, "source": "own game files, self-use",
            "sprites": sorted(ok)}
open(os.path.expanduser("~/dm-work/hlb-art/manifest.json"), "w").write(json.dumps(manifest, indent=1))
with zipfile.ZipFile(os.path.expanduser("~/dm-work/hlb-monster-art.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    z.write(os.path.expanduser("~/dm-work/hlb-art/manifest.json"), "manifest.json")
    for f in ok:
        z.write(os.path.join(pack_dir, f), f"monsters/{f}")
print("zip -> ~/dm-work/hlb-monster-art.zip")
