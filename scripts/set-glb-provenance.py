"""Rewrite only the asset.generator string of a GLB, preserving all bytes else.

The BIN chunk (all geometry and material data) must stay byte-for-byte identical;
only the JSON chunk's provenance sentence changes. Verified by hashing the BIN
chunk before and after.
"""
import hashlib
import json
import struct
import sys

path = sys.argv[1]
new_gen = sys.argv[2]

raw = open(path, "rb").read()
magic, ver, total = struct.unpack("<III", raw[:12])
assert magic == 0x46546C67 and ver == 2
assert total == len(raw)

clen, ctype = struct.unpack("<II", raw[12:20])
assert ctype == 0x4E4F534A
json_bytes = raw[20:20 + clen]
rest = raw[20 + clen:]          # the BIN chunk header + data, untouched

bin_before = hashlib.sha256(rest).hexdigest()

g = json.loads(json_bytes.decode("utf-8"))
old_gen = g["asset"].get("generator", "")
g["asset"]["generator"] = new_gen

js = json.dumps(g, separators=(",", ":")).encode("utf-8")
js += b" " * ((4 - len(js) % 4) % 4)

new_total = 12 + 8 + len(js) + len(rest)
out = struct.pack("<III", 0x46546C67, 2, new_total)
out += struct.pack("<II", len(js), 0x4E4F534A) + js + rest

# prove the binary chunk survived untouched
bin_after = hashlib.sha256(out[20 + len(js):]).hexdigest()
assert bin_before == bin_after, "BIN chunk changed - aborting"
assert struct.unpack("<III", out[:12])[2] == len(out)

open(path, "wb").write(out)
print(f"updated {path}")
print(f"  old: {old_gen[:90]}")
print(f"  new: {new_gen[:90]}")
print(f"  BIN chunk sha256 unchanged: {bin_before == bin_after} ({bin_before[:16]})")
print(f"  size {len(raw)} -> {len(out)}")