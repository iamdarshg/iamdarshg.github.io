/* Hero presentation mesh viewer - self-contained.
 *
 * Deliberately NOT three.js: the page's only external script is `marked`, and a
 * full 3D library would be ~600 KB for one 56 KB object. This file parses the
 * GLB itself and draws it with a few hundred lines of raw WebGL.
 *
 * The model is a REAL public board, not an illustration:
 *   assets/models/devboard-presentation.glb, coalesced from the kicad-cli 9.0.7
 *   GLB export of public commit 99d4b5f, path boards/devboard/d181_fab.kicad_pcb
 *   (blob c7d6dcf4). Display geometry only; no schematics, dimensions or labels.
 *   See scripts/coalesce-devboard-glb.py for the full transform and provenance.
 *
 * Behaviour contract:
 *   - progressive enhancement: the static fallback in the HTML is already
 *     visible; this script only replaces it once a frame has actually drawn.
 *   - any failure (no WebGL, fetch error, parse error, bad magic) leaves the
 *     fallback in place and never throws into the page.
 *   - honours prefers-reduced-motion: draws a still frame, no drift.
 *   - pauses when off-screen or when the tab is hidden.
 *   - no pointer capture, so it never intercepts the CTAs beneath/around it.
 */
(function () {
  "use strict";

  var K = window.DSH_HERO_MESH;
  var host = document.getElementById((K && K.hostId) || "hero-mesh");
  if (!host) return;

  // The model path is data on the host, so one viewer can serve a selector of
  // several genuine boards without fetching them all. Only the selected card is
  // ever loaded; switching sets data-model and calls reload().
  var SRC = (K && K.src) || host.getAttribute("data-model")
    || "/assets/models/devboard-presentation.glb";

  var canvas = host.querySelector("canvas");
  var fallback = host.querySelector(".hero-mesh__fallback");
  if (!canvas) return;

  function fail(reason) {
    // Leave the static fallback visible; record why for debugging without
    // surfacing an error to the user.
    host.setAttribute("data-mesh", "fallback");
    if (window.console && console.info) console.info("[hero mesh] " + reason);
  }

  var gl = null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true, antialias: true, premultipliedAlpha: true,
      depth: true, powerPreference: "low-power",
    }) || canvas.getContext("experimental-webgl");
  } catch (e) {
    gl = null;
  }
  if (!gl) { fail("no WebGL context"); return; }

  // ---------------------------------------------------------------- GLB parse
  function parseGLB(buf) {
    var dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("bad magic");
    if (dv.getUint32(4, true) !== 2) throw new Error("bad version");
    var total = dv.getUint32(8, true);
    if (total > buf.byteLength) throw new Error("truncated");

    var off = 12, json = null, bin = null;
    while (off < total) {
      var clen = dv.getUint32(off, true);
      var ctype = dv.getUint32(off + 4, true);
      var body = buf.slice(off + 8, off + 8 + clen);
      if (ctype === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
      else if (ctype === 0x004e4942) bin = body;
      off += 8 + clen;
    }
    if (!json || !bin) throw new Error("missing chunk");
    return { json: json, bin: bin };
  }

  var CTYPE = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array,
                5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  var NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

  function accessor(g, bin, i) {
    var a = g.accessors[i];
    var bv = g.bufferViews[a.bufferView];
    var base = (bv.byteOffset || 0) + (a.byteOffset || 0);
    var Arr = CTYPE[a.componentType];
    var n = NCOMP[a.type];
    return new Arr(bin, base, a.count * n);
  }

  function buildPrimitives(g, bin) {
    var out = [];
    g.meshes.forEach(function (mesh) {
      mesh.primitives.forEach(function (p) {
        var pos = accessor(g, bin, p.attributes.POSITION);
        var nrm = p.attributes.NORMAL != null ? accessor(g, bin, p.attributes.NORMAL) : null;
        var idx = p.indices != null ? accessor(g, bin, p.indices) : null;
        var mat = g.materials[p.material] || { pbrMetallicRoughness: {} };
        var bc = (mat.pbrMetallicRoughness && mat.pbrMetallicRoughness.baseColorFactor) || [1, 1, 1, 1];
        out.push({ pos: pos, nrm: nrm, idx: idx, color: bc.slice(0, 3) });
      });
    });
    return out;
  }

  // ------------------------------------------------------------------ shaders
  var VS = [
    "attribute vec3 aPos; attribute vec3 aNrm;",
    "uniform mat4 uMVP; uniform mat4 uModel; uniform vec3 uLight;",
    "varying vec3 vN; varying vec3 vColor;",
    "void main(){",
    "  vec4 wp = uModel * vec4(aPos,1.0);",
    "  vN = mat3(uModel) * aNrm;",
    "  vColor = vec3(0.0);",
    "  gl_Position = uMVP * vec4(aPos,1.0);",
    "}",
  ].join("\n");

  // Colour is supplied per-primitive via a uniform (two materials only), so the
  // vertex shader stays minimal.
  var VS2 = [
    "attribute vec3 aPos; attribute vec3 aNrm;",
    "uniform mat4 uMVP; uniform mat4 uModel;",
    "varying vec3 vN;",
    "void main(){",
    "  vN = mat3(uModel) * aNrm;",
    "  gl_Position = uMVP * vec4(aPos,1.0);",
    "}",
  ].join("\n");

  var FS = [
    "precision mediump float;",
    "varying vec3 vN;",
    "uniform vec3 uColor; uniform vec3 uKey; uniform vec3 uFill;",
    "uniform float uAmbient; uniform float uRim; uniform float uOpacity;",
    "void main(){",
    "  vec3 n = normalize(vN);",
    "  float d = max(dot(n, normalize(uKey)), 0.0);",
    "  float f = max(dot(n, normalize(uFill)), 0.0) * 0.45;",
    // Fresnel-ish rim so the silhouette keeps a defined edge against a field of
    // similar luminance - this is what stops it reading as a faint streak.
    "  vec3 v = vec3(0.0, 0.0, 1.0);",
    "  float rim = pow(1.0 - max(dot(n, v), 0.0), 2.2);",
    "  vec3 c = uColor * (uAmbient + (1.0 - uAmbient) * d) + vec3(0.16,0.34,0.52) * f;",
    "  c += uColor * rim * uRim;",
    "  gl_FragColor = vec4(c, uOpacity);",
    "}",
  ].join("\n");

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error("shader: " + gl.getShaderInfoLog(s));
    }
    return s;
  }

  var prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS2));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link failed");
  } catch (e) { fail("shader build: " + e.message); return; }

  var A = {
    pos: gl.getAttribLocation(prog, "aPos"),
    nrm: gl.getAttribLocation(prog, "aNrm"),
  };
  var U = {
    mvp: gl.getUniformLocation(prog, "uMVP"),
    model: gl.getUniformLocation(prog, "uModel"),
    color: gl.getUniformLocation(prog, "uColor"),
    key: gl.getUniformLocation(prog, "uKey"),
    fill: gl.getUniformLocation(prog, "uFill"),
    ambient: gl.getUniformLocation(prog, "uAmbient"),
    rim: gl.getUniformLocation(prog, "uRim"),
    opacity: gl.getUniformLocation(prog, "uOpacity"),
  };

  /* Shading depends on the palette. On the near-black field the shell needs a
     much higher ambient floor and a stronger rim, otherwise the object measures
     ~1.8:1 against its own background and reads as a faint streak. On the light
     field the same values would wash it out, so they are read per scheme. */
  function shadeFor() {
    var light = document.documentElement.getAttribute("data-color-scheme") === "light";
    return light
      ? { ambient: 0.30, rim: 0.10, opacity: 0.92 }
      : { ambient: 0.62, rim: 0.38, opacity: 1.0 };
  }

  // --------------------------------------------------------------- mat4 utils
  function mat4() { return new Float32Array(16); }
  function identity(m) {
    m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 0;
    m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
    m[8] = 0; m[9] = 0; m[10] = 1; m[11] = 0;
    m[12] = 0; m[13] = 0; m[14] = 0; m[15] = 1;
    return m;
  }
  function perspective(m, fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    m[0] = f / aspect; m[1] = 0; m[2] = 0; m[3] = 0;
    m[4] = 0; m[5] = f; m[6] = 0; m[7] = 0;
    m[8] = 0; m[9] = 0; m[10] = (far + near) * nf; m[11] = -1;
    m[12] = 0; m[13] = 0; m[14] = 2 * far * near * nf; m[15] = 0;
    return m;
  }
  function rotY(m, a) {
    var c = Math.cos(a), s = Math.sin(a);
    m[0] = c; m[1] = 0; m[2] = -s; m[3] = 0;
    m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
    m[8] = s; m[9] = 0; m[10] = c; m[11] = 0;
    m[12] = 0; m[13] = 0; m[14] = 0; m[15] = 1;
    return m;
  }
  function rotX(m, a) {
    var c = Math.cos(a), s = Math.sin(a);
    m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 0;
    m[4] = 0; m[5] = c; m[6] = s; m[7] = 0;
    m[8] = 0; m[9] = -s; m[10] = c; m[11] = 0;
    m[12] = 0; m[13] = 0; m[14] = 0; m[15] = 1;
    return m;
  }
  function scale(m, s) {
    m[0] = s; m[1] = 0; m[2] = 0; m[3] = 0;
    m[4] = 0; m[5] = s; m[6] = 0; m[7] = 0;
    m[8] = 0; m[9] = 0; m[10] = s; m[11] = 0;
    m[12] = 0; m[13] = 0; m[14] = 0; m[15] = 1;
    return m;
  }
  function mul(out, a, b) {
    for (var i = 0; i < 4; i++) {
      for (var j = 0; j < 4; j++) {
        out[i * 4 + j] = a[0 * 4 + j] * b[i * 4 + 0] + a[1 * 4 + j] * b[i * 4 + 1] +
                         a[2 * 4 + j] * b[i * 4 + 2] + a[3 * 4 + j] * b[i * 4 + 3];
      }
    }
    return out;
  }
  function translate(m, x, y, z) {
    m[12] = x; m[13] = y; m[14] = z;
    return m;
  }

  // ---------------------------------------------------------------- rendering
  var prims = null;

  function upload(parsed) {
    var g = parsed.json, bin = parsed.bin;
    var list = buildPrimitives(g, bin);
    var totalTris = 0;
    list.forEach(function (p) {
      totalTris += (p.idx ? p.idx.length : p.pos.length / 3) / 3;
      p.vboPos = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, p.vboPos);
      gl.bufferData(gl.ARRAY_BUFFER, p.pos, gl.STATIC_DRAW);
      if (p.nrm) {
        p.vboNrm = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, p.vboNrm);
        gl.bufferData(gl.ARRAY_BUFFER, p.nrm, gl.STATIC_DRAW);
      }
      if (p.idx) {
        p.ibo = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, p.idx, gl.STATIC_DRAW);
      }
      // bounds for auto-framing
      var min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
      for (var i = 0; i < p.pos.length; i += 3) {
        for (var k = 0; k < 3; k++) {
          if (p.pos[i + k] < min[k]) min[k] = p.pos[i + k];
          if (p.pos[i + k] > max[k]) max[k] = p.pos[i + k];
        }
      }
      p.min = min; p.max = max;
    });
    prims = { list: list, tris: totalTris };
    host.setAttribute("data-mesh-tris", String(totalTris));
  }

  var model = mat4(), proj = mat4(), mvp = mat4(), tmp = mat4();
  var fitRadius = 1, fitMin = [0, 0, 0], fitMax = [0, 0, 0];
  var t0 = 0;

  // Fraction of the canvas the object should span on its LIMITING axis.
  // The hero is a wide band on desktop and a short strip on mobile, so target
  // a fill that reads at both rather than one fixed camera distance.
  var FILL = 0.86;

  function computeFit() {
    if (!prims) return;
    var min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
    prims.list.forEach(function (p) {
      for (var k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p.min[k]);
        max[k] = Math.max(max[k], p.max[k]);
      }
    });
    fitMin = min;
    fitMax = max;
    var radius = 0;
    for (var k = 0; k < 3; k++) {
      radius = Math.max(radius, Math.abs(max[k]), Math.abs(min[k]));
    }
    fitRadius = radius || 1;
  }

  /* Project the bounding box through the same rotation the model will use, so
     framing is based on what the object actually covers on screen rather than
     on its bounding sphere. A flat board is far wider than it is thick, and a sphere
     fit wastes most of the frame. */
  function projectedHalfExtents(yaw, pitch, s) {
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var cx = Math.cos(pitch), sx = Math.sin(pitch);
    var rx = 0, ry = 0;
    for (var i = 0; i < 8; i++) {
      var x = (i & 1 ? fitMax[0] : fitMin[0]) * s;
      var y = (i & 2 ? fitMax[1] : fitMin[1]) * s;
      var z = (i & 4 ? fitMax[2] : fitMin[2]) * s;
      // rotX(pitch)
      var y1 = y * cx - z * sx;
      var z1 = y * sx + z * cx;
      // rotY(yaw)
      var x2 = x * cy + z1 * sy;
      rx = Math.max(rx, Math.abs(x2));
      ry = Math.max(ry, Math.abs(y1));
    }
    return { rx: rx, ry: ry };
  }

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    var h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function draw(now) {
    var reduce = stillFrame;
    var t = reduce ? 0 : (now - t0) / 1000;

    resize();
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    var aspect = canvas.width / canvas.height;
    var fovy = Math.PI / 5.4;
    perspective(proj, fovy, aspect, 0.1, 100);

    // The asset is a flat PCB lying in XZ with its COMPONENT side facing +Y (that
// orientation is baked into the GLB, not applied here).
//
// rotX(theta) in this file maps (0,1,0) -> (0, cos, sin). The camera looks along
// -Z and sees whatever faces +Z, so showing the component side requires
// theta = +PI/2 to point +Y at the camera. A little LESS than PI/2 keeps it a
// three-quarter view instead of dead flat-on. The earlier value, -1.02, pointed
// the face AWAY from the camera and showed the board nearly edge-on, which is
// what made it read as a diagonal sliver.
    var yaw = turn - 0.30 + (reduce ? 0 : Math.sin(t * 0.18) * 0.10);
    var pitch = (tilt ? 0.71 : 1.26) + (reduce ? 0 : Math.sin(t * 0.14) * 0.030);
    var bob = reduce ? 0 : Math.sin(t * 0.5) * 0.006;

    // ONE normalisation only. The model is unitless, so scale it to unit radius
    // exactly once; the camera is then placed by how much of the frame that
    // scaled object covers. Scaling here AND fitting on fitRadius would
    // double-normalise and shrink the object to a speck (that was a real bug).
    var s = 1 / fitRadius;

    // Distance needed so the rotated bounding box covers FILL of the limiting axis.
    var halfY = fovy / 2;
    var halfX = Math.atan(Math.tan(halfY) * aspect);
    var pe = projectedHalfExtents(yaw, pitch, s);
    var distY = pe.ry / (Math.tan(halfY) * FILL);
    var distX = pe.rx / (Math.tan(halfX) * FILL);
    var camZ = Math.max(distY, distX, 0.001) * (zoom ? 0.84 : 1.06);

    identity(model);
    mul(tmp, rotX(mat4(), pitch), model);
    mul(model, rotY(mat4(), yaw), tmp);
    mul(model, scale(mat4(), s), model);

    // camera sits back along +z looking at origin, offset by the bob
    translate(tmp, 0, -bob, -camZ);
    mul(mvp, proj, tmp);
    mul(mvp, mvp, model);

    gl.useProgram(prog);
    gl.uniformMatrix4fv(U.mvp, false, mvp);
    gl.uniformMatrix4fv(U.model, false, model);
    gl.uniform3fv(U.key, new Float32Array([-0.4, 0.72, 0.62]));
    gl.uniform3fv(U.fill, new Float32Array([0.8, -0.35, 0.45]));
    var shade = shadeFor();
    gl.uniform1f(U.ambient, shade.ambient);
    gl.uniform1f(U.rim, shade.rim);
    gl.uniform1f(U.opacity, shade.opacity);

    prims.list.forEach(function (p) {
      gl.uniform3fv(U.color, new Float32Array(p.color));
      gl.bindBuffer(gl.ARRAY_BUFFER, p.vboPos);
      gl.enableVertexAttribArray(A.pos);
      gl.vertexAttribPointer(A.pos, 3, gl.FLOAT, false, 0, 0);
      if (p.vboNrm) {
        gl.bindBuffer(gl.ARRAY_BUFFER, p.vboNrm);
        gl.enableVertexAttribArray(A.nrm);
        gl.vertexAttribPointer(A.nrm, 3, gl.FLOAT, false, 0, 0);
      }
      if (p.ibo) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.ibo);
        var comp = p.idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
        if (comp === gl.UNSIGNED_INT && !gl.getExtension("OES_element_index_uint")) {
          comp = gl.UNSIGNED_SHORT;
        }
        gl.drawElements(gl.TRIANGLES, p.idx.length, comp, 0);
      } else {
        gl.drawArrays(gl.TRIANGLES, 0, p.pos.length / 3);
      }
    });
  }

  // ------------------------------------------------------------------ lifecycle
  var running = true, visible = true, rafId = 0, drew = false;
  var stillFrame = !!(window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  function loop(now) {
    rafId = 0;
    if (!running || !visible || document.hidden || !prims) return;
    if (stillFrame) {
      // Reduced motion: draw ONE frame and stop scheduling. Re-requesting the
      // same frame forever pins a core on software rasterisers (the animation
      // never changes, so the redraw is pure waste).
      if (drew) return;
    }
    try {
      draw(now);
      if (!drew) {
        drew = true;
        if (controls) controls.hidden = false;
        // Only now is it honest to hide the fallback: a frame has been drawn.
        host.setAttribute("data-mesh", "webgl");
        if (fallback) fallback.setAttribute("aria-hidden", "true");
        if (fallback) fallback.style.opacity = "0";
      }
    } catch (e) {
      running = false;
      if (controls) controls.hidden = true;
      fail("draw: " + e.message);
      return;
    }
    if (stillFrame) return;   // no further frames
    rafId = requestAnimationFrame(loop);
  }

  var controls = document.getElementById("inspect");
  var turn = 0, tilt = false, zoom = false;
  function refresh() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (running && visible && !document.hidden && prims) {
      drew = false;
      rafId = requestAnimationFrame(loop);
    }
  }
  function updateView(action) {
    if (action === "left") turn -= 0.24;
    if (action === "right") turn += 0.24;
    if (action === "tilt") tilt = !tilt;
    if (action === "zoom") zoom = !zoom;
    if (action === "reset") { turn = 0; tilt = zoom = false; }
    if (controls) {
      controls.querySelector('[data-view="tilt"]').setAttribute("aria-pressed", String(tilt));
      controls.querySelector('[data-view="zoom"]').setAttribute("aria-pressed", String(zoom));
    }
    refresh();
  }
  if (controls) controls.addEventListener("click", function (e) {
    if (e.target.dataset.view) updateView(e.target.dataset.view);
  });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      refresh();
    }, { threshold: 0.02 }).observe(canvas);
  }
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("resize", refresh);
  if (window.matchMedia) {
    var motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (motion.addEventListener) motion.addEventListener("change", function (e) {
      stillFrame = e.matches;
      refresh();
    });
  }

  /* Load the model OFF the critical path.
     The 4.6 MB GLB must never compete with the hero's text and the poster for
     bandwidth or main-thread time, so the fetch waits until the page is idle
     (requestIdleCallback, with a timeout fallback) and only then starts. The
     poster is already visible at that point, so LCP is the poster, not the mesh.
     The board is never downscaled to save bytes - geometry is untouched; only the
     START of the transfer is deferred. */
  /* Race control for rapid selection changes.
     Two independent guards, because they cover different failure modes:
       1. AbortController cancels the in-flight bytes, so a superseded multi-MB
          download stops consuming bandwidth instead of landing later.
       2. A generation counter is checked at EVERY async boundary (and in the
          failure path). Abort is cooperative and racy - a fetch that already
          resolved can still deliver - so a stale generation must be rejected even
          if abort did not fire in time. Stale FAILURES are rejected too, or an
          aborted older request would overwrite the newest selection with an error
          poster.
     Also guards the initial idle load, so fast swiping cannot kick a second one. */
  var loadGen = 0;
  var inflight = null;

  function releaseGeometry() {
    if (!prims) return;
    prims.list.forEach(function (p) {
      if (p.vboPos) gl.deleteBuffer(p.vboPos);
      if (p.vboNrm) gl.deleteBuffer(p.vboNrm);
      if (p.ibo) gl.deleteBuffer(p.ibo);
    });
    prims = null;
  }

  function cancelInflight() {
    if (inflight) {
      try { inflight.abort(); } catch (e) { /* already settled */ }
      inflight = null;
    }
  }

  function startLoad() {
    var myGen = ++loadGen;
    cancelInflight();

    var ctrl = ("AbortController" in window) ? new window.AbortController() : null;
    inflight = ctrl;

    fetch(SRC, { credentials: "same-origin", signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        if (myGen !== loadGen) throw { stale: true };   // superseded mid-flight
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.arrayBuffer();
      })
      .then(function (buf) {
        if (myGen !== loadGen) return;                  // superseded during read
        var parsed;
        try { parsed = parseGLB(buf); }
        catch (e) { if (myGen === loadGen) fail("parse: " + e.message); return; }
        try { releaseGeometry(); upload(parsed); }
        catch (e) { if (myGen === loadGen) fail("upload: " + e.message); return; }
        if (myGen !== loadGen) return;
        inflight = null;
        computeFit();
        t0 = performance.now();
        refresh();
      })
      .catch(function (e) {
        if (e && e.stale) return;                       // superseded: stay quiet
        if (myGen !== loadGen) return;                  // STALE FAILURE: ignore
        inflight = null;
        if (e && e.name === "AbortError") return;       // cancelled on purpose
        fail("fetch: " + (e && e.message));
      });
  }

  var initialScheduled = false;

  function scheduleLoad() {
    // Guard the initial idle load: 'load' plus a readyState check could otherwise
    // both fire, and a fast swipe could add a third. Only one scheduled start is
    // allowed; dshHeroMeshShow bypasses this deliberately via startLoad().
    if (initialScheduled) return;
    initialScheduled = true;
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(function () { startLoad(); }, { timeout: 1600 });
    } else {
      setTimeout(function () { startLoad(); }, 900);
    }
  }

  // Wait for the first paint AND for the poster to be decoded, so the fallback is
  // genuinely on screen before several megabytes start moving.
  if (document.readyState === "complete") {
    scheduleLoad();
  } else {
    window.addEventListener("load", scheduleLoad, { once: true });
  }

  /* Selector hook. The page calls this to show a different genuine board.
     Nothing is prefetched: the previous model's GPU buffers are released and the
     new one starts loading only when this is called, so two full boards are never
     resident at once. */
  window.dshHeroMeshShow = function (src) {
    if (!src || src === SRC) return;
    SRC = src;
    stillFrame = !!(window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    // Cancel whatever is in flight and release the old geometry BEFORE the next
    // fetch, so only the selected asset is ever resident.
    cancelInflight();
    releaseGeometry();
    if (controls) controls.hidden = true;
    updateView("reset");
    drew = false;
    host.setAttribute("data-mesh", "pending");
    host.setAttribute("data-mesh-tris", "0");
    if (fallback) { fallback.style.opacity = "1"; fallback.setAttribute("aria-hidden", "false"); }
    startLoad();
  };
})();