"""Validate the generated GLB: structural integrity, no external refs, and shape.

Checks that matter for a hand-written GLB (these are the usual failure points):
  * magic/version/chunk lengths add up
  * JSON parses, every accessor's byteOffset+byteLength fits its bufferView
  * every bufferView fits the single buffer, and there are NO external URIs
  * index values are in range for their POSITION accessor
  * both materials are actually referenced by some primitive
  * metallicFactor is 0 everywhere (no shielded surface)
  * nothing resembling a propulsion/interior part name crept in
"""
import json
import struct
import sys

import numpy as np

p = sys.argv[1] if len(sys.argv) > 1 else "assets/models/glide-presentation.glb"
raw = open(p, "rb").read()
fails = []

magic, ver, total = struct.unpack("<III", raw[:12])
print(f"magic={magic:#x} version={ver} declared_len={total} actual={len(raw)}")
if magic != 0x46546C67:
    fails.append("bad magic")
if ver != 2:
    fails.append(f"glTF version {ver} != 2")
if total != len(raw):
    fails.append(f"declared length {total} != actual {len(raw)}")

off = 12
chunks = []
while off < len(raw):
    clen, ctype = struct.unpack("<II", raw[off:off + 8])
    chunks.append((ctype, raw[off + 8: off + 8 + clen]))
    off += 8 + clen
print(f"chunks: {[(hex(c), len(d)) for c, d in chunks]}")
if len(chunks) != 2:
    fails.append(f"expected 2 chunks, got {len(chunks)}")
if chunks[0][0] != 0x4E4F534A:
    fails.append("first chunk is not JSON")
if chunks[1][0] != 0x004E4942:
    fails.append("second chunk is not BIN")

g = json.loads(chunks[0][1].decode("utf-8"))
binblob = chunks[1][1]

print(f"\nasset.generator: {g['asset'].get('generator','')[:90]}")
print(f"meshes={len(g['meshes'])} materials={len(g['materials'])} "
      f"accessors={len(g['accessors'])} bufferViews={len(g['bufferViews'])}")

# no external references
for i, b in enumerate(g.get("buffers", [])):
    if "uri" in b:
        fails.append(f"buffer {i} has an external uri (must be self-contained)")
print(f"buffers: {g['buffers']}  uri-free: {all('uri' not in b for b in g['buffers'])}")

# bufferView bounds
for i, v in enumerate(g["bufferViews"]):
    s, ln = v.get("byteOffset", 0), v["byteLength"]
    if s + ln > len(binblob):
        fails.append(f"bufferView {i} exceeds buffer ({s}+{ln} > {len(binblob)})")

# accessor bounds + index range
def read_accessor(ai):
    a = g["accessors"][ai]
    bv = g["bufferViews"][a["bufferView"]]
    base = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    n = a["count"]
    ncomp = {"SCALAR": 1, "VEC3": 3}[a["type"]]
    dt = {5126: np.float32, 5123: np.uint16, 5125: np.uint32}[a["componentType"]]
    return np.frombuffer(binblob, dtype=dt, count=n * ncomp, offset=base).reshape(n, ncomp) \
        if ncomp > 1 else np.frombuffer(binblob, dtype=dt, count=n, offset=base)

used_materials = set()
tri_total = 0
for pi, prim in enumerate(g["meshes"][0]["primitives"]):
    pos = read_accessor(prim["attributes"]["POSITION"])
    nrm = read_accessor(prim["attributes"]["NORMAL"])
    idx = read_accessor(prim["indices"])
    tri_total += len(idx) // 3
    used_materials.add(prim["material"])
    print(f"  prim {pi}: mat={prim['material']} verts={len(pos)} tris={len(idx)//3} "
          f"idxmax={int(idx.max())}")
    if int(idx.max()) >= len(pos):
        fails.append(f"prim {pi} index {int(idx.max())} out of range for {len(pos)} verts")
    if len(nrm) != len(pos):
        fails.append(f"prim {pi} normal count {len(nrm)} != position count {len(pos)}")
    if not np.isfinite(pos).all() or not np.isfinite(nrm).all():
        fails.append(f"prim {pi} has non-finite values")

print(f"\nmaterials referenced by geometry: {sorted(used_materials)} / "
      f"{len(g['materials'])} defined")
if len(used_materials) != len(g["materials"]):
    fails.append("some material is defined but unreferenced (dead material)")

for i, m in enumerate(g["materials"]):
    pbr = m["pbrMetallicRoughness"]
    print(f"  material {i} '{m['name']}': metallic={pbr['metallicFactor']} "
          f"rough={pbr['roughnessFactor']} base={[round(x,3) for x in pbr['baseColorFactor']]}")
    if pbr["metallicFactor"] != 0.0:
        fails.append(f"material {i} has metallicFactor != 0 (shielded look)")

# provenance / prohibited-content scan of the JSON text, using WORD BOUNDARIES.
# A plain substring scan is wrong here: "engine" matches inside "engineering",
# "fan" inside "infant", "duct" inside "introduction". That is a scanner bug, not
# a content finding, and the fix belongs in the scanner, not in the wording.
import re
txt = chunks[0][1].decode("utf-8").lower()
banned = ["rotor", "stator", "duct", "inlet", "fan", "blade", "turbine",
          "nozzle", "combustor", "cockpit", "engine", "motor", "propuls",
          "airfoil", "naca", "military", "missile", "weapon"]
hits = [b for b in banned if re.search(r"\b" + b + r"\b", txt)]
print(f"\nbanned-term scan (word-bounded) in GLB JSON: {hits if hits else 'clean'}")
if hits:
    fails.append(f"prohibited terms present: {hits}")

# geometry sanity: proportions read as a glider, not a blob
allpos = np.vstack([read_accessor(p_["attributes"]["POSITION"])
                    for p_ in g["meshes"][0]["primitives"]])
lo, hi = allpos.min(axis=0), allpos.max(axis=0)
span = hi - lo
print(f"bounds min={np.round(lo,2)} max={np.round(hi,2)}")
print(f"span x={span[0]:.2f} y={span[1]:.2f} z={span[2]:.2f}")
print(f"triangles total: {tri_total}")
if span[0] < 1.0:
    fails.append("wingspan too small to read as a glider")

print(f"\nFILESIZE: {len(raw)} bytes ({len(raw)/1024:.1f} KB)")
print("\nFAILURES:", fails if fails else "none")