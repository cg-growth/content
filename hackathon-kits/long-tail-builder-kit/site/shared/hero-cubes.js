// Hero: the Long Tail key visual in 3D. A green Coingecko cube and a purple Solana cube start apart,
// get pulled together like magnets, then float. Click or drag to split them; let go and they snap back.
// three.js r128 (UMD) from cdnjs. Cube look is a custom shader that matches the KV: crisp bevels,
// lime/green and violet faces with darker centers and neon rims (cyan top-right, magenta bottom-left).
//
//   <div class="hero-cubes" data-hero-cubes></div>
//   import { mountHeroCubes } from "./shared/hero-cubes.js"; mountHeroCubes(el);

const THREE_URL = "https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js";
const GECKO_SVG = new URL("../assets/CG-Symbol.svg", import.meta.url).href;

// Colors sampled from the V4 key visual
const PALETTES = {
  green: { light: "#b4ec10", dark: "#278a00", core: "#0b4500", rimA: "#e4ff45", rimB: "#7cf51e" },
  purple: { light: "#8b3dff", dark: "#4a14c8", core: "#22086e", rimA: "#43f0ff", rimB: "#ff3cf2" },
};

const VERT = `
  varying vec3 vPos;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  void main() {
    vPos = position;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;

const FRAG = `
  uniform vec3 uLight, uDark, uCore, uRimA, uRimB;
  uniform vec3 uLightDir;
  uniform float uHalf, uPulse;
  varying vec3 vPos;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  void main() {
    vec3 p = vPos / uHalf;
    vec3 a = abs(p);
    vec2 uv = a.x > a.y && a.x > a.z ? p.yz : (a.y > a.z ? p.xz : p.xy);
    float edge = max(abs(uv.x), abs(uv.y));
    float rim = smoothstep(0.62, 0.98, edge);
    float core = 1.0 - smoothstep(0.0, 0.85, length(uv));
    vec3 n = normalize(vNormalW);
    vec3 l = normalize(uLightDir);
    vec3 v = normalize(vViewDir);
    float shade = clamp(dot(n, l) * 0.5 + 0.55, 0.0, 1.0);
    vec3 face = mix(uDark, uLight, shade);
    face = mix(face, uCore, core * (1.0 - shade) * 0.75);
    face *= mix(0.78, 1.06, clamp(p.y * 0.5 + 0.5, 0.0, 1.0));   // top-lit, deeper toward the base
    float dir = clamp((p.x + p.y) * 0.5 + 0.5, 0.0, 1.0);
    vec3 rimCol = mix(uRimB, uRimA, smoothstep(0.25, 0.85, dir));
    vec3 col = mix(face, rimCol, rim * 0.85);
    float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.4);
    col += rimCol * fres * 0.55;
    vec3 h = normalize(l + v);
    col += vec3(1.0) * pow(max(dot(n, h), 0.0), 48.0) * 0.25;
    col += rimCol * uPulse * 0.35;
    gl_FragColor = vec4(col, 1.0);
  }`;

function loadThree() {
  if (window.THREE) return Promise.resolve(window.THREE);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = THREE_URL;
    s.async = true;
    s.onload = () => (window.THREE ? resolve(window.THREE) : reject(new Error("three.js missing")));
    s.onerror = () => reject(new Error("three.js failed to load"));
    document.head.appendChild(s);
  });
}

function webglOK() {
  try {
    const c = document.createElement("canvas");
    return !!(window.WebGLRenderingContext && (c.getContext("webgl") || c.getContext("experimental-webgl")));
  } catch { return false; }
}

export async function mountHeroCubes(host) {
  if (!host) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!webglOK()) return fallback(host);
  let THREE;
  try { THREE = await loadThree(); } catch { return fallback(host); }

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  host.appendChild(renderer.domElement);
  renderer.domElement.setAttribute("aria-hidden", "true");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.set(0, 0.1, 8.4);

  const group = new THREE.Group();
  scene.add(group);

  const SIZE = 1.6, RADIUS = 0.075;
  const geo = roundedBox(THREE, SIZE, RADIUS, 6);
  const lightDir = new THREE.Vector3(-0.35, 0.85, 0.55);

  const green = makeCube(THREE, geo, SIZE, PALETTES.green, lightDir);
  const purple = makeCube(THREE, geo, SIZE, PALETTES.purple, lightDir);
  group.add(green.mesh, purple.mesh);

  const geckoTex = await svgTexture(THREE, GECKO_SVG, 512).catch(() => null);
  green.logo = geckoTex ? decal(THREE, geckoTex, SIZE * 0.64, SIZE / 2 + 0.004) : null;
  if (green.logo) green.mesh.add(green.logo);
  purple.logo = decal(THREE, solanaTexture(THREE, 512), SIZE * 0.6, SIZE / 2 + 0.004);
  purple.mesh.add(purple.logo);

  const haloG = halo(THREE, "rgba(150,255,40,0.5)"); haloG.scale.set(4.4, 4.4, 1); scene.add(haloG);
  const haloP = halo(THREE, "rgba(170,70,255,0.5)"); haloP.scale.set(4.4, 4.4, 1); scene.add(haloP);
  const shadow = shadowPlane(THREE); shadow.position.set(0, -1.95, -0.4); scene.add(shadow);

  // resting pose (matches the KV): gecko face angled left, Solana face angled right, touching
  const REST = {
    g: { p: new THREE.Vector3(-0.8, 0.14, 0), r: new THREE.Vector3(0.48, -0.74, 0.14) },
    p: { p: new THREE.Vector3(0.82, -0.12, 0.3), r: new THREE.Vector3(0.42, 0.7, -0.12) },
  };
  const body = (rest) => ({ rest, dp: new THREE.Vector3(), v: new THREE.Vector3(), dr: new THREE.Vector3(), w: new THREE.Vector3() });
  const G = body(REST.g), P = body(REST.p);

  // intro: like the reference video, they start apart and get pulled together
  if (!reduce) {
    G.dp.set(-2.6, 0.9, -0.6); G.dr.set(0.9, -1.6, 0.6);
    P.dp.set(2.6, -0.8, -0.6); P.dr.set(-0.8, 1.5, -0.5);
  }

  const pointer = { x: 0, y: 0, tx: 0, ty: 0, down: false, yaw: 0, pitch: 0, vy: 0, vp: 0 };
  let pulse = 0, wasApart = !reduce;

  function split(s = 1) {
    G.v.add(new THREE.Vector3(-6.5 * s, 2.2 * s * (Math.random() - 0.3), 1.2 * s));
    P.v.add(new THREE.Vector3(6.5 * s, -2.2 * s * (Math.random() - 0.3), 1.2 * s));
    G.w.add(new THREE.Vector3(rand(4, 7) * s, rand(-9, -5) * s, rand(-3, 3) * s));
    P.w.add(new THREE.Vector3(rand(-7, -4) * s, rand(5, 9) * s, rand(-3, 3) * s));
    wasApart = true;
  }

  const canvas = renderer.domElement;
  canvas.style.touchAction = "pan-y";
  canvas.addEventListener("pointerdown", (e) => {
    pointer.down = true;
    canvas.setPointerCapture?.(e.pointerId);
    host.classList.add("grabbing");
    if (!reduce) split(1);
  });
  canvas.addEventListener("pointermove", (e) => {
    const r = host.getBoundingClientRect();
    pointer.tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    pointer.ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
    if (pointer.down && e.pointerType === "mouse") {
      pointer.vy += (e.movementX || 0) * 0.0035;
      pointer.vp += (e.movementY || 0) * 0.0025;
    }
  });
  const release = () => { pointer.down = false; host.classList.remove("grabbing"); };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerleave", () => { pointer.tx = 0; pointer.ty = 0; });

  function resize() {
    const w = host.clientWidth || 1, h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.position.z = w / h < 1 ? 8.4 / Math.max(w / h, 0.62) : 8.4;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(host);
  resize();

  let visible = true, raf = 0, last = performance.now();
  const t0 = last;

  function stepBody(b, dt, hold) {
    // magnetic spring: pulls back to rest, a little underdamped so it snaps and settles.
    // while held, a push keeps them apart instead.
    const k = hold ? 6 : 22, c = hold ? 2.2 : 5.2, kr = hold ? 5 : 16, cr = hold ? 1.6 : 4.4;
    if (hold && b.dp.lengthSq() > 1e-4) b.v.addScaledVector(b.dp.clone().normalize(), 6 * dt);
    b.v.addScaledVector(b.dp, -k * dt).multiplyScalar(Math.max(0, 1 - c * dt));
    b.dp.addScaledVector(b.v, dt);
    b.w.addScaledVector(b.dr, -kr * dt).multiplyScalar(Math.max(0, 1 - cr * dt));
    b.dr.addScaledVector(b.w, dt);
  }

  function apply(b, mesh, t, phase) {
    const bob = reduce ? 0 : Math.sin(t * 1.15 + phase) * 0.06;
    const sway = reduce ? 0 : Math.sin(t * 0.5 + phase) * 0.05;
    mesh.position.set(b.rest.p.x + b.dp.x, b.rest.p.y + b.dp.y + bob, b.rest.p.z + b.dp.z);
    mesh.rotation.set(b.rest.r.x + b.dr.x, b.rest.r.y + b.dr.y + sway, b.rest.r.z + b.dr.z);
  }

  function frame(now) {
    const dt = Math.min(0.033, (now - last) / 1000);
    last = now;
    const t = (now - t0) / 1000;

    if (!reduce) {
      stepBody(G, dt, pointer.down);
      stepBody(P, dt, pointer.down);
      pointer.x += (pointer.tx - pointer.x) * 0.06;
      pointer.y += (pointer.ty - pointer.y) * 0.06;
      pointer.yaw += pointer.vy; pointer.pitch += pointer.vp;
      pointer.vy *= 0.9; pointer.vp *= 0.9;
      if (!pointer.down) { pointer.yaw *= 0.94; pointer.pitch *= 0.94; }
      group.rotation.y = pointer.x * 0.2 + pointer.yaw + Math.sin(t * 0.25) * 0.04;
      group.rotation.x = pointer.y * 0.1 + pointer.pitch;
    }
    apply(G, green.mesh, t, 0);
    apply(P, purple.mesh, t, 1.9);

    // logos fade while the cubes are apart, then the pair flashes when they reconnect
    const apart = Math.min(1, (G.dp.length() + P.dp.length()) / 1.4);
    if (green.logo) green.logo.material.opacity = 1 - apart;
    purple.logo.material.opacity = 1 - apart;
    if (wasApart && apart < 0.06) { pulse = 1; wasApart = false; }
    if (apart > 0.5) wasApart = true;
    pulse *= 0.92;
    green.mat.uniforms.uPulse.value = pulse;
    purple.mat.uniforms.uPulse.value = pulse;

    haloG.position.set(green.mesh.position.x - 0.15, green.mesh.position.y, -1.3);
    haloP.position.set(purple.mesh.position.x + 0.15, purple.mesh.position.y, -1.3);
    haloG.material.opacity = haloP.material.opacity = 0.42 + pulse * 0.35;
    shadow.material.opacity = 0.5 * (1 - apart * 0.6);
    shadow.scale.set(1 + apart * 0.5, 1, 1);

    renderer.render(scene, camera);
    if (visible && !document.hidden && !reduce) raf = requestAnimationFrame(frame);
  }

  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    cancelAnimationFrame(raf);
    if (visible) { last = performance.now(); raf = requestAnimationFrame(frame); }
  });
  io.observe(host);
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(raf);
    if (!document.hidden && visible) { last = performance.now(); raf = requestAnimationFrame(frame); }
  });
  host.classList.add("ready");
  raf = requestAnimationFrame(frame);
}

// ---------- helpers ----------
const rand = (a, b) => a + Math.random() * (b - a);

// Box with slightly rounded edges: push each vertex out from an inner box by the radius.
function roundedBox(THREE, size, radius, seg) {
  const g = new THREE.BoxGeometry(size, size, size, seg, seg, seg);
  const pos = g.attributes.position, nor = g.attributes.normal;
  const inner = size / 2 - radius;
  const v = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    c.set(Math.max(-inner, Math.min(inner, v.x)), Math.max(-inner, Math.min(inner, v.y)), Math.max(-inner, Math.min(inner, v.z)));
    n.copy(v).sub(c);
    if (n.lengthSq() > 1e-9) {
      n.normalize();
      v.copy(c).addScaledVector(n, radius);
      pos.setXYZ(i, v.x, v.y, v.z);
      nor.setXYZ(i, n.x, n.y, n.z);
    }
  }
  pos.needsUpdate = true; nor.needsUpdate = true;
  return g;
}

function makeCube(THREE, geo, size, pal, lightDir) {
  const col = (h) => new THREE.Color(h);
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      uLight: { value: col(pal.light) }, uDark: { value: col(pal.dark) }, uCore: { value: col(pal.core) },
      uRimA: { value: col(pal.rimA) }, uRimB: { value: col(pal.rimB) },
      uLightDir: { value: lightDir }, uHalf: { value: size / 2 }, uPulse: { value: 0 },
    },
  });
  return { mesh: new THREE.Mesh(geo, mat), mat };
}

function decal(THREE, tex, w, z) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, w),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0 })
  );
  m.position.z = z;
  return m;
}

function svgTexture(THREE, url, px) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = c.height = px;
      c.getContext("2d").drawImage(img, 0, 0, px, px);
      const t = new THREE.CanvasTexture(c);
      t.anisotropy = 4;
      resolve(t);
    };
    img.onerror = reject;
    img.src = url;
  });
}

function solanaTexture(THREE, px) {
  const c = document.createElement("canvas");
  c.width = c.height = px;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  const bar = (y, flip) => {
    const h = px * 0.14, w = px * 0.64, skew = px * 0.12, x = (px - w) / 2;
    ctx.beginPath();
    if (!flip) { ctx.moveTo(x + skew, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w - skew, y + h); ctx.lineTo(x, y + h); }
    else { ctx.moveTo(x, y); ctx.lineTo(x + w - skew, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x + skew, y + h); }
    ctx.closePath(); ctx.fill();
  };
  bar(px * 0.22, false); bar(px * 0.43, true); bar(px * 0.64, false);
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

function halo(THREE, color) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, color); g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.42 }));
}

function shadowPlane(THREE) {
  const c = document.createElement("canvas");
  c.width = 512; c.height = 128;
  const ctx = c.getContext("2d");
  const lin = ctx.createLinearGradient(80, 0, 432, 0);
  lin.addColorStop(0, "rgba(140,255,40,0.85)"); lin.addColorStop(0.45, "rgba(80,50,130,1)"); lin.addColorStop(1, "rgba(190,80,255,0.85)");
  ctx.filter = "blur(18px)";
  ctx.fillStyle = lin;
  ctx.beginPath(); ctx.ellipse(256, 64, 190, 26, 0, 0, Math.PI * 2); ctx.fill();
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(4.4, 1.1),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, opacity: 0.5 })
  );
  m.rotation.x = -Math.PI / 2.6;
  return m;
}

function fallback(host) {
  host.classList.add("ready", "fallback");
  host.innerHTML = '<div class="cube-fallback g"></div><div class="cube-fallback p"></div>';
}
