#!/usr/bin/env python3
"""Task 228e — the pixel-identity gate: diff the pre/post demo screenshots.

Compares each tech's PNG pair (pre = feddd3d dist, post = the 228e dist);
reports the count of differing pixels and the max channel delta. The gate:
0 differing pixels per tech (the skip must not change a single pixel).
"""
import struct, zlib, sys, os

def read_png(path):
    """Minimal PNG reader: 8-bit RGB/RGBA non-interlaced via zlib."""
    with open(path, 'rb') as f:
        data = f.read()
    assert data[:8] == b'\x89PNG\r\n\x1a\n', f'not a png: {path}'
    pos, width, height, bitd, color = 8, 0, 0, 0, 0
    idat = b''
    while pos < len(data):
        ln, typ = struct.unpack('>I4s', data[pos:pos+8])
        chunk = data[pos+8:pos+8+ln]
        if typ == b'IHDR':
            width, height, bitd, color = struct.unpack('>IIBB', chunk[:10])
        elif typ == b'IDAT':
            idat += chunk
        pos += 12 + ln
    assert bitd == 8, f'bit depth {bitd} unsupported'
    ch = {0: 1, 2: 3, 6: 4}[color]
    raw = zlib.decompress(idat)
    stride = width * ch
    out = bytearray(height * stride)
    prev = bytearray(stride)
    p = 0
    for y in range(height):
        ft = raw[p]; p += 1
        line = bytearray(raw[p:p+stride]); p += stride
        if ft == 1:
            for i in range(ch, stride): line[i] = (line[i] + line[i-ch]) & 255
        elif ft == 2:
            for i in range(stride): line[i] = (line[i] + prev[i]) & 255
        elif ft == 3:
            for i in range(stride):
                a = line[i-ch] if i >= ch else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 255
        elif ft == 4:
            for i in range(stride):
                a = line[i-ch] if i >= ch else 0
                b = prev[i]
                c = prev[i-ch] if i >= ch else 0
                pa, pb, pc = abs(b-c), abs(a-c), abs(a+b-2*c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 255
        out[y*stride:(y+1)*stride] = line
        prev = line
    return width, height, ch, bytes(out)

def diff(pa, pb):
    w1, h1, c1, d1 = read_png(pa)
    w2, h2, c2, d2 = read_png(pb)
    assert (w1, h1) == (w2, h2), f'size mismatch {pa}: {w1}x{h1} vs {w2}x{h2}'
    n = w1 * h1
    diffp, maxd = 0, 0
    for i in range(n * c1):
        d = abs(d1[i] - d2[i])
        if d > maxd: maxd = d
    # per-pixel diff (any channel > 0 counts)
    for px in range(n):
        b1 = d1[px*c1:(px+1)*c1]
        b2 = d2[px*c2:(px+1)*c2]
        if b1 != b2: diffp += 1
    return n, diffp, maxd

pre_dir, post_dir = sys.argv[1], sys.argv[2]
techs = sys.argv[3].split(',') if len(sys.argv) > 3 else ['csm', 'pcf', 'vsm', 'basic']
ok = True
for t in techs:
    pa = os.path.join(pre_dir, f'webgl2-{t}.png')
    pb = os.path.join(post_dir, f'webgl2-{t}.png')
    n, diffp, maxd = diff(pa, pb)
    verdict = 'PASS' if diffp == 0 else 'FAIL'
    if diffp: ok = False
    print(f'{t}: {n} pixels, diff={diffp}, maxdelta={maxd} → {verdict}')
print('GATE:', 'PASS (0 pixels differ on all techs)' if ok else 'FAIL')
