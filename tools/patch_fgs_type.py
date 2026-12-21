#!/usr/bin/env python3
"""Make the android-23 aapt emit android:foregroundServiceType.

aapt (platform android-23) does not know attributes newer than API 23, so
android/AndroidManifest.xml is compiled with a stand-in: android:priority="2" on the
<service>. This script then rewrites that one attribute's resource id in the compiled
binary manifest from priority (0x0101001c) to foregroundServiceType (0x0101059f).
The value 2 is FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK.

usage: patch_fgs_type.py unsigned.apk   (the APK is rewritten in place; entry order and compression are kept)
"""
import os
import struct
import sys
import zipfile

PRIORITY = 0x0101001C
FGS_TYPE = 0x0101059F


def pool_strings(b, off):
    t, hs, sz, n, nstyle, flags, sstart, ystart = struct.unpack_from('<HHIIIIII', b, off)
    offs = struct.unpack_from('<%dI' % n, b, off + hs)
    utf8 = bool(flags & 0x100)
    base = off + sstart
    out = []
    for o in offs:
        p = base + o
        if utf8:
            l = b[p]
            p += 1
            if l & 0x80:
                p += 1
            l8 = b[p]
            p += 1
            if l8 & 0x80:
                l8 = ((l8 & 0x7F) << 8) | b[p]
                p += 1
            out.append(bytes(b[p:p + l8]).decode('utf-8', 'replace'))
        else:
            l = struct.unpack_from('<H', b, p)[0]
            p += 2
            if l & 0x8000:
                l = ((l & 0x7FFF) << 16) | struct.unpack_from('<H', b, p)[0]
                p += 2
            out.append(bytes(b[p:p + 2 * l]).decode('utf-16le', 'replace'))
    return out


def patch(data):
    b = bytearray(data)
    if struct.unpack_from('<H', b, 0)[0] != 0x0003:
        raise SystemExit('not a compiled binary manifest')
    off = 8
    names = None
    res = None
    while off + 8 <= len(b):
        t, hs, sz = struct.unpack_from('<HHI', b, off)
        if t == 0x0001 and names is None:
            names = pool_strings(b, off)
        elif t == 0x0180:
            res = (off, (sz - 8) // 4)
        off += sz
    if names is None or res is None:
        raise SystemExit('manifest has no string pool or resource map')
    roff, count = res
    hits = [i for i in range(min(count, len(names)))
            if names[i] == 'priority' and struct.unpack_from('<I', b, roff + 8 + 4 * i)[0] == PRIORITY]
    if len(hits) != 1:
        raise SystemExit('expected exactly one stand-in android:priority attribute, found %d' % len(hits))
    struct.pack_into('<I', b, roff + 8 + 4 * hits[0], FGS_TYPE)
    return bytes(b)


def patch_apk(path):
    tmp = path + '.tmp'
    with zipfile.ZipFile(path) as zin, zipfile.ZipFile(tmp, 'w') as zout:
        for info in zin.infolist():
            data = zin.read(info.filename)
            if info.filename == 'AndroidManifest.xml':
                data = patch(data)
            ni = zipfile.ZipInfo(info.filename, info.date_time)
            ni.compress_type = info.compress_type          # resources.arsc must stay stored (uncompressed)
            ni.external_attr = info.external_attr
            zout.writestr(ni, data)
    os.replace(tmp, path)


if __name__ == '__main__':
    patch_apk(sys.argv[1])
    print('patched foregroundServiceType into', sys.argv[1])
