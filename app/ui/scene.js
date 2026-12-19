// The 3D jets. Everything is drawn by code; the only library is three.js r128 (MIT licence).
// If the 3D picture can't start, the app still sends and receives files.
window.Jets = { sync() {}, states: () => [] };
(() => {
const $ = id => document.getElementById(id);
if (!window.THREE) return;
const T = THREE;
const V = (x, y, z = 0) => new T.Vector3(x, y, z);
const col = hex => new T.Color(hex).convertSRGBToLinear();
const hdr = (r, g, b) => new T.Color(r, g, b);
let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const U = { time: { value: 0 } };

// ---------- Renderer ----------
const renderer = new T.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = T.NoToneMapping;           // ACES tone mapping happens in the last pass instead
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
$('scene').appendChild(renderer.domElement);
const scene = new T.Scene();
scene.fog = new T.FogExp2(0xffffff, 0.0026);
const camera = new T.PerspectiveCamera(40, 1, 0.5, 1400);

// ---------- Sky and light ----------
const deg = T.MathUtils.degToRad;
const toward = (az, el) => V(Math.cos(deg(az)) * Math.cos(deg(el)), Math.sin(deg(el)), Math.sin(deg(az)) * Math.cos(deg(el)));
const SUN = toward(13, 10.5), LIGHT = toward(42, 21);
const NOISE = `
  float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  vec2 grad(vec2 p){ float a = 6.2832 * hash(p); return vec2(cos(a), sin(a)); }
  float noise(vec2 p){ vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float a = dot(grad(i), f), b = dot(grad(i + vec2(1,0)), f - vec2(1,0)), c = dot(grad(i + vec2(0,1)), f - vec2(0,1)), d = dot(grad(i + vec2(1,1)), f - vec2(1,1));
    return 0.5 + 0.95 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y); }
  float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * noise(p); p = mat2(0.8, 0.6, -0.6, 0.8) * p * 2.03 + 17.1; a *= 0.5; } return s; }
`;
function makeSky(forLight) {
  return new T.Mesh(new T.SphereGeometry(1000, 48, 32), new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false,
    uniforms: { sun: { value: SUN }, time: U.time },
    vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 d; uniform vec3 sun; uniform float time; ${NOISE}
      void main(){
        vec3 v = normalize(d);
        float h = v.y, s = max(dot(v, sun), 0.0), side = 0.5 + 0.5 * dot(normalize(v.xz), normalize(sun.xz));
        vec3 low = mix(vec3(0.30, 0.40, 0.56), vec3(1.15, 0.55, 0.25), side * side);
        vec3 c = mix(low, vec3(0.10, 0.23, 0.44), smoothstep(0.0, 0.24, h));
        c = mix(c, vec3(0.012, 0.035, 0.12), smoothstep(0.1, 0.6, h));
        c += vec3(1.0, 0.5, 0.2) * (pow(s, 7.0) * 0.28 + pow(s, 70.0) * 0.8);
        vec2 g = vec2(atan(v.z, v.x) * 95.0, h * 150.0), gi = floor(g);
        float star = step(0.965, hash(gi)) * smoothstep(0.32, 0.0, length(fract(g) - 0.5 - 0.3 * (vec2(hash(gi + 3.1), hash(gi + 7.7)) - 0.5)));
        c += (cameraPosition.y < 0.0 ? 0.0 : star) * vec3(0.9, 1.0, 1.25) * 1.5 * smoothstep(0.1, 0.4, h) * (1.0 - side * 0.7);
        for (int i = 0; i < 2; i++) {                 // a big ringed planet and a small moon
          vec3 at = i == 0 ? normalize(vec3(-0.66, 0.135, -0.72)) : normalize(vec3(0.93, 0.40, -0.42));
          float R = i == 0 ? 0.155 : 0.03, b = dot(v, at), disc = b * b - 1.0 + R * R, near = 9.0;
          vec3 light = normalize(vec3(0.75, 0.45, 0.5));
          if (disc > 0.0 && b > 0.0) {
            near = b - sqrt(disc);
            vec3 n = (v * near - at) / R;
            float day = max(dot(n, light), 0.0), bands = fbm(vec2(n.y * 5.0 + n.x * 1.6, n.x * 0.8 + float(i) * 9.0));
            vec3 land = i == 0 ? mix(vec3(0.75, 0.42, 0.30), vec3(0.95, 0.80, 0.66), smoothstep(0.35, 0.65, bands)) : vec3(0.75, 0.78, 0.85) * (0.6 + 0.6 * bands);
            float rim = pow(1.0 - max(dot(n, -v), 0.0), 3.0);
            vec3 lit = land * day * 1.25 + vec3(0.35, 0.6, 1.0) * rim * (0.15 + day) * 0.7;
            c = mix(c, c * 0.55 + lit, smoothstep(0.0, 0.0012, disc) * smoothstep(0.0, 0.16, h));
          }
          if (i == 0) {
            vec3 n = normalize(vec3(0.30, 0.90, 0.36));
            float k = dot(at, n) / dot(v, n), q = length(v * k - at) / R;
            float ring = smoothstep(1.3, 1.36, q) * (1.0 - smoothstep(2.15, 2.25, q)) * (0.35 + 0.65 * noise(vec2(q * 26.0, 1.0))) * (1.0 - 0.8 * smoothstep(0.03, 0.0, abs(q - 1.78)));
            if (k > 0.0 && k < near) c += vec3(0.95, 0.80, 0.66) * ring * 0.5 * smoothstep(0.0, 0.16, h);
          }
        }
        if (h > 0.02) {
          vec2 p = v.xz / (h + 0.13) * vec2(1.0, 1.9) + vec2(time * 0.006, 0.0);
          float n = fbm(p * 1.25), n2 = fbm(p * 1.25 + normalize(sun.xz) * 0.16);
          float cover = smoothstep(0.52, 0.74, n) * smoothstep(0.03, 0.17, h);
          float lit = clamp(0.45 + (n - n2) * 4.0, 0.0, 1.0);
          vec3 cloud = mix(vec3(0.13, 0.17, 0.29), vec3(1.15, 0.62, 0.42), lit) * (0.8 + 0.9 * pow(s, 5.0));
          c = mix(c, cloud, cover * 0.72);
        }
        ${forLight
          ? 'if (h < 0.0) c = mix(low * 0.6, vec3(0.05, 0.06, 0.06), smoothstep(0.0, 0.12, -h));'
          : 'c += vec3(34.0, 20.0, 9.0) * smoothstep(0.99935, 0.99965, s) * smoothstep(-0.01, 0.01, h);'}
        gl_FragColor = vec4(c, 1.0);
        ${forLight ? '#include <encodings_fragment>' : ''}
      }`
  }));
}
const sky = makeSky(false);
scene.add(sky);
const skyOnly = new T.Scene();
skyOnly.add(makeSky(true));
scene.environment = new T.PMREMGenerator(renderer).fromScene(skyOnly, 0, 0.1, 2000).texture;   // what shiny surfaces reflect
const sun = new T.DirectionalLight(hdr(1, 0.62, 0.36), 3.3);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -52, right: 52, top: 52, bottom: -52, near: 1, far: 260 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.05;
sun.shadow.radius = 2.4;
scene.add(sun, sun.target);
const fill = new T.DirectionalLight(hdr(0.5, 0.72, 1), 0.6);   // soft light so the side facing the camera isn't too dark
fill.position.set(10, 12, 40);
scene.add(fill);

// ---------- Helpers ----------
const mat = (hex, rough = 0.8, metal = 0, extra) =>
  new T.MeshStandardMaterial({ color: col(hex), roughness: rough, metalness: metal, ...extra });
function add(parent, geo, material, x = 0, y = 0, z = 0) {
  const m = new T.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  parent.add(m);
  return m;
}
const box = (w, h, d) => new T.BoxGeometry(w, h, d);
function canvasTexture(w, h, draw, data) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new T.CanvasTexture(c);
  if (!data) t.encoding = T.sRGBEncoding;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
const soft = (g, x, y, r, rgb, a) => {
  const f = g.createRadialGradient(x, y, 0, x, y, r);
  f.addColorStop(0, `rgba(${rgb},${a})`); f.addColorStop(0.5, `rgba(${rgb},${a * 0.35})`); f.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = f; g.fillRect(x - r, y - r, r * 2, r * 2);
};
// Joins many small shapes into one, so the graphics card has far less work
function merge(list) {
  const out = { position: [], normal: [], uv: [], color: [] };
  for (const [geo, matrix, tint] of list) {
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(matrix || new T.Matrix4());
    const n = g.attributes.position.count;
    for (const k of ['position', 'normal']) for (const v of g.attributes[k].array) out[k].push(v);
    if (g.attributes.uv) for (const v of g.attributes.uv.array) out.uv.push(v); else for (let i = 0; i < n * 2; i++) out.uv.push(0);
    if (tint) for (let i = 0; i < n; i++) out.color.push(...tint(g.attributes.position.getX(i), g.attributes.position.getY(i), g.attributes.position.getZ(i)));
    g.dispose();
  }
  const r = new T.BufferGeometry();
  for (const k in out) if (out[k].length) r.setAttribute(k, new T.Float32BufferAttribute(out[k], k === 'uv' ? 2 : 3));
  return r;
}
function bake(group) {
  group.updateMatrixWorld(true);
  const inv = group.matrixWorld.clone().invert(), sets = new Map(), old = [];
  group.traverse(m => {
    if (!m.isMesh || m.userData.live) return;
    if (!sets.has(m.material)) sets.set(m.material, []);
    sets.get(m.material).push([m.geometry, inv.clone().multiply(m.matrixWorld)]);
    old.push(m);
  });
  old.forEach(m => m.parent.remove(m));
  sets.forEach((list, material) => { add(group, merge(list), material).castShadow = !material.transparent; });
}

// ---------- Ground ----------
const grass = canvasTexture(1024, 1024, (g, w, h) => {
  g.fillStyle = '#5d6b3a'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 42000; i++) {
    g.fillStyle = ['rgba(70,86,42,.4)', 'rgba(128,128,72,.3)', 'rgba(52,66,36,.4)', 'rgba(146,136,84,.22)'][i % 4];
    g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 1.6, 2 + rnd() * 4);
  }
});
grass.wrapS = grass.wrapT = T.RepeatWrapping;
grass.repeat.set(100, 100);
const landMat = new T.MeshStandardMaterial({ map: grass, roughness: 1, envMapIntensity: 0.7 });
landMat.onBeforeCompile = s => {          // large soft patches, so the grass doesn't look like tiles
  s.vertexShader = 'varying vec2 vGround;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvGround = (modelMatrix * vec4(transformed, 1.0)).xz;');
  s.fragmentShader = 'varying vec2 vGround;\n' + NOISE + s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
    float big = fbm(vGround * 0.018), mid = fbm(vGround * 0.11 + 40.0);
    diffuseColor.rgb *= mix(vec3(0.34, 0.42, 0.40), vec3(0.78, 0.72, 0.60), smoothstep(0.28, 0.68, big)) * (0.72 + 0.56 * mid);`);
};
const land = add(scene, new T.PlaneGeometry(2800, 2800), landMat);
land.rotation.x = -Math.PI / 2;
land.castShadow = false;

const asphalt = canvasTexture(4096, 320, (g, w, h) => {
  g.fillStyle = '#26282b'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 60000; i++) {
    g.fillStyle = i % 2 ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.13)';
    g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 2);
  }
  for (let i = 0; i < 26; i++) soft(g, rnd() * w, rnd() * h, 60 + rnd() * 130, i % 2 ? '12,13,15' : '84,84,84', 0.22);
  g.fillStyle = 'rgba(0,0,0,.4)';
  for (let x = 0; x < w; x += 256) g.fillRect(x, 0, 2, h);
  g.fillRect(0, h * 0.33, w, 1.5); g.fillRect(0, h * 0.67, w, 1.5);
  for (let i = 0; i < 90; i++) {           // dark tyre marks where jets touch down
    const x = (i % 2 ? w * 0.12 : w * 0.6) + rnd() * w * 0.2;
    g.fillStyle = `rgba(6,6,7,${0.12 + rnd() * 0.2})`;
    g.fillRect(x, h / 2 + (rnd() > 0.5 ? 1 : -1) * (20 + rnd() * 12), 120 + rnd() * 320, 3 + rnd() * 3);
  }
  g.fillStyle = '#e9e5d8';
  g.fillRect(0, 12, w, 6); g.fillRect(0, h - 18, w, 6);
  for (let x = 420; x < w - 420; x += 190) g.fillRect(x, h / 2 - 3, 110, 6);
  for (const x0 of [60, w - 260]) for (let y = 34; y < h - 34; y += 25) if (Math.abs(y + 6 - h / 2) > 18) g.fillRect(x0, y, 200, 12);
  for (const x0 of [620, w - 740]) { g.fillRect(x0, h / 2 - 78, 120, 22); g.fillRect(x0, h / 2 + 56, 120, 22); }
  g.globalCompositeOperation = 'destination-out';
  g.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 9000; i++) { g.fillStyle = 'rgba(38,40,43,.5)'; g.fillRect(rnd() * w, rnd() * h, 2, 1.5); }   // worn paint
});
const glass = mat(0x5d7488, 0.08, 0.9, { emissive: col(0xffc07a), emissiveIntensity: 0.32 });
const concrete = mat(0x49535d, 0.45, 0.55);
const roofMat = mat(0x222a31, 0.4, 0.7);
const metal = mat(0xa5abb0, 0.25, 0.95);
const LANE = 14, MAX = 4;
// Wet surfaces mirror the jets, lights and sky: the scene is drawn once more from below the ground
const MIRROR = { pic: { value: null }, size: { value: new T.Vector2(1, 1) }, wet: { value: 1 } };
function wetLook(m) {
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, { mirror: MIRROR.pic, screen: MIRROR.size, wet: MIRROR.wet });
    s.vertexShader = 'varying vec2 vGround;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvGround = (modelMatrix * vec4(transformed, 1.0)).xz;');
    s.fragmentShader = 'varying vec2 vGround; uniform sampler2D mirror; uniform vec2 screen; uniform float wet;\n' + NOISE + s.fragmentShader.replace('#include <fog_fragment>', `
      float pool = smoothstep(0.40, 0.62, fbm(vGround * vec2(0.10, 0.22))), slant = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.5);
      vec2 rip = (vec2(noise(vGround * 2.6), noise(vGround * 2.6 + 31.0)) - 0.5) * mix(0.011, 0.0025, pool), at = gl_FragCoord.xy / screen;
      at = vec2(at.x, 1.0 - at.y) + rip;
      vec3 seen = texture2D(mirror, at).rgb * 0.4 + (texture2D(mirror, at + vec2(0.0, 0.006)).rgb + texture2D(mirror, at - vec2(0.0, 0.006)).rgb + texture2D(mirror, at + vec2(0.003, 0.0)).rgb) * 0.2;
      gl_FragColor.rgb = mix(gl_FragColor.rgb, min(seen, vec3(9.0)), wet * mix(0.10, 0.34, pool) + wet * slant * mix(0.22, 0.5, pool));
      #include <fog_fragment>`);
  };
  return m;
}
const runwayMat = wetLook(new T.MeshStandardMaterial({ map: asphalt, color: 0xa8b0b8, roughness: 0.6, envMapIntensity: 0.5 }));
const lampMat = new T.MeshBasicMaterial({ color: hdr(0.7, 3.4, 6) }), cyan = new T.MeshBasicMaterial({ color: hdr(0.3, 1.9, 3.6) }), warm = new T.MeshBasicMaterial({ color: hdr(5, 2.1, 0.6) });
function airport(name) {
  const root = new T.Group(), back = new T.Group(), strips = [];
  scene.add(root);
  for (let i = 0; i < MAX; i++) {
    const s = new T.Group();
    s.position.z = -i * LANE;
    const r = add(s, new T.PlaneGeometry(150, 11.5), runwayMat, 0, 0.03, 0);
    r.rotation.x = -Math.PI / 2;
    r.castShadow = false;
    const lamps = new T.InstancedMesh(new T.SphereGeometry(0.09, 8, 6), lampMat, 42), m = new T.Matrix4();
    for (let k = 0; k < 42; k++) lamps.setMatrixAt(k, m.makeTranslation(-75 + Math.floor(k / 2) * 7.5, 0.18, k % 2 ? 5.95 : -5.95));
    lamps.frustumCulled = false;
    for (const z of [-5.95, 5.95]) add(s, box(150, 0.03, 0.05), cyan, 0, 0.05, z).castShadow = false;
    s.add(lamps);
    root.add(s);
    strips.push(s);
  }
  add(back, new T.PlaneGeometry(64, 12), wetLook(mat(0x2b3036, 0.6)), 0, 0.02, -14).rotation.x = -Math.PI / 2;
  for (const x of [-15, 15]) {
    const r = new T.Shape();
    r.moveTo(-12, 0); r.lineTo(-12, 3.4); r.quadraticCurveTo(0, 10.5, 12, 3.4); r.lineTo(12, 0);
    add(back, new T.ExtrudeGeometry(r, { depth: 13, bevelEnabled: false, curveSegments: 40 }), concrete, x, 0, -35);
    add(back, box(17.6, 5, 0.16), roofMat, x, 2.5, -21.98);
    add(back, box(17, 4.6, 0.2), glass, x, 2.3, -21.92);
    for (let i = -4; i <= 4; i++) add(back, box(0.14, 4.6, 0.3), roofMat, x + i * 2.1, 2.3, -21.87);
    for (const k of [1.0, 0.82]) {                 // light bands around the hangar front
      const arc = new T.QuadraticBezierCurve3(V(-12.1, 3.4 * k, 0), V(0, 10.6 * k, 0), V(12.1, 3.4 * k, 0));
      add(back, new T.TubeGeometry(arc, 40, k === 1 ? 0.09 : 0.045, 8), k === 1 ? cyan : warm, x, 0.02, -21.85);
    }
    for (const s of [-1, 1]) add(back, box(0.14, 3.4, 0.14), cyan, x + s * 12.05, 1.7, -21.9);
    for (const y of [1.5, 3.1]) add(back, box(17, 0.08, 0.28), roofMat, x, y, -21.87);
  }
  const sign = canvasTexture(512, 128, (g, w, h) => {
    g.fillStyle = '#04121d'; g.fillRect(0, 0, w, h); g.strokeStyle = '#2fb4e8'; g.lineWidth = 6; g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = '#c9f1ff'; g.font = '600 66px "Segoe UI", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(name, w / 2, h / 2 + 4);
  });
  for (const x of [-3, 3]) add(back, box(0.2, 3, 0.2), metal, x, 1.5, -20.2);
  add(back, box(8.4, 2.3, 0.2), mat(0x16324f, 0.5), 0, 3.8, -20);
  add(back, new T.PlaneGeometry(8, 2), new T.MeshStandardMaterial({ map: sign, roughness: 0.5, emissiveMap: sign, emissive: hdr(1, 1, 1), emissiveIntensity: 1.1 }), 0, 3.8, -19.88);
  add(back, new T.CylinderGeometry(1.1, 1.6, 12, 32), concrete, 34, 6, -29);
  add(back, new T.CylinderGeometry(2.9, 1.2, 1.6, 32), concrete, 34, 12.6, -29);
  add(back, new T.CylinderGeometry(3.2, 2.7, 2, 32), glass, 34, 14.4, -29);
  add(back, new T.CylinderGeometry(3.3, 3.4, 0.4, 32), roofMat, 34, 15.6, -29);
  for (const [y, rad] of [[13.2, 2.75], [15.35, 3.32], [8, 1.55]]) add(back, new T.TorusGeometry(rad, 0.05, 8, 48).rotateX(Math.PI / 2), cyan, 34, y, -29);
  add(back, new T.CylinderGeometry(0.05, 0.05, 3, 8), metal, 34, 17.2, -29);
  add(back, new T.SphereGeometry(0.14, 10, 8), new T.MeshBasicMaterial({ color: hdr(8, 0.6, 0.4) }), 34, 18.8, -29);
  bake(back);
  root.add(back);
  return { root, lanes(n) { strips.forEach((s, i) => { s.visible = i < n; }); back.position.z = -(n - 1) * LANE; } };
}
const home = airport('Sender'), away = airport('Receiver');
home.root.position.x = -30;

// ---------- Trees and distant hills (they repeat, so the flight can last as long as needed) ----------
const TILE = 400, forests = [], hills = [];
const mtx = (x, y, z, sx, sy = sx, sz = sx, ry = 0) => new T.Matrix4().compose(V(x, y, z), new T.Quaternion().setFromAxisAngle(V(0, 1, 0), ry), V(sx, sy, sz));
const shade = (x, y) => { const k = Math.min(1, 0.36 + Math.max(0, y) * 0.3); return [k, k, k * 0.96]; };
const pine = merge([0, 1, 2, 3].map(i => [new T.ConeGeometry(0.86 - i * 0.19, 1.25, 9, 1, true), mtx(0, 1.05 + i * 0.62, 0, 1, 1, 1, i), shade]));
const leafMat = mat(0xffffff, 0.95, 0, { vertexColors: true, envMapIntensity: 0.8, side: T.DoubleSide }), bark = mat(0x4a3b2e, 1);
const trunk = new T.CylinderGeometry(0.08, 0.15, 1.1, 6).translate(0, 0.5, 0);
const shadeTex = canvasTexture(64, 64, g => soft(g, 32, 32, 31, '0,0,0', 1));
const shadeMat = new T.MeshBasicMaterial({ map: shadeTex, transparent: true, depthWrite: false, opacity: 0.6, color: 0x000000, fog: false });
const pines = [0x1c2f2a, 0x22362c, 0x182a28].map(col);
// Distant city: towers with lit windows
const windows = wrapTex(canvasTexture(256, 256, (g, w, h) => {
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  for (let y = 4; y < h; y += 8) for (let x = 4; x < w; x += 8) if (rnd() < 0.3) { g.fillStyle = ['#ffd9a0', '#ffc27a', '#a8dcff', '#6f86a0'][Math.floor(rnd() * 4)]; g.globalAlpha = 0.3 + rnd() * 0.7; g.fillRect(x, y, 5, 3); }
}));
function wrapTex(t) { t.wrapS = t.wrapT = T.RepeatWrapping; return t; }
const towerMat = mat(0x1b232c, 0.35, 0.75, { emissiveMap: windows, emissive: hdr(1, 1, 1), emissiveIntensity: 1.7 });
seed = 401;
const blocks = [], lines = [];
for (let i = 0; i < 46; i++) {
  const left = i < 30, x = rnd() * TILE, z = left ? -150 - rnd() * 80 : 130 + rnd() * 70, tall = 16 + Math.pow(rnd(), 2) * 78, wide = 5 + rnd() * 9, sides = [4, 6, 24][i % 3];
  const tiers = tall > 40 ? 3 : 2;
  for (let k = 0; k < tiers; k++) {
    const h = tall / tiers, w0 = wide * (1 - k * 0.26), g = new T.CylinderGeometry(w0 * 0.86, w0, h, sides, 1), uv = g.attributes.uv;
    for (let q = 0; q < uv.count; q++) uv.setXY(q, uv.getX(q) * 3, uv.getY(q) * h / 22 + k * 0.3);
    blocks.push([sides < 24 ? g.toNonIndexed() : g, mtx(x, h * (k + 0.5), z, 1, 1, 1, i)]);
    if (i % 2 || k === tiers - 1) lines.push([new T.CylinderGeometry(w0 * 0.89, w0 * 0.89, 0.35, sides, 1), mtx(x, h * (k + 1), z, 1, 1, 1, i)]);
  }
  blocks.push([new T.CylinderGeometry(0.1, 0.35, tall * 0.3, 6), mtx(x, tall * 1.15, z, 1)]);
}
blocks.forEach(b => { if (!b[0].index) b[0].computeVertexNormals(); });
const CITY = merge(blocks), CITY_LIGHTS = merge(lines);
for (let c = 0; c < 3; c++) {
  seed = 77;
  const g = new T.Group(), N = 150;
  const sets = [[pine, pines], [pine, pines]].map(([geo, tints]) => ({ m: new T.InstancedMesh(geo, leafMat, N), tints }));
  const stems = new T.InstancedMesh(trunk, bark, N * 2), dark = new T.InstancedMesh(new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), shadeMat, N * 2);
  const turn = -Math.atan2(LIGHT.z, LIGHT.x);
  for (let i = 0; i < N * 2; i++) {
    const far = Math.pow(rnd(), 1.5) * 95, x = rnd() * TILE, z = rnd() < 0.5 ? -86 - far : 46 + far, s = 1.9 + rnd() * 1.8, set = sets[i % 2], tall = s * (i % 2 ? 1.25 : 1.1);
    set.m.setMatrixAt(i >> 1, mtx(x, 0, z, s, tall, s, rnd() * 6));
    set.m.setColorAt(i >> 1, set.tints[i % set.tints.length]);
    stems.setMatrixAt(i, mtx(x, 0, z, s));
    dark.setMatrixAt(i, mtx(x - LIGHT.x * tall * 2.6, 0.05, z - LIGHT.z * tall * 2.6, tall * 7.5, 1, s * 2.4, turn));
  }
  const all = [sets[0].m, sets[1].m, stems, dark];
  all.forEach(m => { m.frustumCulled = false; });
  const city = new T.Mesh(CITY, towerMat), cityLights = new T.Mesh(CITY_LIGHTS, cyan);
  city.frustumCulled = cityLights.frustumCulled = false;
  g.add(...all, city, cityLights);
  g.userData.trees = all;
  scene.add(g);
  forests.push(g);
}
const horizon = new T.Color(), FLAT = V(SUN.x, 0, SUN.z).normalize();
function horizonColor(x, z, out) {           // same colour as the sky shader, so haze and sky melt together
  const k = Math.pow(0.5 + 0.5 * (x * FLAT.x + z * FLAT.z), 2);
  return out.setRGB(0.30 + 0.85 * k, 0.40 + 0.15 * k, 0.56 - 0.31 * k);
}
[[-250, 24, 0.42, 1, [0.05, 0.08, 0.13]], [-320, 46, 0.6, 2.3, [0.07, 0.12, 0.2]], [-400, 74, 0.76, 4.1, [0.10, 0.17, 0.29]]].forEach(([z, h, haze, o, base]) => {
  const make = (vx, vz) => {
    const pos = [], color = [], idx = [], hz = horizonColor(vx, vz, new T.Color());
    for (let i = 0; i <= 500; i++) {
      const x = -900 + i * 3.6;
      let y = 0.5 + 0.24 * Math.sin(x * 0.013 + o) + 0.13 * Math.sin(x * 0.031 + o * 2);
      y += 0.07 * Math.abs(Math.sin(x * 0.07 + o * 3)) + 0.035 * Math.sin(x * 0.19 + o) + 0.018 * Math.sin(x * 0.47 + o * 5);
      [[y * h, haze], [y * h * 0.45, haze + (1 - haze) * 0.45], [-6, 1]].forEach(([yy, k]) => {
        pos.push(x, yy, 0);
        color.push(base[0] + (hz.r - base[0]) * k, base[1] + (hz.g - base[1]) * k, base[2] + (hz.b - base[2]) * k);
      });
      if (i < 500) for (const r of [0, 1]) { const a = i * 3 + r; idx.push(a, a + 1, a + 3, a + 1, a + 4, a + 3); }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(color, 3));
    g.setIndex(idx);
    const m = new T.Mesh(g, new T.MeshBasicMaterial({ vertexColors: true, fog: false, side: T.DoubleSide }));
    m.frustumCulled = false;
    scene.add(m);
    return m;
  };
  const side = make(0, -1), front = make(1, 0);
  side.position.z = z;
  front.rotation.y = -Math.PI / 2;
  hills.push({ side, front, d: -z + 130 });
});
function moveScenery(x) {
  land.position.x = Math.round(x / 28) * 28;
  const tile = Math.floor(x / TILE);
  forests.forEach((g, i) => { g.position.x = (tile + i - 1) * TILE; });
  hills.forEach(h => { h.side.position.x = x - Math.max(-300, Math.min(300, x * 0.12)); h.front.position.x = x + h.d; });
}

// ---------- Fighter jet (nose points along +z) ----------
const COLORS = ['#1f5fa8', '#b8432f', '#c58a1c', '#2f7d5b'];
const NEON = [[0.25, 1.5, 5.5], [6, 0.6, 0.3], [5, 2.2, 0.25], [0.35, 4.6, 1.5]];      // glowing version of each receiver's colour
// Panel lines, rivets and slight wear for the metal skin
const cuts = [0, 0.17, 0.31, 0.5, 0.64, 0.83].map(x => ({ x, y: [0, 1, 2, 3].map(i => (i + 0.2 + rnd() * 0.6) / 4) }));
function panels(g, w, h, line, rivet) {
  cuts.forEach((c, i) => {
    const next = (cuts[i + 1] || { x: 1 }).x;
    g.fillStyle = line;
    g.fillRect(c.x * w, 0, 2.4, h);
    c.y.forEach(y => g.fillRect(c.x * w, y * h, (next - c.x) * w, 2.4));
    g.fillStyle = rivet;
    for (let k = 0; k < h; k += 15) g.fillRect(c.x * w + 7, k, 2, 2);
    c.y.forEach(y => { for (let k = c.x * w; k < next * w; k += 15) g.fillRect(k, y * h + 7, 2, 2); });
  });
}
const wrap = t => { t.wrapS = t.wrapT = T.RepeatWrapping; return t; };
const paintTex = wrap(canvasTexture(1024, 1024, (g, w, h) => {
  g.fillStyle = '#e4e7ea'; g.fillRect(0, 0, w, h);
  cuts.forEach((c, i) => c.y.forEach((y, k) => {
    const next = (cuts[i + 1] || { x: 1 }).x, tone = 205 + Math.floor(rnd() * 45);
    g.fillStyle = `rgba(${tone},${tone + 2},${tone + 5},.75)`;
    g.fillRect(c.x * w, y * h, (next - c.x) * w, ((c.y[k + 1] || 1) - y) * h);
  }));
  for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(70,74,80,${rnd() * 0.07})`; g.fillRect(rnd() * w, rnd() * h, 2 + rnd() * 4, 30 + rnd() * 120); }
  panels(g, w, h, 'rgba(48,54,62,.75)', 'rgba(90,96,104,.5)');
}));
const roughTex = wrap(canvasTexture(512, 512, (g, w, h) => {
  g.fillStyle = 'rgb(180,180,180)'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 160; i++) { const v = 130 + Math.floor(rnd() * 110); g.fillStyle = `rgba(${v},${v},${v},.22)`; g.fillRect(rnd() * w, rnd() * h, 12 + rnd() * 70, 12 + rnd() * 90); }
  panels(g, w, h, 'rgb(250,250,250)', 'rgb(230,230,230)');
}, true));
const bumpTex = wrap(canvasTexture(1024, 1024, (g, w, h) => { g.fillStyle = '#999'; g.fillRect(0, 0, w, h); panels(g, w, h, '#222', '#c4c4c4'); }, true));
const paint = (hex, rough, metalness) => mat(hex, rough, metalness, { map: paintTex, roughnessMap: roughTex, bumpMap: bumpTex, bumpScale: 0.012, side: T.DoubleSide, envMapIntensity: 1.15 });
const skinMat = paint(0x9aa6b1, 0.5, 0.8), deepMat = paint(0x47515b, 0.52, 0.8);
const edgeMat = mat(0x7d8993, 0.24, 0.95, { side: T.DoubleSide, envMapIntensity: 1.2 });
const black = mat(0x07090b, 0.85, 0, { side: T.DoubleSide }), rubber = mat(0x141517, 0.85), cabin = mat(0x1a1e22, 0.8), helmet = mat(0xe8e6df, 0.25);
const burnt = mat(0x57504a, 0.36, 0.95, { side: T.DoubleSide }), burntDark = mat(0x2a2827, 0.42, 0.9, { side: T.DoubleSide });
const canopyMat = new T.MeshPhysicalMaterial({ color: col(0x8a5a1c), roughness: 0.03, metalness: 0.8, clearcoat: 1, clearcoatRoughness: 0.02, transparent: true, opacity: 0.86, envMapIntensity: 1.9, depthWrite: false, side: T.DoubleSide });
const lamp = (r, g, b) => new T.MeshBasicMaterial({ color: hdr(r, g, b) });
const redLamp = lamp(9, 0.5, 0.3), greenLamp = lamp(0.4, 7, 1.6), whiteLamp = lamp(5, 5, 4.6);

// Smooth body made by joining cross-sections: [z, half width, half height, centre height, boxiness]
function loft(rows, R = 80, S = 48) {
  const A = new T.CatmullRomCurve3(rows.map(r => V(r[1], r[2], r[3]))), B = new T.CatmullRomCurve3(rows.map(r => V(r[0], r[4], 0)));
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= R; i++) {
    const a = A.getPoint(i / R), b = B.getPoint(i / R), e = 2 / b.y;
    for (let j = 0; j <= S; j++) {
      const t = j / S * Math.PI * 2 - Math.PI / 2, c = Math.cos(t), s = Math.sin(t);
      pos.push(Math.max(0.001, a.x) * Math.sign(c) * Math.pow(Math.abs(c), e), Math.max(0.001, a.y) * Math.sign(s) * Math.pow(Math.abs(s), e) + a.z, b.x);
      uv.push(j / S * 2, b.x * 0.25);
      if (i < R && j < S) { const k = i * (S + 1) + j; idx.push(k, k + 1, k + S + 1, k + 1, k + S + 2, k + S + 1); }
    }
  }
  return finish(pos, uv, idx);
}
function finish(pos, uv, idx) {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
// Real wing shape: round front edge, sharp back edge. Each end is [x, front z, back z, thickness]; from/to pick part of it
function foil(side, a, b, { span = [0, 1], chord = [0, 1], grow = 0 } = {}) {
  const pos = [], uv = [], idx = [], N = 14, K = 8, ring = N * 2 + 1;
  const curve = c => 2.97 * Math.sqrt(c) - 1.26 * c - 3.516 * c * c + 2.843 * c * c * c - 1.036 * c * c * c * c;
  for (let i = 0; i <= K; i++) {
    const s = span[0] + (span[1] - span[0]) * i / K, m = n => a[n] + (b[n] - a[n]) * s;
    for (let j = 0; j < ring; j++) {
      const q = Math.abs(j - N) / N, c = chord[0] + (chord[1] - chord[0]) * q * q, up = j < N ? 1 : -1;
      const x = side * m(0), z = m(1) + (m(2) - m(1)) * c, y = j === N ? 0 : up * (curve(c) * m(3) * 0.5 + grow);
      pos.push(x, y, z + (j === N && chord[0] === 0 ? grow : 0));
      uv.push(x * 0.25, z * 0.25);
      if (i < K && j < ring - 1) { const k = i * ring + j; idx.push(k, k + 1, k + ring, k + 1, k + ring + 1, k + ring); }
    }
  }
  return finish(pos, uv, idx);
}
const ridged = (g, n, depth) => {              // metal petals around the nozzle
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), k = 1 + depth * Math.pow(Math.abs(Math.sin(Math.atan2(y, x) * n / 2)), 0.35) - depth;
    p.setXY(i, x * k, y * k);
  }
  g.computeVertexNormals();
  return g;
};
const lathe = (rows, seg = 64) => new T.LatheGeometry(rows.map(a => new T.Vector2(...a)), seg).rotateX(Math.PI / 2);
const WING = [[0.95, 2.3, -2.9, 0.24], [4.9, -2.55, -3.5, 0.05]], REAR = [[0.9, -3.3, -4.7, 0.1], [2.5, -4.6, -5.15, 0.035]], FIN = [[0.15, -1.9, -4.3, 0.13], [2.2, -3.9, -4.75, 0.04]];
const GEO = {
  body: loft([[6.6, 0.02, 0.015, -0.05, 1.6], [5.6, 0.2, 0.11, -0.03, 1.5], [4.4, 0.42, 0.26, 0.02, 1.5], [3.2, 0.66, 0.42, 0.06, 1.6], [2.0, 0.95, 0.5, 0.08, 1.8],
    [0.8, 1.2, 0.5, 0.06, 2.1], [-0.8, 1.35, 0.46, 0.03, 2.3], [-2.6, 1.3, 0.4, 0, 2.4], [-4.2, 1.05, 0.36, 0, 2.6]], 100, 64),
  nose: loft([[6.64, 0.022, 0.019, -0.05, 1.6], [6.2, 0.1, 0.06, -0.044, 1.55], [5.9, 0.155, 0.09, -0.037, 1.5]], 16, 40),
  spine: loft([[1.5, 0.08, 0.08, 0.52, 2], [0.8, 0.2, 0.2, 0.5, 2.2], [-0.8, 0.2, 0.17, 0.45, 2.2], [-2.6, 0.12, 0.1, 0.42, 2], [-3.9, 0.03, 0.03, 0.38, 2]], 40, 24),
  canopy: loft([[4.05, 0.02, 0.02, 0.3, 2], [3.7, 0.18, 0.2, 0.36, 2], [3.0, 0.335, 0.43, 0.42, 2], [2.2, 0.365, 0.52, 0.45, 2], [1.4, 0.3, 0.42, 0.46, 2], [0.6, 0.1, 0.16, 0.5, 2]], 50, 48),
  deck: loft([[3.85, 0.02, 0.02, 0.36, 2], [3.5, 0.2, 0.16, 0.4, 2], [2.9, 0.32, 0.2, 0.44, 2], [2.1, 0.35, 0.2, 0.5, 2], [1.4, 0.28, 0.18, 0.52, 2], [0.8, 0.08, 0.08, 0.52, 2]], 24, 24),
  intake: loft([[2.1, 0.25, 0.39, 0, 6], [1.2, 0.31, 0.43, 0, 6], [0.2, 0.31, 0.43, 0, 4.5], [-1.2, 0.2, 0.34, 0, 3]], 40, 48),
  lip: loft([[2.14, 0.262, 0.402, 0, 6], [2.08, 0.268, 0.408, 0, 6], [1.98, 0.266, 0.406, 0, 6]], 6, 48),
  collar: lathe([[0.47, 0.15], [0.48, 0], [0.47, -0.28]]),
  petals: ridged(lathe([[0.465, -0.26], [0.45, -0.5], [0.385, -0.8], [0.315, -1.02]], 144), 18, 0.035),
  inside: ridged(lathe([[0.3, -1.0], [0.34, -0.75], [0.39, -0.4], [0.36, -0.1]], 144), 18, 0.05),
  flame: new T.CylinderGeometry(0.05, 0.27, 1, 32, 20, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2)
};
const flameMat = core => new T.ShaderMaterial({
  transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide,
  uniforms: { time: U.time, power: { value: 0 }, core: { value: core } },
  vertexShader: `varying float v; varying vec3 n, e; uniform float time, power;
    void main(){ v = uv.y; vec3 p = position;
      p.xy *= 1.0 + 0.5 * sin(v * 3.1) * (0.5 + 0.12 * power) + 0.05 * sin(time * 60.0 + v * 18.0);
      vec4 m = modelViewMatrix * vec4(p, 1.0); n = normalMatrix * normal; e = -m.xyz; gl_Position = projectionMatrix * m; }`,
  fragmentShader: `varying float v; varying vec3 n, e; uniform float time, power, core; ${NOISE}
    void main(){
      float face = pow(abs(dot(normalize(n), normalize(e))), 1.4), full = smoothstep(0.6, 2.6, power);
      float rough = 0.7 + 0.6 * noise(vec2(v * 9.0 - time * 26.0, core * 7.0));
      vec3 blue = vec3(0.3, 1.1, 4.2), orange = vec3(3.6, 1.1, 0.2);
      vec3 c = mix(blue, orange, smoothstep(0.1, 0.5, v + 0.12 * (rough - 1.0)));
      float a = face * pow(clamp(1.0 - v, 0.0, 1.0), 1.5) * smoothstep(0.0, 0.04, v) * rough;
      float rings = pow(0.5 + 0.5 * cos(v * 34.0), 3.0) * (1.0 - smoothstep(0.1, 0.75, v));
      c = mix(c, vec3(3.2, 3.0, 4.2), core * rings * 0.8);
      gl_FragColor = vec4(c * a * (0.35 + 1.15 * full) * (1.0 + core * 0.9), 1.0);
    }`
});
const glowTex = canvasTexture(128, 128, g => soft(g, 64, 64, 62, '255,255,255', 1));
const numbers = ['01', '02', '03', '04'].map(t => canvasTexture(128, 96, g => {
  g.fillStyle = '#c4ced6'; g.font = '700 72px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, 64, 52);
}));

// Thin smoke trails: flat ribbons that always turn toward the camera
const POINTS = 64;
function makeTrail() {
  const g = new T.BufferGeometry(), idx = [], edge = [];
  for (let i = 0; i < POINTS; i++) { edge.push(-1, 1); if (i < POINTS - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2); }
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(POINTS * 6), 3));
  g.setAttribute('alpha', new T.BufferAttribute(new Float32Array(POINTS * 2), 1));
  g.setAttribute('edge', new T.Float32BufferAttribute(edge, 1));
  g.setIndex(idx);
  const m = new T.Mesh(g, new T.ShaderMaterial({
    transparent: true, depthWrite: false, side: T.DoubleSide,
    vertexShader: 'attribute float alpha, edge; varying float a, s; void main(){ a = alpha; s = edge; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying float a, s; void main(){ gl_FragColor = vec4(vec3(1.0, 0.9, 0.82), a * (1.0 - s * s)); }'
  }));
  m.frustumCulled = false;
  scene.add(m);
  return { m, pts: [] };
}
const tmpA = V(0, 0), tmpB = V(0, 0), tmpC = V(0, 0);
function updateTrail(tr, point, strength, dt) {
  const pts = tr.pts, first = pts[0];
  if (first && (point.x < first.p.x - 1 || Math.abs(point.x - first.p.x) > 90)) pts.length = 0;
  pts.forEach(q => { q.age += dt; });
  pts.unshift({ p: point.clone(), age: 0, s: strength });
  if (pts.length > POINTS) pts.length = POINTS;
  const pos = tr.m.geometry.attributes.position, al = tr.m.geometry.attributes.alpha;
  let any = false;
  for (let i = 0; i < POINTS; i++) {
    const q = pts[Math.min(i, pts.length - 1)], r = pts[Math.min(i + 1, pts.length - 1)], l = pts[Math.max(0, Math.min(i, pts.length - 1) - 1)];
    tmpA.copy(l.p).sub(r.p); tmpB.copy(camera.position).sub(q.p);
    tmpC.crossVectors(tmpA, tmpB);
    if (tmpC.lengthSq() > 1e-8) tmpC.normalize();
    tmpC.multiplyScalar(0.035 + q.age * 0.13);
    pos.setXYZ(i * 2, q.p.x - tmpC.x, q.p.y - tmpC.y, q.p.z - tmpC.z);
    pos.setXYZ(i * 2 + 1, q.p.x + tmpC.x, q.p.y + tmpC.y, q.p.z + tmpC.z);
    const a = i >= pts.length - 1 ? 0 : q.s * Math.pow(Math.max(0, 1 - q.age / 1.05), 1.5) * (1 - i / POINTS) * Math.min(1, i / 2);
    al.setX(i * 2, a); al.setX(i * 2 + 1, a);
    if (a > 0.004) any = true;
  }
  pos.needsUpdate = al.needsUpdate = true;
  tr.m.visible = any;
}

function makeJet(index) {
  const root = new T.Group(), body = new T.Group(), color = mat(COLORS[index], 0.3, 0.45, { side: T.DoubleSide });
  const hull = new T.Group(), wingL = new T.Group(), wingR = new T.Group(), tail = new T.Group(), gear = new T.Group(), flames = [], hot = [];
  const neon = new T.MeshBasicMaterial({ color: hdr(...NEON[index]), side: T.DoubleSide });
  const decal = new T.MeshStandardMaterial({ map: numbers[index], transparent: true, roughness: 0.5, side: T.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  add(hull, GEO.body, skinMat);
  add(hull, GEO.nose, deepMat);
  add(hull, GEO.spine, skinMat);
  // Cockpit: glass, metal frames, seat and pilot
  add(hull, GEO.deck, cabin);
  add(hull, box(0.3, 0.42, 0.14), cabin, 0, 0.72, 1.78).rotation.x = -0.25;
  add(hull, new T.SphereGeometry(0.13, 20, 16), helmet, 0, 0.8, 2.1);
  add(hull, new T.SphereGeometry(0.115, 20, 16), black, 0, 0.795, 2.135);
  add(hull, box(0.34, 0.2, 0.3), cabin, 0, 0.6, 2.95);
  add(hull, box(0.16, 0.14, 0.012), glass, 0, 0.74, 2.92).rotation.x = -0.5;
  add(hull, GEO.canopy, canopyMat);
  add(hull, box(0.02, 0.2, 0.3), skinMat, 0, 0.72, 0.2);
  add(hull, new T.CircleGeometry(0.05, 14), black, 0.36, 0.3, 3.55).rotation.y = 1.2;
  for (const z of [-0.2, -1.4]) add(hull, box(0.5, 0.012, 0.08), black, 0, 0.625 + (z + 0.2) * 0.035, z);
  add(hull, box(0.05, 0.03, 2.2), neon, 0, 0.64, -0.55).rotation.x = -0.035;
  [1, -1].forEach(s => {
    add(hull, box(0.018, 0.022, 2.45), neon, s * 0.437, 0.022, 4.4).rotation.y = -s * 0.19;      // light along the nose edge
    add(hull, box(0.03, 0.03, 2.1), neon, s * 0.62, 0.43, -1.7).rotation.x = -0.04;
    add(hull, new T.TorusGeometry(0.485, 0.022, 8, 48), neon, s * 0.47, 0, -4.2);
    add(hull, GEO.intake, deepMat, s * 0.86, -0.2, 0);
    add(hull, GEO.lip, edgeMat, s * 0.86, -0.2, 0);
    add(hull, box(0.46, 0.74, 0.05), black, s * 0.86, -0.2, 1.95);
    add(hull, box(0.36, 0.02, 0.03), neon, s * 0.86, -0.5, 2.16);
    add(hull, foil(s, [0.5, 4.2, 0.2, 0.05], [1.25, 1.75, 0.2, 0.05]), skinMat, 0, 0.1, 0);          // blended wing root
    add(hull, foil(s, [0.4, -2.6, -4.0, 0.06], [0.95, -3.2, -4.0, 0.03]), deepMat, 0, 0, 0).rotation.z = -s * 1.1;   // lower fins
    add(hull, GEO.collar, burnt, s * 0.47, 0, -4.05);
    add(hull, GEO.petals, burnt, s * 0.47, 0, -4.05);
    add(hull, GEO.inside, burntDark, s * 0.47, 0, -4.05);
    const ember = new T.Mesh(new T.CircleGeometry(0.34, 32), new T.MeshBasicMaterial({ color: 0x000000, side: T.DoubleSide, fog: false }));
    ember.position.set(s * 0.47, 0, -4.5);
    ember.userData.live = true;
    hull.add(ember);
    hot.push(ember.material.color);

    const w = s > 0 ? wingL : wingR;
    add(w, foil(s, ...WING), skinMat, 0, 0.08, 0);
    add(w, foil(s, ...WING, { chord: [0, 0.07], span: [0.06, 0.97], grow: 0.006 }), edgeMat, 0, 0.08, 0);      // shiny front edge
    add(w, foil(s, ...WING, { chord: [0.8, 1], span: [0.05, 0.5], grow: 0.006 }), deepMat, 0, 0.08, 0);        // flap
    add(w, foil(s, ...WING, { chord: [0.76, 1], span: [0.54, 0.94], grow: 0.006 }), deepMat, 0, 0.08, 0);      // aileron
    add(w, foil(s, ...WING, { chord: [0, 0.018], span: [0.3, 0.985], grow: 0.013 }), neon, 0, 0.08, 0);       // light strip on the wing edge
    add(w, foil(s, [4.82, -2.4, -3.55, 0.05], [5.35, -3.1, -3.75, 0.02]), deepMat, 0, 0, 0).position.set(-s * 0.02, 0.08, 0);
    add(w, new T.SphereGeometry(0.05, 10, 8), s > 0 ? redLamp : greenLamp, s * 5.3, 0.1, -3.2);
    add(w, box(0.03, 0.012, 1.5), neon, s * 2.35, 0.155, -0.95);

    add(tail, foil(s, ...REAR), skinMat, 0, 0.05, 0);
    add(tail, foil(s, ...REAR, { chord: [0, 0.09], grow: 0.005 }), edgeMat, 0, 0.05, 0);
    const f = new T.Group();
    f.position.set(s * 0.86, 0.1, 0);
    f.rotation.z = Math.PI / 2 - s * 0.5;
    add(f, foil(1, ...FIN), skinMat);
    add(f, foil(1, ...FIN, { span: [0.76, 1.0], grow: 0.007 }), color);
    add(f, foil(1, ...FIN, { chord: [0, 0.07], span: [0, 0.76], grow: 0.006 }), edgeMat);
    add(f, foil(1, ...FIN, { chord: [0.96, 1], span: [0.15, 0.97], grow: 0.012 }), neon);
    add(f, foil(1, ...FIN, { chord: [0.74, 1], span: [0.12, 0.7], grow: 0.006 }), deepMat);
    for (const side of [1, -1]) {
      const n = add(f, new T.PlaneGeometry(0.62, 0.46), decal, 1.05, side * 0.085, -3.55);
      n.rotation.set(side * -Math.PI / 2, 0, side > 0 ? -Math.PI / 2 : Math.PI / 2);
    }
    add(f, box(0.06, 0.06, 0.5), deepMat, 2.21, 0, -4.4);
    add(f, new T.SphereGeometry(0.04, 10, 8), s > 0 ? whiteLamp : redLamp, 2.21, 0, -4.7);
    tail.add(f);

    for (const core of [0, 1]) {
      const m = new T.Mesh(GEO.flame, flameMat(core));
      m.position.set(s * 0.47, 0, -5.0);
      m.userData.live = true;
      hull.add(m);
      flames.push({ m, size: core ? 0.55 : 1, long: core ? 0.62 : 1 });
    }
    const glow = new T.Sprite(new T.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: T.AdditiveBlending, fog: false }));
    glow.position.set(s * 0.47, 0, -5.15);
    hull.add(glow);
    flames.push({ m: glow, glow: true });
  });
  [[0, 3.1, 0.17], [0.85, -0.9, 0.24], [-0.85, -0.9, 0.24]].forEach(([x, z, r]) => {
    add(gear, new T.CylinderGeometry(0.05, 0.05, 0.9, 14), edgeMat, x, -0.75, z);
    add(gear, new T.CylinderGeometry(0.028, 0.028, 0.6, 10), metal, x, -0.7, z + 0.2).rotation.x = 0.6;
    add(gear, box(0.02, 0.4, 0.5), skinMat, x + (x < 0 ? -0.16 : 0.16), -0.66, z);
    for (const o of x ? [0] : [-0.09, 0.09]) {
      add(gear, new T.CylinderGeometry(r, r, x ? 0.17 : 0.09, 28), rubber, x + o, -1.35 + r, z).rotation.z = Math.PI / 2;
      add(gear, new T.CylinderGeometry(r * 0.5, r * 0.5, x ? 0.19 : 0.105, 20), edgeMat, x + o, -1.35 + r, z).rotation.z = Math.PI / 2;
    }
  });
  add(gear, new T.SphereGeometry(0.06, 12, 8), whiteLamp, 0, -0.62, 3.22);
  const parts = [hull, wingL, wingR, tail];
  parts.concat(gear).forEach(p => { bake(p); body.add(p); });
  root.add(body);
  scene.add(root);
  return { index, root, body, hull, parts, gear, flames, hot, trails: [makeTrail(), makeTrail()], z: -index * LANE };
}
const fleet = [0, 1, 2, 3].map(makeJet);

// Everything that glows or trails behind a jet. It only looks at the jet's state and never changes it
const tip = V(0, 0);
function effects(j, dt) {
  const flick = 0.94 + Math.random() * 0.12, full = Math.min(1, j.power / 3.2);
  for (const f of j.flames) {
    f.m.visible = j.power > 0.2;
    if (f.glow) {
      f.m.scale.setScalar((0.7 + full * 1.7) * flick);
      f.m.material.color.setRGB(0.5 + full * 1.7, 0.4 + full * 0.35, 0.9 - full * 0.35).multiplyScalar(0.2 + full * 0.5);
    } else {
      f.m.material.uniforms.power.value = j.power;
      f.m.scale.set(f.size, f.size, Math.max(0.01, (0.5 + j.power * 1.75) * f.long * flick));
    }
  }
  const heat = Math.min(1.4, 0.06 + j.power * 0.5);
  j.hot.forEach(c => c.setRGB(3.6 * heat, 1.1 * heat, 0.3 * heat));
  const flying = j.state === 'fast' ? 0.42 : j.state === 'land' ? (j.land < 0.4 ? 0.42 : 0) : j.state === 'slow' ? 0.24 : j.state === 'takeoff' && j.root.position.y > 2.2 ? 0.26 : 0;
  j.root.updateMatrixWorld(true);
  j.trails.forEach((tr, i) => {
    tip.set(i ? -5.33 : 5.33, 0.08, -3.7);
    updateTrail(tr, j.body.localToWorld(tip), flying, dt);
  });
}

// ---------- Soft smoke (only used for a declined flight) ----------
const smokeTex = canvasTexture(128, 128, g => soft(g, 64, 64, 62, '255,255,255', 0.8));
const smoke = [];
function puff(pos, hex, size, grow, life, up, alpha) {
  const s = new T.Sprite(new T.SpriteMaterial({ map: smokeTex, color: col(hex), transparent: true, depthWrite: false, opacity: 0 }));
  s.position.copy(pos);
  scene.add(s);
  smoke.push({ s, size, grow, life, up, alpha, age: 0, drift: Math.random() * 0.8 });
}
function updateSmoke(dt) {
  for (let i = smoke.length - 1; i >= 0; i--) {
    const p = smoke[i], k = (p.age += dt) / p.life;
    if (k >= 1) { scene.remove(p.s); p.s.material.dispose(); smoke.splice(i, 1); continue; }
    p.s.position.y += p.up * dt;
    p.s.position.x += p.drift * dt;
    p.s.scale.setScalar(p.size + p.grow * p.age);
    p.s.material.opacity = p.alpha * Math.min(1, k * 8) * (1 - k);
  }
}

// ---------- Flight ----------
// Each receiver has its own jet. The real transfer decides what it does:
// wait = slow flight, fast = full speed, done = land, declined or failed = crash
const G = 1.38, ALT = 13, SLOW = 20, TOP = 200, UP_TIME = 5, GLIDE = 1.2, BRAKE = 3.2, STAGGER = 5, LAND_WAY = TOP * GLIDE + TOP * BRAKE / 2.7;
const UP = new T.CatmullRomCurve3([V(-66, G), V(-56, G), V(-46, G), V(-36, G), V(-24, 3.4), V(-10, 8.2), V(4, 11.8), V(14, ALT)]);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, host = $('scene');
let jets = [], clock = 0, awayX = 5000, latest = null, launches = 0;
const is = (...s) => jets.filter(j => s.includes(j.state));
const ease = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const slots = fleet.map(() => ({ id: null, round: null, phase: 'wait' }));

function aim(j, dy) { j.root.lookAt(j.root.position.x + 1, j.root.position.y + dy, j.root.position.z); }
function park(j) {            // back to the start of the home runway
  j.trails.forEach(tr => { tr.pts.length = 0; tr.m.visible = false; });
  j.parts.forEach(p => { j.body.add(p); p.position.set(0, 0, 0); p.rotation.set(0, 0, 0); p.scale.set(1, 1, 1); });
  j.body.rotation.set(0, 0, 0);
  Object.assign(j, { state: 'ground', land: 0, power: 0.1, down: 1, debris: null, timer: 0, t: 0, speed: 0, order: 0 });
  j.gear.visible = true;
  j.root.position.set(UP.points[0].x - j.index * STAGGER, G, j.z);
  aim(j, 0);
  effects(j, 0);
}
function showJets() {
  const last = Math.max(0, ...slots.map((s, i) => s.id === null ? 0 : i));
  fleet.forEach((j, i) => {
    const on = i === 0 || slots[i].id !== null;
    j.root.visible = on;
    j.parts.forEach(p => { p.visible = on; });
  });
  jets = fleet.filter((j, i) => i === 0 || slots[i].id !== null);
  home.lanes(last + 1);
  away.lanes(last + 1);
}
function sync(list) {
  let changed = false;
  slots.forEach((s, i) => {
    if (s.id === null || list.some(e => e.id === s.id)) return;
    if (['takeoff', 'slow', 'fast'].includes(fleet[i].state)) s.phase = 'failed';
    else if (!['land', 'falling'].includes(fleet[i].state) && fleet[i].t > 3) { s.id = s.round = null; park(fleet[i]); changed = true; }
  });
  for (const e of list) {
    let i = slots.findIndex(s => s.id === e.id);
    if (i < 0) {
      i = slots.findIndex(s => s.id === null);
      if (i < 0) continue;                        // more than 4 receivers: files still arrive, only the jet is missing
      slots[i].id = e.id; slots[i].round = null; changed = true;
    }
    const s = slots[i], j = fleet[i];
    if (s.round !== e.round) {
      if (['ground', 'arrived', 'crashed'].includes(j.state)) { if (j.state !== 'ground' && j.t < 2.5) continue; park(j); j.state = 'takeoff'; j.order = ++launches; }
      else if (['land', 'falling'].includes(j.state)) continue;      // finish this flight first
      s.round = e.round;
    }
    s.phase = e.phase;
  }
  if (changed) showJets();
}
function crash(j) {
  const c = j.root.position.clone(), push = [[0, 2, 0], [3, 5, -4], [-3, 4, 4], [-4, 6, 1]];
  j.gear.visible = false;
  j.debris = j.parts.map((p, i) => {
    scene.attach(p);
    return { p, v: V(push[i][0] + j.v.x * 0.35, push[i][1], push[i][2]), w: V(i, i * 0.7 - 1, 1.5 - i),
      rest: new T.Quaternion().setFromEuler(new T.Euler(0, Math.PI / 2 + [0.3, 1, -0.8, 2][i], [0.15, 0.1, -0.1, 0.9][i])) };
  });
  puff(c, 0xffa14d, 5, 9, 0.7, 1, 0.9);
  for (let i = 0; i < 6; i++) puff(c.clone().add(V((i - 2.5) * 0.9, i % 3, 0)), i % 2 ? 0x55595d : 0x83878a, 4, 2.4, 3.4, 1.6, 0.65);
  j.state = 'crashed';
  j.t = 0;
  latest = j;
}
function updateJet(j, dt) {
  const i = j.index, p = j.root.position, phase = slots[i].phase, stop = phase === 'declined' || phase === 'failed';
  let power = 0.1, down = 1, roll = 0;
  j.t += dt;
  if (j.state === 'takeoff') {
    if (phase !== 'wait') j.t += dt * 0.4;        // already answered: hurry up
    const u = Math.min(1, Math.pow(j.t / UP_TIME, 1.35)), q = UP.getPointAt(u), d = UP.getTangentAt(u);
    p.set(q.x - i * STAGGER, Math.max(G, q.y), j.z);
    aim(j, d.y / Math.max(0.2, d.x) + (p.y > G + 0.1 ? 0.05 : 0));
    power = 1.1; down = p.y > 4 ? 0 : 1;
    if (u >= 1) { j.state = 'slow'; j.t = 0; }
  } else if (j.state === 'slow') {
    p.x += SLOW * dt;
    p.y = ALT + Math.sin(j.t * 1.3) * 0.25;
    aim(j, 0.05);
    roll = Math.sin(j.t * 0.9) * 0.06;
    power = 0.45; down = 0;
    if (stop) { j.state = 'falling'; j.v = V(SLOW, 2, 1.5); }
    else if (phase !== 'wait') { j.state = 'fast'; j.t = 0; j.speed = SLOW; j.land = 0; }
  } else if (j.state === 'fast') {
    j.speed = Math.min(TOP, j.speed + (TOP - SLOW) * dt);
    p.x += j.speed * dt;
    p.y += (ALT - p.y) * Math.min(1, dt * 3);
    aim(j, 0.02);
    power = 3.6; down = 0;
    if (stop) { j.state = 'falling'; j.v = V(Math.min(j.speed, 60), 2, 1.5); }
    else if (phase === 'done' && j.speed === TOP && j.t > 1.6) { j.state = 'land'; j.t = 0; j.from = p.x; }
  } else if (j.state === 'land') {                // the file is complete, so the airport comes into view
    j.land = Math.min(1, Math.max(0, (j.t - GLIDE) / BRAKE));
    p.x = j.from + TOP * Math.min(GLIDE, j.t) + TOP * BRAKE / 2.7 * (1 - Math.pow(1 - j.land, 2.7));
    const left = j.from + LAND_WAY - p.x;
    p.y = G + (ALT - G) * ease((left - 34) / 170);
    aim(j, left > 204 ? 0.02 : 0.11 * ease((left - 14) / 30));
    power = j.land === 0 ? 3.6 : j.land < 0.3 ? 0.8 : 0.05;
    down = left < 170 ? 1 : 0;
    if (j.land === 1) { j.state = 'arrived'; j.t = 0; latest = j; }
  } else if (j.state === 'arrived') {
    p.x = awayX - i * STAGGER;
    power = 0;
  } else if (j.state === 'falling') {
    power = 0; down = 0;
    j.v.y -= 8 * dt;
    p.addScaledVector(j.v, dt);
    j.root.lookAt(p.clone().add(j.v));
    j.body.rotation.z -= 2.8 * dt;
    j.timer -= dt;
    if (j.timer <= 0) { puff(p, 0x5a5e62, 1.5, 1.8, 2, 0.4, 0.5); j.timer = 0.045; }
    if (p.y <= 1) { p.y = 1; crash(j); }
  } else if (j.state === 'crashed') {
    power = 0;
    for (const d of j.debris) {
      d.v.y -= 16 * dt;
      d.p.position.addScaledVector(d.v, dt);
      d.p.rotation.x += d.w.x * dt; d.p.rotation.y += d.w.y * dt; d.p.rotation.z += d.w.z * dt;
      if (d.grounded) d.p.quaternion.slerp(d.rest, 1 - Math.exp(-5 * dt));
      if (d.p.position.y < 0.6) {
        d.p.position.y = 0.6;
        d.v.set(d.v.x * 0.6, Math.abs(d.v.y) * 0.25, d.v.z * 0.6);
        d.w.multiplyScalar(0.5);
        d.grounded = true;
      }
    }
    j.timer -= dt;
    if (j.t < 5 && j.timer <= 0) { puff(p, 0x6b6f73, 2, 1.5, 3.4, 2.6, 0.45); j.timer = 0.22; }
  }
  if (j.state !== 'falling' && j.state !== 'crashed') j.body.rotation.z += (roll - j.body.rotation.z) * Math.min(1, dt * 4);
  j.power += (power - j.power) * Math.min(1, dt * (power > j.power ? 14 : 4));
  j.down += (down - j.down) * Math.min(1, dt * 5);
  j.gear.scale.y = Math.max(0.01, j.down);
  effects(j, dt);
}
function update(dt) {
  clock += dt;
  U.time.value = (U.time.value + dt) % 1000;
  jets.forEach(j => updateJet(j, dt));
  updateSmoke(dt);
}
// Show the most interesting jets: just finished, landing, crashing, full speed, starting, waiting
function whoToFollow() {
  const near = (list, lead, d) => list.filter(j => Math.abs(j.root.position.x - lead.root.position.x) < d);
  const landing = is('land'), falling = is('falling'), fast = is('fast'), early = is('takeoff', 'slow'), landed = is('arrived'), wreck = is('crashed');
  if (latest && latest.state === 'arrived' && latest.t < 1.2) return [landed, 'pack'];
  if (latest && latest.state === 'crashed' && latest.t < 2.5) return [[latest], 'fall'];
  if (landing.length) {
    const lead = landing.reduce((a, b) => b.t > a.t ? b : a);
    awayX = lead.from + LAND_WAY + lead.index * STAGGER;
    away.root.position.x = awayX - 12;
    landed.forEach(j => { j.root.position.x = awayX - j.index * STAGGER; });
    return [near(landing, lead, 24), lead.land < 0.05 ? 'chase' : 'pack'];
  }
  if (falling.length) return [[falling[0]], 'fall'];
  if (fast.length) return [near(fast, fast[0], 24), 'chase'];
  if (early.length) return [near(early, early.reduce((a, b) => b.order > a.order ? b : a), 45), 'pack'];
  if (landed.length) return [landed, 'pack'];
  if (wreck.length) return [[wreck[wreck.length - 1]], 'fall'];
  return [jets, 'pack'];
}

// ---------- Camera ----------
const look = V(0, 0), eye = V(0, 0), wantLook = V(0, 0), wantEye = V(0, 0), focus = V(0, 0), before = V(0, 0), step = V(0, 0);
let key = '', kick = 0;
function moveCamera(dt) {
  const [group, mode] = whoToFollow();
  focus.set(0, 0, 0);
  group.forEach(j => focus.add(j.root.position));
  focus.divideScalar(group.length);
  const front = Math.max(...group.map(j => j.z)), deep = front - Math.min(...group.map(j => j.z));
  if (mode === 'chase') { wantEye.set(focus.x - 17 - deep * 0.75, focus.y + 2.4 + deep * 0.14, front + 8); wantLook.set(focus.x + 14, focus.y + 0.5, focus.z - 1); }
  else if (mode === 'fall') { wantEye.set(focus.x + 8, Math.max(6, focus.y * 0.7), focus.z + 25); wantLook.set(focus.x, Math.max(1.5, focus.y), focus.z); }
  else { wantEye.set(focus.x + 12 + deep * 0.45, focus.y + 3 + deep * 0.16, front + 15 + deep * 0.42); wantLook.set(focus.x + 0.5, focus.y + 0.2, focus.z + deep * 0.1); }
  const now = group.map(j => j.index).join();
  const other = now !== key;
  if (other) { before.copy(focus); key = now; }
  step.copy(focus).sub(before);
  before.copy(focus);
  const cut = dt === null || Math.abs(eye.x - wantEye.x) > (other ? 45 : 130);
  const boost = mode === 'chase' ? 1 : 0;
  if (cut) { eye.copy(wantEye); look.copy(wantLook); }
  else {
    const lead = boost ? 0.985 : 1, k = 1 - Math.exp(-2.8 * dt);
    eye.addScaledVector(step, lead);
    look.addScaledVector(step, lead);
    eye.lerp(wantEye, k);
    look.lerp(wantLook, k);
    kick += (boost - kick) * Math.min(1, dt * (boost ? 6 : 2.5));
  }
  camera.position.copy(eye);
  if (kick > 0.02) {                              // small, smooth shake at full speed
    const t = U.time.value, s = (calm ? 0 : 0.055) * kick;
    camera.position.y += s * (Math.sin(t * 47) + 0.6 * Math.sin(t * 83 + 1));
    camera.position.z += s * (Math.sin(t * 53 + 2) + 0.6 * Math.sin(t * 91));
  }
  camera.lookAt(look);
  camera.fov = camera.baseFov + kick * 20;       // wider view = stronger feeling of speed
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  sky.position.copy(eye);
  tmpA.copy(look).sub(eye).setY(0).normalize();
  scene.fog.color.copy(horizonColor(tmpA.x, tmpA.z, horizon));
  aimSun();
  moveScenery(eye.x);
}
// Moves the shadow area with the jets in exact shadow-pixel steps, so shadow edges don't flicker
const sunX = V(0, 1).cross(LIGHT).normalize(), sunY = LIGHT.clone().cross(sunX).normalize();
function aimSun() {
  const size = 104 / sun.shadow.mapSize.x, p = sun.target.position.set(focus.x - 8, 2, focus.z - 6);
  const dx = p.dot(sunX), dy = p.dot(sunY);
  p.addScaledVector(sunX, Math.round(dx / size) * size - dx).addScaledVector(sunY, Math.round(dy / size) * size - dy);
  sun.position.copy(p).addScaledVector(LIGHT, 130);
}

// ---------- Final picture: blur, glow, heat shimmer and ACES tone mapping ----------
const flatCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1), flatScene = new T.Scene(), quad = new T.Mesh(new T.PlaneGeometry(2, 2));
quad.frustumCulled = false;
flatScene.add(quad);
const pass = (uniforms, fragmentShader) => new T.ShaderMaterial({
  uniforms, depthTest: false, depthWrite: false,
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: 'varying vec2 vUv;\n' + fragmentShader
});
const DEPTH = `uniform sampler2D tDepth; uniform vec2 lens; uniform float focusAt;
  float dist(vec2 uv){ float d = texture2D(tDepth, uv).x; return lens.x * lens.y / (lens.y - d * (lens.y - lens.x)); }
  float blurAt(float z){ return smoothstep(focusAt * 1.8 + 22.0, focusAt * 5.0 + 190.0, z); }`;
const lens = { tDepth: { value: null }, lens: { value: new T.Vector2(camera.near, camera.far) }, focusAt: { value: 20 } };
const downMat = pass({ t: { value: null }, px: { value: new T.Vector2() }, first: { value: 0 } }, `uniform sampler2D t; uniform vec2 px; uniform float first;
  vec3 g(vec2 o){ vec3 c = clamp(texture2D(t, vUv + o * px).rgb, vec3(0.0), vec3(10.0)); if (first > 0.5) { float b = max(c.r, max(c.g, c.b)); c *= max(b - 1.9, 0.0) / max(b, 0.001); } return c; }
  void main(){ gl_FragColor = vec4(g(vec2(0.0)) * 0.25 + (g(vec2(1.0)) + g(vec2(-1.0)) + g(vec2(1.0, -1.0)) + g(vec2(-1.0, 1.0))) * 0.1875, 1.0); }`);
const upMat = pass({ t: { value: null }, b: { value: null }, px: { value: new T.Vector2() } }, `uniform sampler2D t, b; uniform vec2 px;
  void main(){ vec3 c = texture2D(t, vUv).rgb * 4.0;
    c += (texture2D(t, vUv + vec2(px.x, 0.0)).rgb + texture2D(t, vUv - vec2(px.x, 0.0)).rgb + texture2D(t, vUv + vec2(0.0, px.y)).rgb + texture2D(t, vUv - vec2(0.0, px.y)).rgb) * 2.0;
    c += texture2D(t, vUv + px).rgb + texture2D(t, vUv - px).rgb + texture2D(t, vUv + vec2(px.x, -px.y)).rgb + texture2D(t, vUv + vec2(-px.x, px.y)).rgb;
    gl_FragColor = vec4(c / 16.0 + texture2D(b, vUv).rgb, 1.0); }`);
const dofMat = pass({ t: { value: null }, px: { value: new T.Vector2() }, ...lens }, `uniform sampler2D t; uniform vec2 px; ${DEPTH}
  void main(){ vec3 sum = vec3(0.0); float w = 0.0001;
    for (int i = 0; i < 18; i++) { float r = sqrt((float(i) + 0.5) / 18.0), a = float(i) * 2.39996; vec2 u = vUv + vec2(cos(a), sin(a)) * r * 5.0 * px;
      float k = blurAt(dist(u)) + 0.0005; sum += min(texture2D(t, u).rgb, vec3(12.0)) * k; w += k; }
    gl_FragColor = vec4(sum / w, 1.0); }`);
const endMat = pass({ t: { value: null }, bloom: { value: null }, dof: { value: null }, on: { value: 1 }, time: U.time, aspect: { value: 1 },
  heat: { value: [0, 1, 2, 3].map(() => new T.Vector4()) }, heatInfo: { value: [0, 1, 2, 3].map(() => new T.Vector3()) }, ...lens }, `
  uniform sampler2D t, bloom, dof; uniform float on, time, aspect; uniform vec4 heat[4]; uniform vec3 heatInfo[4]; ${DEPTH} ${NOISE}
  vec3 aces(vec3 c){
    c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
    c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
    return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c, 0.0, 1.0); }
  void main(){
    vec2 uv = vUv, shift = vec2(0.0);
    if (on > 0.5) {
      float here = dist(uv);
      for (int i = 0; i < 4; i++) {                  // hot air bends the picture behind each engine
        if (heatInfo[i].x < 0.01) continue;
        vec2 k = vec2(aspect, 1.0), p = (uv - heat[i].xy) * k, b = (heat[i].zw - heat[i].xy) * k;
        float h = clamp(dot(p, b) / max(dot(b, b), 1e-6), 0.0, 1.0), d = length(p - b * h), r = heatInfo[i].y * (0.8 + h);
        float m = heatInfo[i].x * (1.0 - smoothstep(0.0, r, d)) * (1.0 - 0.75 * h) * step(heatInfo[i].z - 1.0, here);
        vec2 q = uv * k / heatInfo[i].y * 2.2;
        shift += m * heatInfo[i].y * 0.16 * (vec2(noise(q + vec2(0.0, time * 9.0)), noise(q + vec2(7.0, -time * 8.0))) - 0.5);
      }
      uv += shift;
    }
    vec3 c = texture2D(t, uv).rgb;
    if (on > 0.5) c = mix(c, texture2D(dof, uv).rgb, blurAt(dist(uv)) * 0.9);
    c += texture2D(bloom, uv).rgb * 0.17;
    vec2 e = vUv - 0.5;
    c *= 1.0 - dot(e, e) * 0.5;
    c = aces(c * 1.35);
    c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    gl_FragColor = vec4(c + (hash(vUv * 900.0 + fract(time)) - 0.5) / 255.0, 1.0);
  }`);

// ---------- Quality ----------
const LEVELS = [
  { name: 'High', ratio: 1.5, samples: 4, shadow: 4096, extra: true, bloom: 6 },
  { name: 'Medium', ratio: 1, samples: 4, shadow: 2048, extra: true, bloom: 5 },
  { name: 'Low', ratio: 0.8, samples: 0, shadow: 1024, extra: false, bloom: 4 }
];
const under = new T.PerspectiveCamera(), upsideLook = V(0, 0);
const FIRST = /Android/.test(navigator.userAgent) ? 1 : 0;      // phones start at medium
let level = FIRST, auto = true, rt = null, dofRt = null, mirrorRt = null, downs = [], ups = [];
function target(w, h, depth, samples) {
  const o = { type: T.HalfFloatType, format: T.RGBAFormat, minFilter: T.LinearFilter, magFilter: T.LinearFilter, depthBuffer: !!depth, stencilBuffer: false };
  const r = samples && renderer.capabilities.isWebGL2 ? new T.WebGLMultisampleRenderTarget(w, h, o) : new T.WebGLRenderTarget(w, h, o);
  if (r.isWebGLMultisampleRenderTarget) r.samples = samples;
  if (depth) { r.depthTexture = new T.DepthTexture(w, h); r.depthTexture.type = T.UnsignedIntType; }
  return r;
}
function resize() {
  const q = LEVELS[level];
  [rt, dofRt, mirrorRt, ...downs, ...ups].forEach(r => { if (r) { if (r.depthTexture) r.depthTexture.dispose(); r.dispose(); } });
  renderer.setPixelRatio(Math.min(devicePixelRatio * (q.ratio < 1 ? q.ratio : 1), q.ratio));
  renderer.setSize(host.clientWidth || 2, host.clientHeight || 2);
  const s = renderer.getDrawingBufferSize(new T.Vector2()), w = Math.max(2, s.x), h = Math.max(2, s.y);
  rt = target(w, h, true, q.samples);
  dofRt = q.extra ? target(Math.ceil(w / 2), Math.ceil(h / 2)) : null;
  mirrorRt = q.extra ? target(Math.ceil(w / 2), Math.ceil(h / 2), true) : null;
  MIRROR.pic.value = mirrorRt && mirrorRt.texture;
  MIRROR.size.value.set(w, h);
  MIRROR.wet.value = q.extra ? 1 : 0;
  downs = []; ups = [];
  for (let i = 1; i <= q.bloom; i++) {
    const a = Math.max(2, w >> i), b = Math.max(2, h >> i);
    downs.push(target(a, b));
    if (i < q.bloom) ups.push(target(a, b));
  }
  if (sun.shadow.mapSize.x !== q.shadow) {
    sun.shadow.mapSize.set(q.shadow, q.shadow);
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  }
  camera.aspect = (host.clientWidth || 2) / (host.clientHeight || 2);
  const fit = 2 * Math.atan(Math.tan(deg(25)) / camera.aspect);
  camera.baseFov = camera.fov = Math.min(80, Math.max(36, T.MathUtils.radToDeg(fit)));
  camera.updateProjectionMatrix();
  $('quality').textContent = `Quality: ${auto ? 'Auto, ' + q.name.toLowerCase() : q.name}`;
}
function run(material, out) { quad.material = material; renderer.setRenderTarget(out); renderer.render(flatScene, flatCam); }
function render() {
  const q = LEVELS[level];
  if (q.extra && camera.position.y < 45) {
    under.copy(camera);
    under.position.y *= -1;
    camera.getWorldDirection(upsideLook);
    under.lookAt(under.position.x + upsideLook.x, under.position.y - upsideLook.y, under.position.z + upsideLook.z);
    under.updateMatrixWorld();
    forests.forEach(f => f.userData.trees.forEach(m => { m.visible = false; }));
    MIRROR.pic.value = null;
    renderer.setRenderTarget(mirrorRt);
    renderer.render(scene, under);
    MIRROR.pic.value = mirrorRt.texture;
    forests.forEach(f => f.userData.trees.forEach(m => { m.visible = true; }));
    renderer.shadowMap.autoUpdate = false;      // shadows were just drawn, no need to do it twice
  }
  renderer.setRenderTarget(rt);
  renderer.render(scene, camera);
  renderer.shadowMap.autoUpdate = true;
  downs.forEach((r, i) => {
    const from = i ? downs[i - 1] : rt, u = downMat.uniforms;
    u.t.value = from.texture; u.px.value.set(1 / from.width, 1 / from.height); u.first.value = i ? 0 : 1;
    run(downMat, r);
  });
  for (let i = ups.length - 1; i >= 0; i--) {
    const from = i === ups.length - 1 ? downs[i + 1] : ups[i + 1], u = upMat.uniforms;
    u.t.value = from.texture; u.b.value = downs[i].texture; u.px.value.set(1 / from.width, 1 / from.height);
    run(upMat, ups[i]);
  }
  lens.tDepth.value = rt.depthTexture;
  lens.focusAt.value = eye.distanceTo(focus);
  const e = endMat.uniforms;
  if (q.extra) {
    dofMat.uniforms.t.value = rt.texture;
    dofMat.uniforms.px.value.set(1 / dofRt.width, 1 / dofRt.height);
    run(dofMat, dofRt);
    e.dof.value = dofRt.texture;
    fleet.forEach((j, i) => {
      const info = e.heatInfo.value[i], on = j.root.visible && j.power > 0.04 && !j.debris;
      info.x = 0;
      if (!on) return;
      tmpA.set(0, 0, -4.9); j.body.localToWorld(tmpA);
      tmpB.set(0, 0.3, -7.5 - Math.min(3.6, j.power) * 1.6); j.body.localToWorld(tmpB);
      const d = tmpC.copy(tmpA).sub(camera.position).dot(camera.getWorldDirection(tip));
      const d2 = tmpC.copy(tmpB).sub(camera.position).dot(tip);
      if (d < 2 || d2 < 2) return;
      tmpA.project(camera); tmpB.project(camera);
      e.heat.value[i].set(tmpA.x * 0.5 + 0.5, tmpA.y * 0.5 + 0.5, tmpB.x * 0.5 + 0.5, tmpB.y * 0.5 + 0.5);
      info.set(Math.min(1, 0.25 + j.power * 0.3), 0.75 / (d * Math.tan(deg(camera.fov / 2))), d);
    });
  }
  e.on.value = q.extra ? 1 : 0;
  e.aspect.value = camera.aspect;
  e.t.value = rt.texture;
  e.bloom.value = ups[0].texture;
  run(endMat, null);
}
$('quality').onclick = () => {            // Auto -> High -> Medium -> Low -> Auto
  if (auto) { auto = false; level = 0; }
  else if (level < LEVELS.length - 1) level++;
  else { auto = true; level = FIRST; }
  resize();
};
// In Auto, drop one step when the picture stays below about 40 frames per second
let frames = 0, spent = 0, slow = 0, settle = 1.5;
function watchSpeed(ms) {
  if (ms > 400 || document.hidden) { frames = spent = slow = 0; settle = 2; return; }      // was paused or just woke up, not slow
  if (settle > 0) { settle -= ms / 1000; return; }
  frames++; spent += ms;
  if (spent < 1500) return;
  const fps = 1000 * frames / spent;
  document.body.dataset.fps = fps.toFixed(0);
  frames = spent = 0;
  slow = fps < 40 ? slow + 1 : 0;
  if (auto && slow > 1 && level < LEVELS.length - 1) { level++; slow = 0; settle = 1.5; resize(); }
}

fleet.forEach(park);
away.root.position.x = awayX - 12;
resize();
showJets();
moveCamera(null);
new ResizeObserver(resize).observe(host);
renderer.compile(scene, camera);
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  watchSpeed(now - last);
  last = now;
  update(dt);
  moveCamera(dt);
  render();
}
requestAnimationFrame(frame);
window.Jets = { sync, states: () => jets.map(j => j.state) };
})();
