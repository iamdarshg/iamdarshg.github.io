"""Generate a standalone, original, presentation-only glider mesh as a compact GLB.

PROVENANCE - read this before using the file.
  This geometry is authored generatively by this script (2026-12-09) for the
  portfolio hero. It is NOT derived from, converted from, traced from, measured
  against, or inspired by any engineering model. No CAD file was opened. It is
  NOT the previously rendered ducted-fan design and must never be labelled or
  described as it.

  Deliberate constraints, per the brief:
    * abstract EXTERIOR form only - no propulsion, intake, duct, interior,
      cavity or rotating machinery of any kind.
    * NO airfoil sections. An airfoil is technical geometry; every lifting
      surface here uses a plain symmetric lens (diamond) section, which is
      visibly a stylisation and has no camber, no polar, no thickness law.
    * NO real dimensions - the model is unitless and scaled at render time.
    * nothing CFD-, aero- or optimisation-derived; proportions are chosen by eye
      for silhouette legibility, not by any computation.
    * no military resemblance: unarmed, no pylons, no stores, no markings,
      no camouflage; rounded civil shapes.
    * no shielded surface: metallicFactor is 0 on every material.

  Output is a self-contained GLB: one buffer, no external URI, two materials.

Geometry approach: everything is lofted from closed 4-point lens sections, so
each surface is a proper tube rather than a sheet with mixed winding.
"""
import json
import math
import struct
import sys

import numpy as np

OUT = sys.argv[1] if len(sys.argv) > 1 else "assets/models/glide-presentation.glb"

MAT_SHELL = 0
MAT_ACCENT = 1

# unitless working scale; the viewer normalises bounds at load time
SPAN = 2.05
LENGTH = 2.10


class Builder:
    def __init__(self):
        self.pos = []
        self.nrm = []
        self.idx = []
        self.tri_mat = []

    def add_quad(self, a, b, c, d, mat):
        """Two triangles with a flat normal, wound a-b-c-d consistently."""
        pa, pb, pc, pd = [np.asarray(v, dtype=np.float64) for v in (a, b, c, d)]
        n = np.cross(pb - pa, pc - pa)
        L = np.linalg.norm(n)
        if L < 1e-12:
            return
        n = n / L
        base = len(self.pos)
        for v in (pa, pb, pc, pd):
            self.pos.append(tuple(v))
            self.nrm.append(tuple(n))
        self.idx.extend([base, base + 1, base + 2, base, base + 2, base + 3])
        self.tri_mat.extend([mat, mat])

    def loft(self, sections, mat, cap_start=True, cap_end=True):
        """sections: list of equal-length closed point loops. Loft between them."""
        n = len(sections[0])
        for i in range(len(sections) - 1):
            A, B = sections[i], sections[i + 1]
            for j in range(n):
                k = (j + 1) % n
                # skip degenerate (zero-area) strips at a pinched tip
                if np.allclose(A[j], A[k]) and np.allclose(B[j], B[k]):
                    continue
                self.add_quad(A[j], A[k], B[k], B[j], mat)
        for cap, sec in ((cap_start, sections[0]), (cap_end, sections[-1])):
            if not cap:
                continue
            pts = np.asarray(sec, dtype=np.float64)
            if np.linalg.norm(pts.max(axis=0) - pts.min(axis=0)) < 1e-9:
                continue
            c = pts.mean(axis=0)
            for j in range(n):
                k = (j + 1) % n
                self.add_quad(tuple(c), tuple(sec[j]), tuple(sec[k]),
                              tuple(sec[k]), mat) if False else None
                # triangle fan as a quad with the centroid repeated is degenerate;
                # emit a proper triangle instead
                self._tri(tuple(c), tuple(sec[j]), tuple(sec[k]), mat)

    def _tri(self, a, b, c, mat):
        pa, pb, pc = [np.asarray(v, dtype=np.float64) for v in (a, b, c)]
        n = np.cross(pb - pa, pc - pa)
        L = np.linalg.norm(n)
        if L < 1e-12:
            return
        n = n / L
        base = len(self.pos)
        for v in (pa, pb, pc):
            self.pos.append(tuple(v))
            self.nrm.append(tuple(n))
        self.idx.extend([base, base + 1, base + 2])
        self.tri_mat.append(mat)

    def build(self):
        pos = np.asarray(self.pos, dtype=np.float32)
        nrm = np.asarray(self.nrm, dtype=np.float32)
        idx = np.asarray(self.idx, dtype=np.uint32)

        prims = []
        for m in sorted(set(self.tri_mat)):
            sel = [t for t, mm in enumerate(self.tri_mat) if mm == m]
            remap, P, N, I = {}, [], [], []
            for t in sel:
                for c in range(3):
                    vi = int(idx[t * 3 + c])
                    if vi not in remap:
                        remap[vi] = len(P)
                        P.append(pos[vi])
                        N.append(nrm[vi])
                    I.append(remap[vi])
            prims.append((m, np.asarray(P, np.float32), np.asarray(N, np.float32),
                          np.asarray(I, np.uint32)))

        def pad4(b):
            return b + b"\x00" * ((4 - len(b) % 4) % 4)

        blob, views, accs, pdefs = b"", [], [], []
        nvert = ntri = 0
        for (m, P, N, I) in prims:
            pb, nb, ib = pad4(P.tobytes()), pad4(N.tobytes()), pad4(I.tobytes())
            base = len(blob)
            blob += pb + nb + ib
            v = len(views)
            views += [
                {"buffer": 0, "byteOffset": base, "byteLength": len(pb), "target": 34962},
                {"buffer": 0, "byteOffset": base + len(pb), "byteLength": len(nb), "target": 34962},
                {"buffer": 0, "byteOffset": base + len(pb) + len(nb),
                 "byteLength": len(ib), "target": 34963},
            ]
            a = len(accs)
            accs += [
                {"bufferView": v, "componentType": 5126, "count": len(P), "type": "VEC3",
                 "min": [float(P[:, i].min()) for i in range(3)],
                 "max": [float(P[:, i].max()) for i in range(3)]},
                {"bufferView": v + 1, "componentType": 5126, "count": len(N), "type": "VEC3"},
                {"bufferView": v + 2, "componentType": 5125, "count": len(I), "type": "SCALAR"},
            ]
            pdefs.append({"attributes": {"POSITION": a, "NORMAL": a + 1},
                          "indices": a + 2, "material": m})
            nvert += len(P)
            ntri += len(I) // 3
        return blob, views, accs, nvert, ntri, pdefs


# --------------------------------------------------------------- geometry
def fuselage_radius(t):
    """t: 0 at tail, 1 at nose. Smooth lens-ish profile, unitless."""
    return 0.026 + 0.098 * math.sin(math.pi * (t ** 0.85)) ** 1.15


def make_mesh():
    B = Builder()
    SEG = 16
    N = 20

    # ---- fuselage: lofted rings along z
    rings = []
    for i in range(N + 1):
        t = i / N
        z = -LENGTH / 2 + LENGTH * t
        r = fuselage_radius(t)
        ring = []
        for s in range(SEG):
            a = 2 * math.pi * s / SEG
            # slight vertical stretch so it reads as a body, not a pipe
            ring.append((math.cos(a) * r * 0.90, math.sin(a) * r * 1.06, z))
        rings.append(ring)
    # collapse the ends to points for a clean nose/tail
    nose = [(0.0, 0.0, LENGTH / 2 + 0.030)] * SEG
    tail = [(0.0, 0.0, -LENGTH / 2 - 0.012)] * SEG
    B.loft([tail] + rings + [nose], MAT_SHELL, cap_start=False, cap_end=False)

    # ---- generic lifting-surface loft: lens (diamond) section, no camber
    def lens(x, z_c, chord, thick, plane="hz"):
        """4-point symmetric lens. plane 'hz' = wing (thickness in Y),
        'vz' = fin (thickness in X)."""
        le_z = z_c + chord * 0.48
        te_z = z_c - chord * 0.52
        if plane == "hz":
            return [(x, 0.0, le_z), (x, thick, z_c),
                    (x, 0.0, te_z), (x, -thick, z_c)]
        return [(0.0, x, le_z), (thick, x, z_c),
                (0.0, x, te_z), (-thick, x, z_c)]

    def wing(sgn, root_x, root_z, root_c, root_t,
             tip_x, tip_z, tip_c, tip_t, mat, steps=6, dihedral=0.0):
        secs = []
        for i in range(steps + 1):
            f = i / steps
            x = root_x + (tip_x - root_x) * f
            z = root_z + (tip_z - root_z) * f
            c = root_c + (tip_c - root_c) * f
            th = root_t + (tip_t - root_t) * f
            y_off = dihedral * f
            sec = lens(x, z, c, th, "hz")
            secs.append([(px, py + y_off, pz) for (px, py, pz) in sec])
        B.loft(secs, mat)

    # main wing, both sides: gentle sweep, slight dihedral, high aspect
    for sgn in (-1, 1):
        wing(sgn, root_x=0.075 * sgn, root_z=0.10, root_c=0.60, root_t=0.042,
             tip_x=SPAN * sgn, tip_z=-0.16, tip_c=0.19, tip_t=0.012,
             mat=MAT_ACCENT, dihedral=0.22)

    # horizontal stabiliser at the tail
    for sgn in (-1, 1):
        wing(sgn, root_x=0.035 * sgn, root_z=-0.82, root_c=0.26, root_t=0.018,
             tip_x=0.62 * sgn, tip_z=-0.90, tip_c=0.10, tip_t=0.007,
             mat=MAT_SHELL, dihedral=0.04, steps=4)

    # fin: vertical lens loft along Y (thickness in X), sits on the spine
    fin = []
    for i in range(5):
        f = i / 4
        y = 0.030 + 0.34 * f
        z_c = -0.78 - 0.06 * f
        chord = 0.30 - 0.17 * f
        th = 0.016 - 0.009 * f
        fin.append(lens(y, z_c, chord, th, "vz"))
    B.loft(fin, MAT_ACCENT)

    return B


B = make_mesh()
blob, views, accs, nvert, ntri, pdefs = B.build()


def hex_lin(h):
    h = h.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255.0
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return out + [1.0]


materials = [
    {"name": "shell", "pbrMetallicRoughness": {
        "baseColorFactor": hex_lin("#b9c4d2"),
        "metallicFactor": 0.0, "roughnessFactor": 0.64},
     "doubleSided": True},
    {"name": "accent", "pbrMetallicRoughness": {
        "baseColorFactor": hex_lin("#2ad4ff"),
        "metallicFactor": 0.0, "roughnessFactor": 0.50},
     "doubleSided": True},
]

gltf = {
    "asset": {"version": "2.0",
              "generator": ("portfolio hero - original presentation-only mesh, "
                            "generated 2026-12-09, not derived from any CAD or "
                            "engineering model")},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"mesh": 0, "name": "glide-presentation"}],
    "meshes": [{"name": "glide", "primitives": pdefs}],
    "materials": materials,
    "buffers": [{"byteLength": len(blob)}],
    "bufferViews": views,
    "accessors": accs,
}

js = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
js += b" " * ((4 - len(js) % 4) % 4)
binc = blob + b"\x00" * ((4 - len(blob) % 4) % 4)
total = 12 + 8 + len(js) + 8 + len(binc)
with open(OUT, "wb") as f:
    f.write(struct.pack("<III", 0x46546C67, 2, total))
    f.write(struct.pack("<II", len(js), 0x4E4F534A))
    f.write(js)
    f.write(struct.pack("<II", len(binc), 0x004E4942))
    f.write(binc)

print(f"wrote {OUT}")
print(f"  bytes     {total} ({total/1024:.1f} KB)")
print(f"  vertices  {nvert}")
print(f"  triangles {ntri}")
print(f"  primitives {[(p['material'], 'mat') for p in pdefs]}")