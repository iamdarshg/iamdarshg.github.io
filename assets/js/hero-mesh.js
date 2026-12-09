/* Hero presentation mesh viewer - self-contained.
 *
 * Deliberately NOT three.js: the page's only external script is `marked`, and a
 * full 3D library would be ~600 KB for one 56 KB object. This file parses the
 * GLB itself and draws it with a few hundred lines of raw WebGL.
 *
 * The model is an ORIGINAL presentation-only mesh (assets/models/
 * glide-presentation.glb). It is not a CAD export and not the earlier
 * ducted-fan design. See scripts/make-hero-mesh.py for provenance.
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

  var HOST_ID = "hero-mesh";
  var SRC = "/assets/models/glide-presentation.glb";

  var host = document.getElementById(HOST_ID);
  if (!host) return;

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
    "uniform vec3 uColor; uniform vec3 uKey; uniform vec3 uFill; uniform float uOpacity;",
    "void main(){",
    "  vec3 n = normalize(vN);",
    "  float d = max(dot(n, normalize(uKey)), 0.0);",
    "  float f = max(dot(n, normalize(uFill)), 0.0) * 0.45;",
    "  vec3 c = uColor * (0.34 + 0.72 * d) + vec3(0.16,0.34,0.52) * f;",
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
    opacity: gl.getUniformLocation(prog, "uOpacity"),
  };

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
  var FILL = 0.80;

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
     on its bounding sphere. A glider is ~8x wider than it is tall, and a sphere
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
    var reduce = window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

    // gentle reveal rotation, then a slow drift; still when reduced-motion
    var yaw = -0.72 + (reduce ? 0 : Math.sin(t * 0.20) * 0.20);
    var pitch = -0.34 + (reduce ? 0 : Math.sin(t * 0.15) * 0.045);
    var bob = reduce ? 0 : Math.sin(t * 0.5) * 0.012;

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
    var camZ = Math.max(distY, distX, 0.001) * 1.06;  // small safety margin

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
    gl.uniform1f(U.opacity, 1.0);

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

  function loop(now) {
    if (!running || !visible || !prims) return;
    try {
      draw(now);
      if (!drew) {
        drew = true;
        // Only now is it honest to hide the fallback: a frame has been drawn.
        host.setAttribute("data-mesh", "webgl");
        if (fallback) fallback.setAttribute("aria-hidden", "true");
        if (fallback) fallback.style.opacity = "0";
      }
    } catch (e) {
      running = false;
      fail("draw: " + e.message);
      return;
    }
    rafId = requestAnimationFrame(loop);
  }

  // Do not burn GPU when the hero is scrolled away or the tab is hidden.
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible && running && prims) rafId = requestAnimationFrame(loop);
    }, { threshold: 0.02 }).observe(canvas);
  }
  document.addEventListener("visibilitychange", function () {
    visible = !document.hidden;
    if (visible && running && prims) rafId = requestAnimationFrame(loop);
  });

  fetch(SRC, { credentials: "same-origin" })
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.arrayBuffer();
    })
    .then(function (buf) {
      var parsed;
      try { parsed = parseGLB(buf); }
      catch (e) { fail("parse: " + e.message); return; }
      try { upload(parsed); } catch (e) { fail("upload: " + e.message); return; }
      computeFit();
      t0 = performance.now();
      rafId = requestAnimationFrame(loop);
    })
    .catch(function (e) { fail("fetch: " + (e && e.message)); });
})();