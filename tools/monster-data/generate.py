#!/usr/bin/env python3
"""Generate src/core/data/monsters.json from extracted game tables.
Usage: generate.py <tables-dir>   (monstats.txt, monlvl.txt, CHI-*.tbl, eng-string.tbl)
Tables come from the user's own game files; only derived name/code/damage data is committed.
Chinese names: game CHI (traditional) converted to simplified via zhconv if available.
"""
import csv, json, struct, sys, os
base = sys.argv[1]
try:
    from zhconv import convert
    simp = lambda s: convert(s, 'zh-cn')
except ImportError:
    print('warning: zhconv not installed, names stay traditional', file=sys.stderr)
    simp = lambda s: s
def parse_tbl(path):
    d = open(path, 'rb').read()
    n = struct.unpack('<H', d[2:4])[0]; h = struct.unpack('<I', d[4:8])[0]
    b = 21 + 2 * n; out = {}
    for i in range(h):
        e = d[b + 17 * i:b + 17 * (i + 1)]
        if len(e) < 17 or e[0] == 0: continue
        koff, soff, slen = struct.unpack('<I', e[7:11])[0], struct.unpack('<I', e[11:15])[0], struct.unpack('<H', e[15:17])[0]
        out[d[koff:d.index(b'\0', koff)].decode('utf-8', 'replace')] = \
            d[soff:soff + slen].split(b'\0')[0].decode('utf-8', 'replace')
    return out
chi = {}
for f in ('CHI-string.tbl', 'CHI-expansionstring.tbl', 'CHI-patchstring.tbl'):
    chi.update(parse_tbl(os.path.join(base, f)))
eng = parse_tbl(os.path.join(base, 'eng-string.tbl'))
rows = list(csv.DictReader(open(os.path.join(base, 'monstats.txt')), delimiter='\t'))
lvl = list(csv.DictReader(open(os.path.join(base, 'monlvl.txt')), delimiter='\t'))
dm = [[int(r[k] or 0) for r in lvl] for k in ('DM', 'DM(N)', 'DM(H)')]
def dmg(r, suffix):
    vals = [int(r[c]) for c in (f'A1MinD{suffix}', f'A1MaxD{suffix}', f'A2MinD{suffix}', f'A2MaxD{suffix}')
            if (r.get(c) or '').strip().isdigit()]
    return [min(vals), max(vals)] if vals else None
mons = []
for r in rows:
    if not r['*hcIdx'].strip().isdigit(): continue
    mons.append({
        'hcIdx': int(r['*hcIdx']), 'id': r['Id'],
        'nameZh': simp(chi[r['NameStr']]) if r['NameStr'] in chi else None,
        'nameEn': eng.get(r['NameStr']),
        'code': r['Code'].lower() or None, 'transLvl': int(r['TransLvl'] or 0),
        'demon': r['demon'] == '1',
        'baseDmg': [dmg(r, ''), dmg(r, '(N)'), dmg(r, '(H)')],
    })
su_rows = list(csv.DictReader(open(os.path.join(base, 'superuniques.txt')), delimiter='\t'))
supers = [{'hcIdx': int(r['hcIdx']), 'nameZh': simp(chi[r['Name']]) if r['Name'] in chi else None,
           'nameEn': eng.get(r['Name'], r['Name']), 'classId': r['Class']}
          for r in su_rows if r['hcIdx'].strip().isdigit()]
out = {'monsters': mons, 'dmScale': dm, 'superUniques': supers}
dst = os.path.join(os.path.dirname(__file__), '..', '..', 'src', 'core', 'data', 'monsters.json')
json.dump(out, open(dst, 'w'), ensure_ascii=False, separators=(',', ':'))
print('wrote', dst, len(mons), 'monsters,', sum(m['demon'] for m in mons), 'demons')
