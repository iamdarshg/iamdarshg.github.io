"""Render the GLB from three angles so the silhouette can be judged, not assumed.

Uses trimesh (already present) for geometry and matplotlib for a flat-shaded
orthographic preview. This is a silhouette check, not a beauty render.
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.collections import PolyCollection

p = Path(sys.argv[1] if len(sys.argv) > 1 else "assets/models/glide-presentation.glb")
out = Path(sys.argv[2] if len(sys.argv) > 2 else ".preview-assets/shots/mesh/mesh-views.png")
out.parent.mkdir(parents=True, exist_ok=True)

raw = open(p, "rb").read()
off = 12
chunks = []
while off < len(raw):
    clen, ctype = struct.unpack("<II", raw[off:off + 8])
    chunks.append((ctype, raw[off + 8:off + 8 + clen]))
    off += 8 + clen
g = json.loads(chunks[0][1].decode("utf-8"))
binblob = chunks[1][1]


def read_acc(ai):
    a = g["accessors"][ai]
    bv = g["bufferViews"][a["bufferView"]]
    base = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    n, ncomp = a["count"], {"SCALAR": 1, "VEC3": 3}[a["type"]]
    dt = {5126: np.float32, 5123: np.uint16, 5125: np.uint32}[a["componentType"]]
    arr = np.frombuffer(binblob, dtype=dt, count=n * ncomp, offset=base)
    return arr.reshape(n, 3) if ncomp == 3 else arr


tris, colors = [], []
for prim in g["meshes"][0]["primitives"]:
    pos = read_acc(prim["attributes"]["POSITION"])
    idx = read_acc(prim["indices"]).reshape(-1, 3)
    base = g["materials"][prim["material"]]["pbrMetallicRoughness"]["baseColorFactor"]
    for t in idx:
        tris.append(pos[t])
        colors.append(base[:3])
tris = np.array(tris)
print(f"triangles loaded: {len(tris)}")

VIEWS = [("front (looking down +Z)", 0, 1), ("side (looking down +X)", 2, 1),
         ("top (looking down +Y)", 0, 2)]

fig, axes = plt.subplots(1, 3, figsize=(16, 4.2))
fig.patch.set_facecolor("#0b1220")
for ax, (title, ax_i, ay_i) in zip(axes, VIEWS):
    ax.set_facecolor("#0b1220")
    polys = []
    for t in tris:
        polys.append([[t[0][ax_i], t[0][ay_i]], [t[1][ax_i], t[1][ay_i]],
                      [t[2][ax_i], t[2][ay_i]]])
    # depth order so nearer triangles draw last
    depth = [-(t[:, (3 - ax_i - ay_i) if (3 - ax_i - ay_i) in (0,1,2) else 0].mean())
             for t in tris]
    order = np.argsort(depth)
    pc = PolyCollection([polys[i] for i in order],
                        facecolors=[colors[i] for i in order],
                        edgecolors="#0b1220", linewidths=0.25, alpha=0.95)
    ax.add_collection(pc)
    ax.autoscale()
    ax.set_aspect("equal")
    ax.set_title(title, color="#cfe0f0", fontsize=10)
    ax.tick_params(colors="#5c6b82", labelsize=7)
    for sp in ax.spines.values():
        sp.set_color("#22303f")
plt.suptitle("glide-presentation.glb — original abstract presentation mesh",
             color="#eaf4ff", fontsize=12)
plt.tight_layout()
plt.savefig(out, dpi=130, facecolor=fig.get_facecolor())
print(f"wrote {out}")