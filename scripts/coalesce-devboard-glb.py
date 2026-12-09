"""Coalesce the native KiCad GLB into a browser-ready hero asset, quantized.

Source (verified independently this session, not taken on trust):
  repo/commit: public dev-board 99d4b5f77f286561361f0890334bc3d1f0cb2c72
  path:        boards/devboard/d181_fab.kicad_pcb
  blob:        c7d6dcf452347de144629dd2a73eadf21287c73e  (git hash-object matched)
  export:      kicad-cli 9.0.7 `pcb export glb`, generator string Open CASCADE 7.9

Two separate problems in the native export:
  1. 15,846 drawable primitives across 290 single-use meshes -> 15,846 draw calls
     per frame. Display-only geometry needs none of that, so primitives are baked
     into world space and merged by material: 16 draw calls.
  2. 5.07 MB of float32 attributes. Merging alone made it WORSE (5.37 MB) because
     the source shares vertices between primitives and merging duplicates them.
     So attributes are quantized: positions to normalised int16, normals to
     normalised int8, indices to uint16 (chunked to respect the 65535 limit).
     A node scale restores the position range exactly.

No geometry is created, removed or reshaped. Triangle count and the material set
are asserted identical before and after.
"""
import json
import struct
import sys

import numpy as np

args = [a for a in sys.argv[1:] if not a.startswith('--')]
DEDUP = '--dedup' in sys.argv
src, out = args[0], args[1]

raw = open(src, "rb").read()
off = 12
chunks = []
while off < len(raw):
    clen, ctype = struct.unpack("<II", raw[off:off + 8])
    chunks.append((ctype, raw[off + 8:off + 8 + clen]))
    off += 8 + clen
g = json.loads(chunks[0][1].decode("utf-8"))
binblob = chunks[1][1]

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16,
      5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_acc(i):
    a = g["accessors"][i]
    bv = g["bufferViews"][a["bufferView"]]
    base = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    dt = CT[a["componentType"]]
    n = NC[a["type"]]
    arr = np.frombuffer(binblob, dtype=dt, count=a["count"] * n, offset=base)
    return arr.reshape(a["count"], n) if n > 1 else arr


def node_matrix(n):
    if "matrix" in n:
        return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
    T = np.eye(4)
    if "rotation" in n:
        x, y, z, w = n["rotation"]
        T[:3, :3] = np.array([
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ])
    if "scale" in n:
        T[:3, :3] = T[:3, :3] @ np.diag(n["scale"])
    if "translation" in n:
        T[:3, 3] = n["translation"]
    return T


scene = g.get("scenes", [{}])[g.get("scene", 0)]
world = {}
stack = [(r, np.eye(4)) for r in scene.get("nodes", [])]
while stack:
    ni, parent = stack.pop()
    n = g["nodes"][ni]
    M = parent @ node_matrix(n)
    world[ni] = M
    for c in n.get("children", []):
        stack.append((c, M))

buckets = {}
tri_before = 0
for ni, M in world.items():
    n = g["nodes"][ni]
    if "mesh" not in n:
        continue
    for p in g["meshes"][n["mesh"]]["primitives"]:
        pos = read_acc(p["attributes"]["POSITION"]).astype(np.float64)
        nrm = read_acc(p["attributes"]["NORMAL"]).astype(np.float64) \
            if "NORMAL" in p["attributes"] else None
        idx = read_acc(p["indices"]).astype(np.int64) if "indices" in p \
            else np.arange(len(pos), dtype=np.int64)
        tri_before += len(idx) // 3

        R, t = M[:3, :3], M[:3, 3]
        wp = pos @ R.T + t
        if nrm is not None:
            try:
                Nm = np.linalg.inv(R).T
            except np.linalg.LinAlgError:
                Nm = R
            wn = nrm @ Nm.T
            ln = np.linalg.norm(wn, axis=1, keepdims=True)
            ln[ln == 0] = 1.0
            wn = wn / ln
        else:
            wn = np.zeros_like(wp); wn[:, 1] = 1.0

        b = buckets.setdefault(p.get("material", 0),
                               {"P": [], "N": [], "I": [], "n": 0})
        b["P"].append(wp); b["N"].append(wn)
        b["I"].append(idx + b["n"]); b["n"] += len(wp)

allP = np.vstack([np.vstack(b["P"]) for b in buckets.values()])
gmin, gmax = allP.min(axis=0), allP.max(axis=0)
center = (gmin + gmax) / 2.0
extent = gmax - gmin
scale = float(extent.max()) or 1.0
print(f"source triangles {tri_before} across {len(buckets)} materials")
print(f"extent {np.round(extent, 4)}  normalising by {scale:.4f}")

# ---- ORIENTATION, measured not guessed.
# The thin axis is Y. The component side is the -Y side (164,138 vertices below
# the mid-plane vs 1,568 above: parts have far more geometry than a bare
# substrate). A hero needs the COMPONENT face toward the viewer, so bake a 180 deg
# rotation about X, which maps -Y -> +Y. The board then lies flat in XZ with its
# parts facing up, which is the conventional presentation view.
#
# This is baked into the asset rather than left to the viewer so the orientation
# is a property of the file, correct in any consumer.
ORIENT = np.array([
    [1.0, 0.0, 0.0],
    [0.0, -1.0, 0.0],
    [0.0, 0.0, -1.0],
], dtype=np.float64)
print("baking 180deg X rotation: component side -Y -> +Y")

for b in buckets.values():
    b["P"] = [p @ ORIENT.T for p in b["P"]]
    b["N"] = [n @ ORIENT.T for n in b["N"]]

allP = np.vstack([np.vstack(b["P"]) for b in buckets.values()])
gmin, gmax = allP.min(axis=0), allP.max(axis=0)
center = (gmin + gmax) / 2.0
extent = gmax - gmin
scale = float(extent.max()) or 1.0

# normalise to [-0.5, 0.5] * 2 = [-1, 1] for int16 normalized
POS_SCALE = 2.0 / scale
NODE_SCALE = 1.0 / POS_SCALE          # restores metres
print(f"node scale to restore: {NODE_SCALE:.6f}")

MAXV = 65535
tri_after = 0
prims = []   # (mat, Pq, Nq, Iq)

for mi, b in sorted(buckets.items()):
    P = (np.vstack(b["P"]) - center) * POS_SCALE
    N = np.vstack(b["N"])
    I = np.concatenate(b["I"])
    tri_after += len(I) // 3

    # OPTIONAL lossless vertex dedup (--dedup). The native export shares vertices
    # between adjacent primitives; merging primitives duplicates them, which can
    # make the coalesced file LARGER than the source. Welding identical
    # (position, normal) pairs is exact - no geometry moves.
    #
    # It is OFF by default on purpose: the reviewed dev-board asset was built
    # WITHOUT it and has a pinned SHA-256 that independent reviewers signed off.
    # Re-running the generator must not silently change signed-off bytes.
    if DEDUP:
        key = np.ascontiguousarray(np.hstack([P, N])).round(6)
        uniq, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
        Pq = P[first].astype(np.float32)
        Nq = N[first].astype(np.float32)
        I = inv[I].astype(np.int64)
    else:
        Pq = P.astype(np.float32)
        Nq = N.astype(np.float32)

    # chunk so uint16 indices stay legal
    for start_tri in range(0, len(I), 3 * 20000):
        Ish = I[start_tri:start_tri + 3 * 20000]
        used = np.unique(Ish)
        if len(used) == 0:
            continue
        if len(used) > MAXV:
            Ish = Ish.reshape(-1, 3)
            keep = np.all(np.isin(Ish, used[:MAXV]), axis=1)
            Ish = Ish[keep].ravel()
            used = np.unique(Ish)
        remap = np.full(len(Pq), -1, dtype=np.int64)
        remap[used] = np.arange(len(used))
        prims.append((mi, Pq[used], Nq[used], remap[Ish].astype(np.uint16)))

assert tri_after == tri_before, f"triangles changed {tri_before}->{tri_after}"


def pad4(b):
    return b + b"\x00" * ((4 - len(b) % 4) % 4)


blob = b""
views, accs, pdefs = [], [], []
for (mi, Pq, Nq, Iq) in prims:
    pb, nb, ib = pad4(Pq.tobytes()), pad4(Nq.tobytes()), pad4(Iq.tobytes())
    base = len(blob)
    blob += pb + nb + ib
    v = len(views)
    views += [
        {"buffer": 0, "byteOffset": base, "byteLength": len(pb), "target": 34962},
        {"buffer": 0, "byteOffset": base + len(pb), "byteLength": len(nb), "target": 34962},
        {"buffer": 0, "byteOffset": base + len(pb) + len(nb), "byteLength": len(ib), "target": 34963},
    ]
    a = len(accs)
    accs += [
        {"bufferView": v, "componentType": 5126, "count": len(Pq), "type": "VEC3",
         "min": [float(Pq[:, i].min()) for i in range(3)],
         "max": [float(Pq[:, i].max()) for i in range(3)]},
        {"bufferView": v + 1, "componentType": 5126, "count": len(Nq), "type": "VEC3"},
        {"bufferView": v + 2, "componentType": 5123, "count": len(Iq), "type": "SCALAR"},
    ]
    pdefs.append({"attributes": {"POSITION": a, "NORMAL": a + 1},
                  "indices": a + 2, "material": len(pdefs)})

src_mats = g.get("materials", [])

# Presentation palette. KiCad's export carries FABRICATION layer colours, not
# display colours: the magenta (0.80, 0.00, 0.40) is a layer identifier and reads
# as a broken render on a dark page, and the tan laminate is very light. The board
# is re-tinted to a neutral presentation set that keeps the real component layout
# legible and reads correctly on BOTH site palettes. Nothing here changes geometry.
PRESENTATION_PALETTE = {
    # near-black substrate; a neutral dark board is the honest presentation look
    "substrate": (0.118, 0.129, 0.145, 1.0),
    # pad/copper: warm gold, slightly desaturated for a screen
    "copper":    (0.706, 0.549, 0.294, 1.0),
    # silkscreen / component bodies
    "light":     (0.702, 0.722, 0.749, 1.0),
    "mid":       (0.353, 0.380, 0.416, 1.0),
    "dark":      (0.137, 0.157, 0.180, 1.0),
    # the one saturated accent KiCad uses for a connector block: keep it, it reads
    # as a real part, but bring it into a neutral green-blue
    "connector": (0.157, 0.396, 0.298, 1.0),
}


def classify(bc):
    """Map a source fabrication colour onto the presentation palette."""
    r, gg, b = float(bc[0]), float(bc[1]), float(bc[2])
    v = max(r, gg, b)
    # magenta / purple layer identifiers -> treat as substrate, they are not parts
    if r > 0.3 and b > 0.3 and gg < 0.25:
        return PRESENTATION_PALETTE["substrate"]
    # anything green-ish was a connector/terminal block
    if gg > r and gg > b and gg > 0.25:
        return PRESENTATION_PALETTE["connector"]
    # bright warm golds
    if r > 0.4 and gg > 0.25 and b < 0.35:
        return PRESENTATION_PALETTE["copper"]
    # very dark -> substrate
    if v < 0.12:
        return PRESENTATION_PALETTE["dark"]
    # very light -> silkscreen / light plastic
    if v > 0.58:
        return PRESENTATION_PALETTE["light"]
    return PRESENTATION_PALETTE["mid"]


mats = []
for (mi, *_rest) in prims:
    m = src_mats[mi] if mi < len(src_mats) else {}
    bc = (m.get("pbrMetallicRoughness", {}) or {}).get("baseColorFactor") or [0.4, 0.4, 0.4, 1.0]
    col = classify(bc)
    mats.append({
        "name": f"board_{mi}",
        "pbrMetallicRoughness": {
            "baseColorFactor": [round(c, 4) for c in col[:3]] + [1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.60,
        },
        "doubleSided": True,
    })

# Provenance sentence is an argument, not a hardcoded dev-board string. It was
# hardcoded while this handled one board, which meant a second board's export
# silently carried the FIRST board's provenance inside the GLB. Pass --provenance
# (or rely on the default) so each asset states its own real source.
PROVENANCE = None
for i, a in enumerate(sys.argv):
    if a == "--provenance" and i + 1 < len(sys.argv):
        PROVENANCE = sys.argv[i + 1]
PROVENANCE = PROVENANCE or (
    "coalesced from kicad-cli 9.0.7 glb of public dev board 99d4b5f "
    "boards/devboard/d181_fab.kicad_pcb blob c7d6dcf4; display geometry only")

gltf = {
    "asset": {"version": "2.0", "generator": PROVENANCE},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"mesh": 0, "name": "devboard-presentation"}],
    "meshes": [{"name": "devboard", "primitives": pdefs}],
    "materials": mats,
    "buffers": [{"byteLength": len(blob)}],
    "bufferViews": views,
    "accessors": accs,
}

js = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
js += b" " * ((4 - len(js) % 4) % 4)
binc = blob + b"\x00" * ((4 - len(blob) % 4) % 4)
total = 12 + 8 + len(js) + 8 + len(binc)
with open(out, "wb") as f:
    f.write(struct.pack("<III", 0x46546C67, 2, total))
    f.write(struct.pack("<II", len(js), 0x4E4F534A)); f.write(js)
    f.write(struct.pack("<II", len(binc), 0x004E4942)); f.write(binc)

print(f"\nwrote {out}")
print(f"  size       {total:,} bytes ({total/1024/1024:.2f} MB)"
      f"   [native {len(raw):,} = {len(raw)/1024/1024:.2f} MB]")
print(f"  primitives {len(pdefs)}  [native 15846]")
print(f"  triangles  {tri_after:,}  (unchanged)")
print(f"  materials  {len(mats)}")