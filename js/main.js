import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { facadeUniforms } from './buildings.js';
import { PhotorealView } from './photoreal.js';
import { LocalFrame, fetchElevation, fetchImagery, geocode } from './geo.js';
import { emptyFeatures, fetchOSM, parseOSM } from './osm.js';
import { World, BUILD_TYPES } from './world.js';
import { Planner, TYPOLOGIES, INDICATORS, G, lowestShare } from './planner.js';
import { Agents } from './agents.js';
import { Labels } from './labels.js';
import { makeMissions, checkMission, starsFor, goalValueText } from './missions.js';
import { t, getLang, setLang, onLang, applyStatic } from './i18n.js';
import { SPECIES, COVERS, paletteFor, isShrub, YARD_CELL, YARD_CELLS, speciesIndex } from './species.js';
import { measureGreening, heatDelta, heatRange, heatIndex, cellHeat, greeningSummary, gfmt, CANOPY_TARGET } from './greening.js';
import { initWorkshop, askWhy, planItems, roundKind, resetWorkshop, update as updateWorkshop, presenting } from './workshop.js';
import { initResearch, log, recordPlan, refreshResearch } from './research.js';
import { startTutorial, tutorialSeen } from './tutorial.js';
import { printBoard } from './print.js';
import { loadTransit, LiveVehicles } from './transit.js';
import { Rain } from './rain.js';
import { Grass } from './grass.js';
import { WaterMirror } from './mirror.js';

// Two-level sun shadows. The sun's own shadow map covers the ground around the view and is sharp;
// a second, unlit light holds a coarse map of the whole block. Where a point lies outside the
// sharp map, the sun takes its shadow from the coarse one, blending across the border. Patched
// into the shared lighting chunk, so every lit material (custom shaders included) gets it.
const DIR_SHADOW = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
console.assert(THREE.ShaderChunk.lights_fragment_begin.includes(DIR_SHADOW), 'shadow chunk changed');
THREE.ShaderChunk.lights_fragment_begin = THREE.ShaderChunk.lights_fragment_begin.replace(DIR_SHADOW, `
  #if NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX == 0
  {
    vec3 nc = vDirectionalShadowCoord[ 0 ].xyz / vDirectionalShadowCoord[ 0 ].w;
    vec2 edge = min(nc.xy, 1.0 - nc.xy);
    float nearW = smoothstep(0.0, 0.06, min(edge.x, edge.y));
    float sNear = nearW > 0.0 ? getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowIntensity, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] ) : 1.0;
    float sFar = nearW < 1.0 ? getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] ) : 1.0;
    directLight.color *= ( directLight.visible && receiveShadow ) ? mix(sFar, sNear, nearW) : 1.0;
    directLight.color *= rtCloudShade( ( vec4( geometryPosition - viewMatrix[ 3 ].xyz, 0.0 ) * viewMatrix ).xyz,
      ( vec4( directLight.direction, 0.0 ) * viewMatrix ).xyz );
  }
  #elif NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX == 1
  // The coarse map's own light is unlit.
  #else
  ${DIR_SHADOW}
  #endif`);

// Cloud shadows: the cloud layer, 1.5 km up, shades the sun on the ground as it drifts. The view
// matrix turns view-space positions back into world space. The uniform's value is a plain object,
// not a Vector4: three.js copies vectors per material but passes plain objects by reference, so
// this one object drives every lit material.
const cloudShade = { x: 0, y: 0, z: 0.45, w: 0, strength: 1 }; // drift x, drift z, cover, strength (0 = off)
for (const id of ['lambert', 'phong', 'standard', 'physical']) THREE.ShaderLib[id].uniforms.uCloudShade = { value: cloudShade };
THREE.ShaderChunk.lights_pars_begin += /* glsl */ `
uniform vec4 uCloudShade;
float rtCloudHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float rtCloudNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rtCloudHash(i), rtCloudHash(i + vec2(1.0, 0.0)), f.x), mix(rtCloudHash(i + vec2(0.0, 1.0)), rtCloudHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float rtCloudShade(vec3 wp, vec3 sunW) {
  if (uCloudShade.w <= 0.0 || sunW.y < 0.05) return 1.0;
  // Where the ray toward the sun meets the cloud layer, with the sky's noise and cover.
  vec2 uv = (wp.xz + sunW.xz / sunW.y * (1500.0 - wp.y)) / 1500.0 * 1.6 + uCloudShade.xy;
  float n = 0.0, a = 0.5;
  for (int k = 0; k < 4; k++) { n += a * rtCloudNoise(uv); uv = uv * 2.03 + 17.0; a *= 0.5; }
  return 1.0 - 0.8 * uCloudShade.w * smoothstep(1.0 - uCloudShade.z - 0.1, 1.0 - uCloudShade.z + 0.25, n);
}
`;
import { loadLocal, forecastText, whenText, forecastIcon, forecastSky } from './datagov.js';
import { vehicleGeometry, vehicleMaterial } from './vehicles.js';
import { el, download } from './ui.js';
import { initGame, gameUpdate, gameReset, gameTick, locked, renderGame, marks as gameMarks } from './game.js';
import { SIDEWALK } from './surroundings.js';
import { pointInRing } from './osm.js';

const GRID = 257; // height samples per side
const $ = (id) => document.getElementById(id);

const PRESETS = [
  { name: 'KLCC, Kuala Lumpur', lat: 3.1579, lon: 101.7116, size: 2000 },
  { name: 'Perdana Botanical Garden, KL', lat: 3.1435, lon: 101.6850, size: 2000 },
  { name: 'Mount Kinabalu', lat: 6.0753, lon: 116.5588, size: 4000 },
  { name: 'Putrajaya', lat: 2.9364, lon: 101.6893, size: 4000 },
  { name: 'George Town, Penang', lat: 5.4164, lon: 100.3400, size: 2000 },
  { name: 'Melaka', lat: 2.1920, lon: 102.2470, size: 2000 },
  { name: 'Manhattan', lat: 40.758, lon: -73.9855, size: 2000 },
  { name: 'Matterhorn', lat: 45.9763, lon: 7.6586, size: 4000 },
];

// Touch-first devices (tablets) get touch wording in the hints.
const COARSE = window.matchMedia('(pointer: coarse)').matches;
// Labels and hints come from i18n keys tool.<id> and hint.<id>; {press} and {click} take the
// mouse or touch wording.
const TOOLS = [
  { id: 'orbit', icon: '👁️', key: '1' },
  { id: 'raise', icon: '⛰️', key: '2', brush: true, sculpt: true, color: 0x7ee081, radius: 80 },
  { id: 'lower', icon: '🕳️', key: '3', brush: true, sculpt: true, color: 0xff7b6b, radius: 80 },
  { id: 'smooth', icon: '〰️', key: '4', brush: true, sculpt: true, color: 0x7fc8ff, radius: 80 },
  { id: 'flatten', icon: '▭', key: '5', brush: true, sculpt: true, color: 0xffd36b, radius: 60 },
  { id: 'build', icon: '🏠', key: '6' },
  { id: 'plant', icon: '🌳', key: '7', brush: true, color: 0x5fd068, radius: 40 },
  { id: 'bulldoze', icon: '🚜', key: '8', brush: true, color: 0xff9a3c, radius: 12 },
  { id: 'plan', icon: '🧱', key: '9' },
  { id: 'yard', icon: '🏡', key: '0' },
];
const toolHint = (id) => t(`hint.${id}`, { press: t(COARSE ? 'press.touch' : 'press.mouse'), click: t(COARSE ? 'click.touch' : 'click.mouse') });
const toolById = Object.fromEntries(TOOLS.map((t) => [t.id, t]));

// ---------- renderer, scene, camera ----------

const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.6;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 2, 400000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49;

// Gradient sky dome. Not tone mapped, so the colours below are what you see.
const sky = new THREE.Mesh(
  new THREE.SphereGeometry(1, 32, 16),
  new THREE.ShaderMaterial({
    uniforms: {
      top: { value: new THREE.Color() },
      horizon: { value: new THREE.Color() },
      sunDir: { value: new THREE.Vector3(0, 1, 0) },
      sunColor: { value: new THREE.Color() },
      uTime: { value: 0 },
      cover: { value: 0.45 }, // share of the sky under cloud, 0..1
      grey: { value: 0 }, // 0 white fair-weather cloud .. 1 dark storm cloud
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 top;
      uniform vec3 horizon;
      uniform vec3 sunDir;
      uniform vec3 sunColor;
      uniform float uTime;
      uniform float cover;
      uniform float grey;
      varying vec3 vDir;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int k = 0; k < 5; k++) { v += a * noise(p); p = p * 2.03 + 17.0; a *= 0.5; }
        return v;
      }
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = mix(horizon, top, pow(clamp(d.y, 0.0, 1.0), 0.5));
        float s = max(dot(d, sunDir), 0.0);
        col += sunColor * (pow(s, 800.0) * 3.0 + pow(s, 10.0) * 0.18);
        // Cumulus on a flat layer overhead, drifting slowly; thinner toward the horizon, where the
        // layer is seen edge-on and the noise would alias.
        if (d.y > 0.0) {
          vec2 uv = d.xz / (d.y + 0.12) * 1.6 + vec2(uTime * 0.004, uTime * 0.0015);
          float n = fbm(uv);
          float dens = smoothstep(1.0 - cover - 0.1, 1.0 - cover + 0.25, n) * smoothstep(0.02, 0.25, d.y);
          // Lit by the sky and the sun; denser parts have darker bellies, edges near the sun glow.
          vec3 cloud = horizon * 0.6 + sunColor * 0.5 + top * 0.08;
          cloud *= (1.0 - 0.45 * grey) * mix(1.0, 0.72 - 0.2 * grey, smoothstep(0.55, 0.95, n));
          cloud += sunColor * pow(s, 6.0) * 0.35 * (1.0 - dens);
          col = mix(col, cloud, dens * 0.92);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
  }),
);
sky.scale.setScalar(200000);
sky.frustumCulled = false;
scene.add(sky);
const SKY = {
  dayTop: new THREE.Color(0x3f82d8), dayHorizon: new THREE.Color(0xc3dbef),
  duskTop: new THREE.Color(0x2c4877), duskHorizon: new THREE.Color(0xf0a46c),
  nightTop: new THREE.Color(0x060a14), nightHorizon: new THREE.Color(0x172033),
  overcast: new THREE.Color(0x9aa3ab), smoke: new THREE.Color(0xc8bc9c),
};

const rain = new Rain();
scene.add(rain.mesh);
let hemiBase = 1; // hemisphere light before any lightning flash

// Today's MET forecast for the time on the slider (morning, afternoon or night) sets the cloud,
// its greyness and the haze. Without a forecast, or with the option off, fair weather.
const FAIR = { cover: 0.45, grey: 0, haze: 1, tint: 0, rain: 0, storm: false, phrase: null };
function skyWeather(t) {
  const today = $('weatherSky').checked ? local.data?.forecast?.days?.[0] : null;
  if (!today) return FAIR;
  const phrase = t >= 6 && t < 12 ? today.morning_forecast : t >= 12 && t < 19 ? today.afternoon_forecast : today.night_forecast;
  const sky = forecastSky(phrase);
  return sky ? { ...sky, phrase } : FAIR;
}
const skyTitle = (wx) => (wx.phrase ? t('w.skyNow', { sky: forecastText(wx.phrase, getLang()) }) : '');

const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.5;
// Redrawn only when something that casts shadows changes (see renderFrame), not every frame.
sun.shadow.autoUpdate = false;
scene.add(sun, sun.target);
// Coarse whole-block shadow map (see the chunk patch above). Added after the sun so it is
// directional shadow 1. It gives no light; it is redrawn only when the scene changes.
const farSun = new THREE.DirectionalLight(0xffffff, 0);
farSun.castShadow = true;
farSun.shadow.mapSize.set(2048, 2048);
farSun.shadow.autoUpdate = false;
farSun.shadow.normalBias = 1;
scene.add(farSun, farSun.target);
const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x5b4a38, 1);
scene.add(hemi);

// The sun's shadow map covers only the ground in view, so nearby shadows stay sharp when zoomed
// in and the whole block still gets shadows when zoomed out. The box grows in 15% steps and is
// snapped to whole shadow texels, so shadow edges don't crawl as the camera moves.
const sunDir = new THREE.Vector3(0, 1, 0);
const shadowBasis = new THREE.Matrix4();
const shadowInv = new THREE.Matrix4();
const shadowFocus = new THREE.Vector3();
const viewDir = new THREE.Vector3();
const ORIGIN = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
let shadowDirty = true; // the sharp shadow map is out of date
let farDirty = true; // the coarse one is
const groundFocus = new THREE.Vector3();
function fitShadow() {
  const S = world.S;
  // Centred on the ground under the point looked at (the orbit target can float above it).
  const t = controls.target;
  groundFocus.set(t.x, world.yAt(THREE.MathUtils.clamp(t.x, -S / 2, S / 2), THREE.MathUtils.clamp(t.z, -S / 2, S / 2)), t.z);
  const dist = camera.position.distanceTo(groundFocus);
  // Looking toward the horizon shows ground far past the target, so the box widens.
  const down = Math.abs(camera.getWorldDirection(viewDir).y);
  const want = THREE.MathUtils.clamp(dist * THREE.MathUtils.lerp(1.4, 0.7, down), 40, S * 0.75);
  const half = Math.pow(1.15, Math.ceil(Math.log(want) / Math.log(1.15)));
  const texel = (2 * half) / sun.shadow.mapSize.x;
  shadowBasis.lookAt(sunDir, ORIGIN, UP);
  shadowFocus.copy(groundFocus).applyMatrix4(shadowInv.copy(shadowBasis).transpose());
  shadowFocus.x = Math.round(shadowFocus.x / texel) * texel;
  shadowFocus.y = Math.round(shadowFocus.y / texel) * texel;
  shadowFocus.applyMatrix4(shadowBasis);
  if (!shadowFocus.equals(sun.target.position)) shadowDirty = true;
  sun.target.position.copy(shadowFocus);
  sun.position.copy(shadowFocus).addScaledVector(sunDir, S * 2);
  const sc = sun.shadow.camera;
  if (sc.right !== half) {
    shadowDirty = true;
    sc.left = sc.bottom = -half;
    sc.right = sc.top = half;
    sc.updateProjectionMatrix();
  }
  sun.shadow.normalBias = Math.max(0.05, texel * 0.8);
}

// Sky reflections: the dome is rendered into a prefiltered environment map, so water and window
// glass reflect the current sky. Rebuilt when the time of day changes.
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const envSky = new THREE.Mesh(sky.geometry, sky.material);
envSky.scale.setScalar(100);
envScene.add(envSky);
let envTarget = null;
scene.environmentIntensity = 0.55; // full strength washes out the ground
function refreshEnvironment() {
  envTarget?.dispose();
  envTarget = pmrem.fromScene(envScene, 0, 0.1, 1000);
  scene.environment = envTarget.texture;
}

// Ambient occlusion (GTAO) darkens creases where walls meet the ground and streets narrow.
// The composer target is multisampled so edges stay antialiased.
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, 1, 1);
gtao.updateGtaoMaterial({ radius: 6, distanceExponent: 1.5, thickness: 4, scale: 1.2, samples: 16, distanceFallOff: 1 });
gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 16 });
gtao.blendIntensity = 1;
// Medium quality works out the occlusion at half size (a quarter of the pixels) and blends it up.
let aoScale = 1;
const gtaoSetSize = gtao.setSize.bind(gtao);
gtao.setSize = (w, h) => gtaoSetSize(Math.max(1, Math.round(w * aoScale)), Math.max(1, Math.round(h * aoScale)));
composer.addPass(gtao);
// Night-only glow around streetlights and lit windows. Off by day: sunlit walls would bloom too.
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0, 0.5, 0.9);
bloom.enabled = false;
composer.addPass(bloom);
composer.addPass(new OutputPass());

let photo = null; // Google 3D Tiles view while switched on

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  composer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  photo?.resize();
}
window.addEventListener('resize', resize);
resize();

let world = null;
let planner = null;
let agents = null;
let labels = null;
let grass = null;

// ---------- time of day ----------

const tmpColor = new THREE.Color();
function setTime(t) {
  const S = world ? world.S : 2000;
  const elev = 70 * Math.sin(Math.PI * (t - 6) / 12);
  const az = THREE.MathUtils.degToRad(90 + 180 * (t - 6) / 12);
  const er = THREE.MathUtils.degToRad(elev);
  const dir = new THREE.Vector3(Math.sin(az) * Math.cos(er), Math.sin(er), -Math.cos(az) * Math.cos(er));
  sunDir.copy(dir);
  sun.position.copy(dir).multiplyScalar(S * 2);
  farSun.position.copy(dir).multiplyScalar(S * 2);
  shadowDirty = farDirty = true;
  const day = THREE.MathUtils.smoothstep(elev, -6, 10);
  const dusk = THREE.MathUtils.smoothstep(elev, -6, 2) * (1 - THREE.MathUtils.smoothstep(elev, 4, 18));
  sun.intensity = 3 * THREE.MathUtils.smoothstep(elev, -1, 12);
  sun.color.set(0xffb98a).lerp(tmpColor.set(0xfff6ea), THREE.MathUtils.smoothstep(elev, 2, 30));
  const wx = skyWeather(t);
  // Cloud dims the direct sun and softens shadows; the sky's diffuse light makes up part of it.
  sun.intensity *= 1 - 0.6 * wx.grey;
  // The sky environment map now supplies most of the ambient light.
  hemi.intensity = hemiBase = 0.2 + (0.35 + 0.15 * wx.grey) * day;
  const night = 1 - THREE.MathUtils.smoothstep(elev, -4, 6);
  facadeUniforms.uNight.value = night;
  world?.setNight(night);
  nightGlow = night > 0.05;
  bloom.strength = 0.9 * night;

  const u = sky.material.uniforms;
  u.sunDir.value.copy(dir);
  u.sunColor.value.copy(sun.color).multiplyScalar(THREE.MathUtils.smoothstep(elev, -3, 2));
  u.top.value.copy(SKY.nightTop).lerp(SKY.dayTop, day).lerp(SKY.duskTop, dusk * 0.6);
  u.horizon.value.copy(SKY.nightHorizon).lerp(SKY.dayHorizon, day).lerp(SKY.duskHorizon, dusk);
  u.cover.value = cloudShade.z = wx.cover;
  u.grey.value = wx.grey;
  // Under grey cloud the sun is already dim, so its patches of shade show less.
  cloudShade.strength = 1 - 0.5 * wx.grey;
  tmpColor.copy(SKY.overcast).multiplyScalar(0.15 + 0.85 * day);
  u.top.value.lerp(tmpColor, wx.grey * 0.8);
  u.horizon.value.lerp(tmpColor, wx.grey * 0.7);
  tmpColor.copy(SKY.smoke).multiplyScalar(0.15 + 0.85 * day);
  u.top.value.lerp(tmpColor, wx.tint * 0.4);
  u.horizon.value.lerp(tmpColor, wx.tint * 0.6);
  if (scene.fog) scene.fog.color.copy(u.horizon.value);
  if (scene.fog?.isFogExp2) scene.fog.density = (0.28 / S) * wx.haze;
  rain.setWeather(wx.rain, wx.storm, u.horizon.value);
  facadeUniforms.uWet.value = wx.rain > 0 ? 0.6 + 0.4 * wx.rain : 0;
  refreshEnvironment();
  const hh = Math.floor(t), mm = Math.round((t - hh) * 60) % 60;
  $('timeOut').textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}${wx.phrase ? ` ${forecastIcon(wx.phrase)}` : ''}`;
  $('timeOut').title = skyTitle(wx);
}

// ---------- place picker ----------

const map = L.map('map', { worldCopyJump: true }).setView([PRESETS[0].lat, PRESETS[0].lon], 14);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const rect = L.rectangle([[0, 0], [0, 0]], { color: '#ffb000', weight: 2, fillOpacity: 0.12, interactive: false }).addTo(map);
const sel = { ...PRESETS[0] };

function select(place, fly) {
  Object.assign(sel, place);
  const f = new LocalFrame(sel.lat, sel.lon, sel.size);
  rect.setBounds([[f.bbox.s, f.bbox.w], [f.bbox.n, f.bbox.e]]);
  for (const b of $('sizes').children) b.classList.toggle('on', +b.dataset.size === sel.size);
  $('selInfo').textContent = t('pick.sel', { name: sel.name, lat: sel.lat.toFixed(4), lon: sel.lon.toFixed(4), km: sel.size / 1000 });
  // A hidden map has size 0, which makes Leaflet compute NaN coordinates.
  if (fly && map.getSize().x > 0) map.flyToBounds(rect.getBounds(), { ...fitPadding(), duration: 0.8 });
}

// Keeps the square clear of the picker panel on wide screens.
function fitPadding() {
  const side = window.innerWidth > 760 ? $('pickerPanel').offsetWidth + 40 : 30;
  return { paddingTopLeft: [side, 30], paddingBottomRight: [30, 30] };
}

map.on('click', (e) => {
  const lon = ((e.latlng.lng + 540) % 360) - 180;
  select({ name: t('pick.custom'), lat: e.latlng.lat, lon });
});

for (const p of PRESETS) {
  const b = document.createElement('button');
  b.textContent = p.name;
  b.onclick = () => select(p, true);
  $('presets').append(b);
}
for (const b of $('sizes').children) b.onclick = () => select({ size: +b.dataset.size }, true);

$('searchForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('searchInput').value.trim();
  if (!q) return;
  const ul = $('results');
  const note = (text) => {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = text;
    ul.replaceChildren(li);
  };
  note(t('pick.searching'));
  try {
    const found = await geocode(q);
    if (!found.length) return note(t('pick.none'));
    ul.replaceChildren(...found.map((r) => {
      const li = document.createElement('li');
      li.textContent = r.name;
      li.onclick = () => {
        select({ name: r.name.split(',')[0], lat: r.lat, lon: r.lon }, true);
        ul.replaceChildren();
      };
      return li;
    }));
  } catch (err) {
    note(err.message);
  }
});

select(sel, false);
// The map container can report size 0 until layout settles, which makes fitBounds jump to max zoom.
window.addEventListener('load', () => {
  map.invalidateSize();
  map.fitBounds(rect.getBounds(), fitPadding());
});

// ---------- loading and world creation ----------

function setStep(id, cls, text = '') {
  const li = document.querySelector(`#steps [data-step="${id}"]`);
  li.className = cls;
  li.querySelector('em').textContent = text;
}

// Lets the loading list repaint before the heavy build. Not rAF: that never fires in a hidden tab.
const nextFrame = () => new Promise((r) => setTimeout(r, 50));

async function generate() {
  $('picker').hidden = true;
  $('loading').hidden = false;
  $('loadTitle').textContent = t('load.building', { name: sel.name });
  const frame = new LocalFrame(sel.lat, sel.lon, sel.size);
  setStep('elev', 'active');
  setStep('osm', 'active');
  setStep('transit', 'active');
  setStep('world', '');

  const elevP = fetchElevation(frame, GRID, (d, n) => setStep('elev', 'active', t('load.tiles', { d, n })))
    .then((g) => { setStep('elev', 'done'); return g; });
  const osmP = fetchOSM(frame.bbox, (msg) => setStep('osm', 'active', msg))
    .then((json) => {
      const f = parseOSM(json, frame);
      setStep('osm', 'done', t('load.osmDone', { b: f.buildings.length, l: f.lines.length }));
      return f;
    })
    .catch((err) => {
      console.warn(err);
      setStep('osm', 'warn', t('load.osmFail'));
      return emptyFeatures();
    });
  // Timetables only exist for Malaysian feeds; elsewhere the map's own stops are used.
  const transitP = loadTransit(frame, (id) => setStep('transit', 'active', id))
    .then((tr) => {
      setStep('transit', tr?.stops.length ? 'done' : '', tr?.stops.length
        ? t('load.transitDone', { n: tr.stops.length, l: tr.lines.length })
        : t('load.transitNone'));
      return tr?.stops.length ? tr : null;
    })
    .catch((err) => {
      console.warn(err);
      setStep('transit', 'warn', t('load.transitFail'));
      return null;
    });

  try {
    const [elev, osm, transit] = await Promise.all([elevP, osmP, transitP]);
    setStep('world', 'active');
    await nextFrame();
    disposeWorld();
    world = new World(scene, frame, elev, osm);
    world.transit = transit; // read by the planner's transit model
    setStep('world', 'done');
    enterWorld(frame);
  } catch (err) {
    console.error(err);
    setStep('elev', 'warn', t('load.failed'));
    toast(t('load.cannot', { msg: err.message }));
    await new Promise((r) => setTimeout(r, 1500));
    showPicker();
  }
}

function enterWorld(frame) {
  $('loading').hidden = true;
  $('hud').hidden = false;
  $('placeName').textContent = sel.name;
  $('placeCoords').textContent = `${sel.lat.toFixed(4)}, ${sel.lon.toFixed(4)} · ${sel.size / 1000} km`;
  const S = world.S;
  // Humid-air haze: faint across the block, thick toward the horizon.
  scene.fog = new THREE.FogExp2(0xbfd0de, 0.28 / S);

  // Frame the whole block: aim at mid-height, back off further for tall relief.
  const cy = (world.yOf(world.minElev) + world.yOf(world.maxElev)) / 2;
  const back = (S + (world.maxElev - world.minElev) * 0.6) * 1.1;
  controls.target.set(0, cy, 0);
  camera.position.set(back * 0.42, cy + back * 0.42, back * 0.6);
  controls.minDistance = 10;
  controls.maxDistance = S * 2.5;
  // A tight far plane keeps depth precise enough for ambient occlusion; the sky dome follows the camera.
  camera.far = S * 12;
  camera.updateProjectionMatrix();
  sky.scale.setScalar(camera.far * 0.6);
  controls.update();

  // The box itself is fitted to the view every frame (fitShadow); depth runs S*2 past the target.
  const sc = sun.shadow.camera;
  sc.near = 1;
  sc.far = S * 4;
  sc.updateProjectionMatrix();
  sun.shadow.bias = -0.3 / sc.far;
  const fc = farSun.shadow.camera;
  fc.left = fc.bottom = -S * 0.75;
  fc.right = fc.top = S * 0.75;
  fc.near = 1;
  fc.far = S * 4;
  fc.updateProjectionMatrix();
  farSun.shadow.bias = -1 / fc.far;
  farSun.shadow.normalBias = Math.max(0.5, (1.5 * S) / farSun.shadow.mapSize.x);

  $('exag').value = 1;
  $('exagOut').textContent = '×1.0';
  const water = $('water');
  water.min = Math.floor(world.hasSea ? Math.min(world.minElev, 0) - 2 : world.floor);
  water.max = Math.ceil(world.minElev + Math.max(30, (world.maxElev - world.minElev) * 0.6));
  water.value = world.waterLevel;
  updateWaterLabel();
  setTime(+$('time').value);
  for (const b of $('groundSeg').children) b.classList.toggle('on', b.dataset.mode === 'map');
  $('groundSeg').querySelector('[data-mode="satellite"]').disabled = true;
  for (const c of document.querySelectorAll('[data-layer]')) c.checked = true;
  planner = new Planner(world);
  agents = new Agents(world);
  greenBase = null;
  updateGreening();
  greenBase = greenNow;
  gameReset();
  state.yard = null;
  state.species = null;
  renderPlantPalette();
  clearHistory();
  readPlans();
  Object.assign(missions, { list: makeMissions(planner), active: null, won: false, armed: null });
  readMissionResults();
  renderMissions();
  setPlanType(state.planType);
  agents.mesh.visible = $('agentsToggle').checked;
  applyGrowth();
  grass = new Grass(world);
  grass.density = QUALITY[quality.level].grass;
  scene.add(grass.mesh);
  labels = new Labels(world, $('labels'));
  labels.setVisible($('labelsToggle').checked);
  startLive();
  startLocal(frame);
  $('attrib').textContent = baseAttrib();
  if ($('agentsToggle').checked) agents.setTrips(planner.trips);
  setOverlayMode('off');
  setTool('orbit');
  updateStats();
  refreshDashboard();
  log('place', { name: sel.name, lat: +sel.lat.toFixed(4), lon: +sel.lon.toFixed(4), size: sel.size });
  if (!tutorialSeen()) setTimeout(() => startTutorial(() => log('tutorial_done')), 600);
  warmUp();

  fetchImagery(frame, 2048)
    .then((canvas) => {
      if (world?.frame !== frame) return;
      world.setSatellite(canvas);
      $('groundSeg').querySelector('[data-mode="satellite"]').disabled = false;
    })
    .catch((err) => console.warn('Imagery unavailable', err));
}

// Compiles every shader the place needs while it loads, hidden helpers (cursor, ghost, hints) and
// the ambient-occlusion and night-glow passes included, so the first use of a tool, the first look
// at water or the first night doesn't stall.
function warmUp() {
  const shown = [];
  scene.traverse((o) => {
    if (!o.visible) {
      o.visible = true;
      shown.push(o);
    }
  });
  renderer.compile(scene, camera);
  for (const o of shown) o.visible = false;
  const was = [gtao.enabled, bloom.enabled];
  gtao.enabled = bloom.enabled = true;
  composer.render(0);
  [gtao.enabled, bloom.enabled] = was;
}

function disposeWorld() {
  if (!world) return;
  if (photo) {
    $('photoToggle').checked = false;
    disablePhoto();
  }
  if (grass) {
    scene.remove(grass.mesh);
    grass.dispose();
    grass = null;
  }
  world.dispose();
  world = null;
  planner = null;
  agents = null;
  labels?.dispose();
  labels = null;
  missions.active = null;
  $('missionHud').hidden = true;
  resetWorkshop();
  stopLive();
  stopLocal();
  state.yard = null;
  flight = null;
  for (const o of hintGroup.children) o.geometry.dispose();
  hintGroup.clear();
  scene.fog = null;
}

function showPicker() {
  disposeWorld();
  $('hud').hidden = true;
  $('loading').hidden = true;
  $('picker').hidden = false;
  map.invalidateSize();
}

$('generateBtn').onclick = generate;
$('newPlaceBtn').onclick = showPicker;

// ---------- world panel ----------

function updateWaterLabel() {
  const v = world.waterLevel;
  let text = `${v.toFixed(1)} m`;
  if (world.hasSea && Math.abs(v) < 0.01) text += ` (${t('water.sea')})`;
  else if (v <= world.minElev) text = t('water.dry');
  $('waterOut').textContent = text;
}

// ---------- photoreal view (Google 3D Tiles) ----------

const KEY_STORE = 'realterra.googleMapsKey';
const ATTRIB_DEFAULT = $('attrib').textContent.trim();
const baseAttrib = () => [ATTRIB_DEFAULT, world?.transit && t('tr.attrib'), local.data && t('lc.attrib')].filter(Boolean).join(' · ');
let attribTimer = null;
try {
  $('photoKey').value = localStorage.getItem(KEY_STORE) ?? '';
  $('photoRemember').checked = !!$('photoKey').value;
} catch {
  // Storage unavailable: the key is typed each time.
}

$('photoToggle').addEventListener('change', (e) => {
  if (e.target.checked) enablePhoto();
  else disablePhoto();
});
$('photoRemember').addEventListener('change', (e) => {
  try {
    if (e.target.checked && $('photoKey').value.trim()) localStorage.setItem(KEY_STORE, $('photoKey').value.trim());
    else localStorage.removeItem(KEY_STORE);
  } catch {
    // ignore
  }
});

async function enablePhoto() {
  const key = $('photoKey').value.trim();
  if (!key) {
    $('photoToggle').checked = false;
    toast(t('photo.needKey'));
    return;
  }
  if ($('photoRemember').checked) {
    try { localStorage.setItem(KEY_STORE, key); } catch { /* ignore */ }
  }
  // Google's tiles are true scale, so the game's terrain stretch is switched off while they show.
  $('exag').value = 1;
  $('exag').disabled = true;
  world.setExaggeration(1);
  $('exagOut').textContent = '×1.0';
  photo = new PhotorealView({
    scene, camera, renderer, world, frame: world.frame,
    onError: (err) => {
      console.warn('Google 3D Tiles:', err);
      toast(t('photo.refused', { msg: err?.message ?? '?' }));
      $('photoToggle').checked = false;
      disablePhoto();
    },
  });
  try {
    await photo.start(key);
  } catch (err) {
    console.error(err);
    toast(t('photo.libFail', { msg: err.message }));
    $('photoToggle').checked = false;
    disablePhoto();
    return;
  }
  setTool('orbit');
  $('tools').classList.add('locked');
  world.group.visible = false;
  hintGroup.visible = false;
  toast(t('photo.on'));
  attribTimer = setInterval(() => {
    const text = photo?.attributions();
    $('attrib').textContent = `Google${text ? ` · ${text}` : ''} · Map data © OpenStreetMap contributors`;
  }, 1000);
}

function disablePhoto() {
  photo?.dispose();
  photo = null;
  clearInterval(attribTimer);
  $('attrib').textContent = baseAttrib();
  renderer.localClippingEnabled = false;
  $('tools').classList.remove('locked');
  $('exag').disabled = false;
  if (world) world.group.visible = true;
  hintGroup.visible = true;
}

$('exag').addEventListener('input', (e) => {
  const v = +e.target.value;
  world.setExaggeration(v);
  $('exagOut').textContent = `×${v.toFixed(1)}`;
  needsPick = true;
  agents?.rebase(); // vehicles ride on the stretched roads
  if (planner) refreshHintGhosts();
});
$('water').addEventListener('input', (e) => {
  world.setWaterLevel(+e.target.value);
  updateWaterLabel();
  updateStats();
});
$('time').addEventListener('input', (e) => setTime(+e.target.value));

// New plantings shown at planting, after 5 or 10 years, or grown (20 years).
const GROWTH_YEARS = [0, 5, 10, 20];
function applyGrowth() {
  const years = GROWTH_YEARS[+$('growth').value];
  $('growthOut').textContent = years === 20 ? t('w.grown') : years ? t('w.years', { n: years }) : t('w.planted');
  if (!world) return;
  world.setGrowth(years);
  shadowDirty = farDirty = true;
}
$('growth').addEventListener('input', () => {
  applyGrowth();
  log('growth', { years: GROWTH_YEARS[+$('growth').value] });
});
$('shadows').addEventListener('change', (e) => { sun.castShadow = farSun.castShadow = e.target.checked; });
$('ao').addEventListener('change', () => { needsPick = true; });
for (const b of $('groundSeg').children) {
  b.onclick = () => {
    world.setGroundMode(b.dataset.mode);
    for (const o of $('groundSeg').children) o.classList.toggle('on', o === b);
  };
}
for (const c of document.querySelectorAll('[data-layer]')) {
  c.addEventListener('change', () => world.setLayer(c.dataset.layer, c.checked));
}
$('labelsToggle').addEventListener('change', (e) => labels?.setVisible(e.target.checked));
$('weatherSky').addEventListener('change', () => setTime(+$('time').value));

const fmt = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
function updateStats() {
  const s = world.stats();
  const rows = [
    [t('stat.pop'), fmt.format(Math.round(s.pop / 10) * 10)],
    [t('stat.jobs'), fmt.format(Math.round(s.jobs / 10) * 10)],
    [t('stat.buildings'), fmt.format(s.buildings)],
    [t('stat.trees'), fmt.format(s.trees)],
    [t('stat.flooded'), fmt.format(s.flooded), s.flooded > 0],
    [t('stat.atRisk'), fmt.format(Math.round(s.atRisk / 10) * 10), s.atRisk > 0],
  ];
  $('stats').replaceChildren(...rows.flatMap(([k, v, alert]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = k;
    dd.textContent = v;
    if (alert) dd.className = 'alert';
    return [dt, dd];
  }));
}

// ---------- planning dashboard ----------

function setTab(id) {
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.tab === id);
  $('tabWorld').hidden = id !== 'world';
  $('tabPlan').hidden = id !== 'plan';
  $('tabMissions').hidden = id !== 'missions';
  $('tabWorkshop').hidden = id !== 'workshop';
}
for (const b of $('tabs').children) {
  b.onclick = () => {
    setTab(b.dataset.tab);
    log('tab', { tab: b.dataset.tab });
  };
}

function setOverlayMode(mode) {
  state.overlay = mode;
  for (const b of $('overlaySeg').children) b.classList.toggle('on', b.dataset.overlay === mode);
  $('legend').textContent = mode === 'off' ? '' : t(`legend.${mode}`);
  refreshOverlay();
}
// Clicks are logged so a study can see whether players looked at heat, shade and other overlays.
for (const b of $('overlaySeg').children) {
  b.onclick = () => {
    setOverlayMode(b.dataset.overlay);
    log('overlay', { mode: b.dataset.overlay });
  };
}

function refreshOverlay() {
  if (!planner) return;
  // The traffic map is painted on the ground, so the 3D road ribbons would cover it.
  world.setLayer('lines', document.querySelector('[data-layer="lines"]').checked && state.overlay !== 'traffic');
  const grid = state.tool === 'plan';
  const hints = openHints();
  if (state.overlay === 'off' && !grid && !hints.length) world.setOverlay(null);
  else world.setOverlay(planner.drawOverlay(state.overlay, grid, agents, hints));
  refreshHintGhosts();
}

function drawRadar() {
  const n = INDICATORS.length, cx = 150, cy = 118, R = 78;
  const pt = (i, v) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return [cx + Math.cos(a) * R * v, cy + Math.sin(a) * R * v];
  };
  const poly = (vals) => vals.map((v, i) => pt(i, Math.max(0.02, v)).map((q) => q.toFixed(1)).join(',')).join(' ');
  let svg = '';
  for (const r of [0.25, 0.5, 0.75, 1]) svg += `<polygon class="grid" points="${poly(INDICATORS.map(() => r))}"/>`;
  INDICATORS.forEach((ax, i) => {
    const [x, y] = pt(i, 1), [lx, ly] = pt(i, 1.17);
    const anchor = Math.abs(lx - cx) < 4 ? 'middle' : lx > cx ? 'start' : 'end';
    svg += `<line class="grid" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    svg += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}">${t(`ind.${ax.id}.short`)}</text>`;
  });
  svg += `<polygon class="base" points="${poly(INDICATORS.map((a) => planner.baseline[a.id]))}"/>`;
  svg += `<polygon class="cur" points="${poly(INDICATORS.map((a) => planner.scores[a.id]))}"/>`;
  const pinned = plans.pinned === null ? null : compareColumns().find((c) => c.id === plans.pinned);
  if (pinned) svg += `<polygon class="pin" points="${poly(INDICATORS.map((a) => pinned.scores[a.id]))}"/>`;
  $('radar').innerHTML = svg;
  $('pinKey').hidden = !pinned;
  $('pinLabel').textContent = pinned ? pinned.label : '';
}

function refreshDashboard() {
  if (!planner) return;
  drawRadar();
  $('indicators').replaceChildren(...INDICATORS.map((ax) => {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    const metric = document.createElement('div');
    metric.className = 'muted small';
    metric.textContent = planner.metrics[ax.id];
    const why = el('div', { class: 'why small', text: t(`why.${ax.id}`) });
    name.append(t(`ind.${ax.id}`), ' ', whyToggle(`ind.${ax.id}`, why), metric, why);
    const score = document.createElement('td');
    score.className = 'num';
    score.textContent = Math.round(planner.scores[ax.id] * 100);
    const delta = document.createElement('td');
    const d = Math.round((planner.scores[ax.id] - planner.baseline[ax.id]) * 100);
    delta.className = `num ${d > 0 ? 'up' : d < 0 ? 'down' : 'muted'}`;
    delta.textContent = d > 0 ? `+${d}` : d < 0 ? `${d}` : '±0';
    tr.append(name, score, delta);
    return tr;
  }));
  const s = planner.summary;
  const pct = (v) => `${Math.round(v * 100)}%`;
  const rows = [
    [t('ps.resJobs'), `${fmt.format(Math.round(s.residents / 10) * 10)} · ${fmt.format(Math.round(s.jobs / 10) * 10)}`],
    [t('ps.modes'), `${pct(s.walk)} · ${pct(s.transit)} · ${pct(s.car)}`],
    [t('ps.avg'), `${s.avgKm.toFixed(1)} km`],
    [t('ps.car'), `${fmt.format(Math.round(s.carKmDay))} km/${t('u.day')}`],
    [t('ps.co2'), `${s.co2Day.toFixed(1)} t/${t('u.day')}`],
    [t('ps.energy'), `${s.energyGWh.toFixed(0)} GWh/${t('u.yr')}`],
  ];
  $('planStats').replaceChildren(...statRows(rows));
  renderGreening();
  renderSensitivity();
  renderTransit();
  renderPlans();
  gameUpdate();
  updateMissionHud();
  updateWorkshop();
}

// Rows of [label, value, class, explanation]. A value given as [main, note] shows the note
// small underneath; an explanation opens under the row from an ⓘ button (tablets have no hover).
function statRows(rows) {
  return rows.flatMap(([k, v, cls, why]) => {
    const dt = el('dt', {}, k);
    const dd = el('dd', { class: cls || null }, ...(Array.isArray(v) ? [v[0], el('small', { text: v[1] })] : [v]));
    if (!why) return [dt, dd];
    const note = el('dd', { class: 'why small', text: why });
    dt.append(' ', whyToggle(k, note));
    return [dt, dd, note];
  });
}

// Explanations the reader has opened, kept open while the dashboard redraws after each edit.
const openWhy = new Set();

function whyToggle(key, target) {
  const open = openWhy.has(key);
  target.hidden = !open;
  const b = el('button', { type: 'button', class: 'why-btn', text: 'ⓘ', 'aria-label': t('why.btn'), 'aria-expanded': String(open) });
  b.onclick = () => {
    const show = target.hidden;
    target.hidden = !show;
    if (show) openWhy.add(key);
    else openWhy.delete(key);
    b.setAttribute('aria-expanded', String(show));
    if (show) log('why', { key });
  };
  return b;
}

// ---------- how sure the scores are ----------

let sens = null; // { scores, rows }: the scores it was run for, and each assumption's spread

$('sensBtn').onclick = () => {
  if (!planner) return;
  sens = { scores: planner.scores, rows: planner.sensitivity() };
  renderSensitivity();
  log('sensitivity');
};

function renderSensitivity() {
  // Any edit replaces planner.scores, which makes an earlier test out of date.
  const fresh = sens && planner && sens.scores === planner.scores;
  $('sensStats').replaceChildren(...statRows(!fresh ? [] : sens.rows.map(({ id, spread }) => {
    const top = INDICATORS.map((a) => [a.id, Math.round(spread[a.id] * 100)])
      .filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]).slice(0, 3);
    return [t(`sens.${id}`), top.length ? top.map(([k, v]) => `${t(`ind.${k}.short`)} ±${v}`).join(' · ') : t('sens.none')];
  })));
}

// ---------- greening ----------

let greenNow = null; // current greening indicators
let greenBase = null; // the real city as loaded

function updateGreening() {
  greenNow = measureGreening(world, planner);
  const grid = greenNow.grid;
  grid.heat = Float32Array.from({ length: G * G }, (_, c) => heatIndex(grid, c));
  planner.greenGrid = grid;
}

function renderGreening() {
  const g = greenNow, b = greenBase;
  if (!g || !b) return;
  const delta = (v, base, f, lowerBetter) => {
    const d = v - base;
    if (f(Math.abs(d)) === f(0)) return [f(v), '']; // too small to show
    return [`${f(v)} (${d > 0 ? '+' : '−'}${f(Math.abs(d))})`, (d < 0) === lowerBetter ? 'good' : 'bad'];
  };
  const heat = heatDelta(g, b);
  const range = ([lo, hi], f) => t('g.range', { lo: f(lo), hi: f(hi) });
  const [canopy, cc] = delta(g.canopyPct, b.canopyPct, gfmt.pct, false);
  const [paved, pc] = delta(g.pavedPct, b.pavedPct, gfmt.pct, true);
  const [runoff, rc] = delta(g.runoffM3, b.runoffM3, gfmt.m3, true);
  const [carbon, kc] = delta(g.co2StoredT, b.co2StoredT, gfmt.tonnes, false);
  const [mesh, mc] = delta(g.meshHa, b.meshHa, gfmt.ha, false);
  const rows = [
    [t('g.canopy'), canopy, cc, t('g.canopyTip', { n: CANOPY_TARGET })],
    [t('g.paved'), paved, pc, t('g.pavedTip')],
    [t('g.heat'), Math.abs(heat) < 0.05 ? gfmt.dT(heat) : [gfmt.dT(heat), range(heatRange(g, b), gfmt.dT)],
      Math.abs(heat) < 0.05 ? '' : heat < 0 ? 'good' : 'bad', t('g.heatTip')],
    ...hottestDay(heat),
    [t('g.runoff'), [runoff, range(g.runoffRange, gfmt.m3)], rc, t('g.runoffTip')],
    [t('g.water'), `${gfmt.m3(g.waterM3)}/${t('u.day')}`, '', t('g.waterTip')],
    [t('g.cost'), gfmt.rm(g.cost), '', t('g.costTip')],
    [t('g.cost20'), [gfmt.rm(g.cost20), t('g.careVal', { v: gfmt.rm(g.careYr) })], '', t('g.cost20Tip')],
    [t('g.carbon'), [carbon, t('g.carbonYr', { v: gfmt.tonnes(g.co2YearT) })], kc, t('g.carbonTip')],
    [t('g.habitat'), [mesh, t('g.habitatVal', { n: g.habitatPatches, l: gfmt.ha(g.habitatLargestHa) })], mc, t('g.habitatTip')],
  ];
  $('greenStats').replaceChildren(...statRows(rows));
  renderEquity();
  $('greenMix').textContent = `${t('g.mix')}: ${t('g.mixVal', { trees: g.newTrees, shrubs: g.newShrubs, shade: g.shade, food: g.food, native: g.nativePct === null ? '–' : `${Math.round(g.nativePct)}%` })}`;
  $('canopyBar').style.width = `${Math.min(100, (g.canopyPct / CANOPY_TARGET) * 100)}%`;
  $('canopyTarget').textContent = t('g.target', { v: gfmt.pct(g.canopyPct), n: CANOPY_TARGET });
}

// Who is left out: the fifth of residents worst off for access, shade and heat, against the
// average resident. Cells are 50 m, so this shows streets left behind, not single homes.
function renderEquity() {
  const g = greenNow, res = planner.grid.res, s = planner.summary;
  let tot = 0, shade = 0;
  for (let c = 0; c < res.length; c++) {
    tot += res[c];
    shade += res[c] * g.grid.canopy[c];
  }
  if (!tot) {
    $('equityStats').replaceChildren(...statRows([[t('eq.none'), '–']]));
    return;
  }
  const heat = cellHeat(g.grid, g);
  const hottest = -lowestShare(heat.map((v) => -v), res);
  const prox = Math.round(planner.scores.proximity * 100), low = Math.round(s.proxLow * 100);
  $('equityStats').replaceChildren(...statRows([
    [t('eq.prox'), t('eq.vs', { v: low, a: prox }), low < prox / 2 ? 'bad' : '', t('eq.proxTip')],
    [t('eq.canopy'), t('eq.vs', { v: gfmt.pct(lowestShare(g.grid.canopy, res) * 100), a: gfmt.pct((shade / tot) * 100) }), '', t('eq.canopyTip')],
    [t('eq.heat'), t('eq.heatVal', { v: gfmt.dT(hottest) }), hottest >= 0.5 ? 'bad' : '', t('eq.heatTip')],
  ]));
}

// ---------- local conditions (MET Malaysia forecast and warnings, DOSM income, via data.gov.my) ----------

const local = { data: null, timer: null, frame: null };
const LOCAL_REFRESH_MS = 30 * 60000;

function startLocal(frame) {
  stopLocal();
  local.frame = frame;
  const load = () => loadLocal(frame, { coastal: world?.hasSea })
    .then((d) => {
      if (local.frame !== frame) return;
      local.data = d;
      renderLocal();
      setTime(+$('time').value); // the sky follows the forecast
      renderGreening();
      $('attrib').textContent = photo ? $('attrib').textContent : baseAttrib();
      if (d) log('local_data', { forecast: d.forecast?.location.name ?? null, warnings: d.warnings?.length ?? 0 });
    })
    .catch((err) => console.warn('Local conditions unavailable', err));
  load();
  local.timer = setInterval(load, LOCAL_REFRESH_MS);
}

function stopLocal() {
  clearInterval(local.timer);
  Object.assign(local, { data: null, timer: null, frame: null });
  $('localWrap').hidden = true;
}

// The forecast's hottest afternoon, and what the plan's heat change would make of it.
function hottestDay(heat) {
  const days = local.data?.forecast?.days;
  if (!days?.length) return [];
  const max = Math.max(...days.map((d) => d.max_temp));
  return [[t('g.forecastHeat'), t('g.forecastHeatVal', { max, plan: (max + heat).toFixed(1) }), '', t('g.forecastHeatTip')]];
}

function renderLocal() {
  const d = local.data;
  $('localWrap').hidden = !d;
  if (!d) return;
  const lang = getLang();
  const p = d.place;
  $('localWhere').textContent = d.forecast
    ? t('lc.where', { loc: d.forecast.location.name, area: [p.district, p.state].filter(Boolean).join(', ') })
    : t('lc.noForecast');
  const dayFmt = new Intl.DateTimeFormat(lang === 'ms' ? 'ms-MY' : 'en-GB', { weekday: 'short', day: 'numeric' });
  $('forecast').replaceChildren(...(d.forecast?.days ?? []).map((day, i) => el('div', {
    class: `fc-day${i === 0 ? ' today' : ''}`,
    title: `${forecastText(day.summary_forecast, lang)} (${whenText(day.summary_when, lang)})\n`
      + `${t('lc.morning')}: ${forecastText(day.morning_forecast, lang)}\n${t('lc.afternoon')}: ${forecastText(day.afternoon_forecast, lang)}\n`
      + `${t('lc.night')}: ${forecastText(day.night_forecast, lang)}`,
  },
  el('span', { class: 'fc-date', text: i === 0 ? t('lc.today') : dayFmt.format(new Date(`${day.date}T12:00:00+08:00`)) }),
  el('span', { class: 'fc-icon', text: forecastIcon(day.summary_forecast), 'aria-hidden': 'true' }),
  el('b', { text: `${day.max_temp}°` }),
  el('small', { text: `${day.min_temp}°` }))));
  const today = d.forecast?.days[0];
  $('forecastToday').textContent = today
    ? `${t('lc.today')}: ${forecastText(today.summary_forecast, lang)} (${whenText(today.summary_when, lang)}), ${today.min_temp}–${today.max_temp} °C`
    : '';
  const until = new Intl.DateTimeFormat(lang === 'ms' ? 'ms-MY' : 'en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' });
  const warnings = d.warnings ?? [];
  $('warnings').replaceChildren(...(warnings.length ? warnings.map((w) => el('li', { class: 'warning' },
    el('details', {},
      el('summary', {}, '⚠️ ', lang === 'ms' ? w.warning_issue.title_bm : w.warning_issue.title_en, ' ',
        el('small', { text: t('lc.until', { time: until.format(new Date(`${w.valid_to}+08:00`)) }) })),
      el('p', { class: 'small', text: (lang === 'ms' ? w.text_bm : w.text_en) ?? '' }),
      (lang === 'ms' ? w.instruction_bm : w.instruction_en) ? el('p', { class: 'small muted', text: lang === 'ms' ? w.instruction_bm : w.instruction_en }) : null)))
    : [el('li', { class: 'muted small', text: d.warnings ? t('lc.noWarnings', { state: p.state || '–' }) : t('lc.warningsUnavailable') })]));
  const rows = [];
  if (d.income) {
    rows.push([t('lc.income', { district: d.income.district, year: d.income.year }),
      t('lc.incomeVal', { median: fmt.format(d.income.median), mean: fmt.format(d.income.mean) }), '', t('lc.incomeTip')]);
  }
  $('localStats').replaceChildren(...statRows(rows));
}

// ---------- public transport (timetables, ridership and live buses from data.gov.my) ----------

const MAX_BUSES = 600;
const BUS_DEFAULT = '#e0362c';
// The commuters' bus model, painted in each route's colour. It is not part of a world, so it
// survives switching places.
const busMesh = new THREE.InstancedMesh(vehicleGeometry('bus'), vehicleMaterial(), MAX_BUSES);
busMesh.count = 0;
busMesh.frustumCulled = false;
busMesh.castShadow = true;
scene.add(busMesh);
const live = { feed: null, buses: new Map(), colors: new Map(), at: 0, moving: false };
const _bm = new THREE.Matrix4(), _bq = new THREE.Quaternion(), _bp = new THREE.Vector3(), _bs = new THREE.Vector3(1, 1, 1);
const _by = new THREE.Vector3(0, 1, 0), _bc = new THREE.Color();

function startLive() {
  stopLive();
  const tr = world?.transit;
  live.feed = tr ? new LiveVehicles(tr.feeds, world.frame, onLive) : null;
  live.colors = new Map((tr?.lines ?? []).map((l) => [`${l.feed}:${l.id}`, l.color ? `#${l.color}` : BUS_DEFAULT]));
  $('liveRow').hidden = !live.feed?.available;
  if (live.feed?.available && $('liveToggle').checked) live.feed.start();
}

function stopLive() {
  live.feed?.stop();
  live.feed = null;
  live.buses.clear();
  live.at = 0;
  busMesh.count = 0;
}

// Each poll moves buses smoothly from where they are drawn to their new reported position.
function onLive(list, info) {
  if (!world) return;
  const now = performance.now();
  const seen = new Set();
  for (const v of list) {
    seen.add(v.key);
    const b = live.buses.get(v.key);
    if (!b) {
      live.buses.set(v.key, {
        x: v.x, z: v.z, fx: v.x, fz: v.z, tx: v.x, tz: v.z, t0: now, route: v.route,
        heading: Number.isFinite(v.bearing) ? v.bearing : 0,
        color: live.colors.get(`${v.feed}:${v.route}`) ?? BUS_DEFAULT,
      });
      continue;
    }
    const dx = v.x - b.x, dz = v.z - b.z;
    if (Number.isFinite(v.bearing)) b.heading = v.bearing;
    else if (Math.hypot(dx, dz) > 3) b.heading = (Math.atan2(dx, -dz) * 180) / Math.PI;
    Object.assign(b, { fx: b.x, fz: b.z, tx: v.x, tz: v.z, t0: now });
  }
  for (const key of [...live.buses.keys()]) if (!seen.has(key)) live.buses.delete(key);
  live.at = info.at;
  live.ok = info.ok;
  drawBuses(now);
  renderTransit();
}

function drawBuses(now) {
  let i = 0;
  live.moving = false;
  for (const b of live.buses.values()) {
    if (i >= MAX_BUSES) break;
    const k = Math.min(1, (now - b.t0) / 3000);
    if (k < 1) live.moving = true;
    const e = k * k * (3 - 2 * k);
    b.x = b.fx + (b.tx - b.fx) * e;
    b.z = b.fz + (b.tz - b.fz) * e;
    _bp.set(b.x, world.yAt(b.x, b.z) + 0.5, b.z);
    _bs.setScalar(Math.max(1, world.S / 2000)); // real size; doubled on 4 km maps like the commuters
    _bq.setFromAxisAngle(_by, Math.PI / 2 - (b.heading * Math.PI) / 180); // bearing is clockwise from north
    busMesh.setMatrixAt(i, _bm.compose(_bp, _bq, _bs));
    busMesh.setColorAt(i, _bc.set(b.color));
    i++;
  }
  busMesh.count = i;
  busMesh.instanceMatrix.needsUpdate = true;
  if (busMesh.instanceColor) busMesh.instanceColor.needsUpdate = true;
}

$('liveToggle').addEventListener('change', (e) => {
  if (!live.feed) return;
  if (e.target.checked) live.feed.start();
  else {
    live.feed.stop();
    live.buses.clear();
    live.at = 0;
    busMesh.count = 0;
  }
  log('live_buses', { on: e.target.checked });
  renderTransit();
});

// Names in some feeds are in capitals; shown in title case.
const tidyName = (s) => (s === s.toUpperCase() ? s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : s);

function renderTransit() {
  if (!planner) return;
  const tr = world.transit;
  $('transitSource').textContent = tr
    ? t('tr.source', { feeds: tr.feeds.map((f) => t(`feed.${f.id}`)).join(', ') })
    : t('tr.none');
  const rows = [];
  if (tr) {
    const stations = new Set(tr.stops.filter((s) => s.rail).map((s) => s.name.toLowerCase()));
    rows.push([t('tr.stops'), t('tr.stopsVal', { rail: stations.size, bus: tr.stops.filter((s) => !s.rail).length })]);
    rows.push([t('tr.lines'), String(tr.lines.length)]);
    const best = tr.stops.reduce((a, b) => (!a || b.perHour > a.perHour ? b : a), null);
    if (best) rows.push([t('tr.busiest'), t('tr.busiestVal', { name: tidyName(best.name), n: Math.round(best.perHour) })]);
  }
  // Residents with a stop served 6+ times an hour (both directions) within a 500 m walk.
  const g = planner.grid;
  let all = 0, near = 0;
  for (let c = 0; c < g.res.length; c++) {
    all += g.res[c];
    if (g.transitNear[c] >= 0.5) near += g.res[c];
  }
  rows.push([t('tr.covered'), all ? `${Math.round((near / all) * 100)}%` : '–', '', t('tr.coveredTip')]);
  if (live.feed?.available && $('liveToggle').checked) {
    const time = live.at ? new Date(live.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    rows.push([t('tr.live'), live.at ? t('tr.liveVal', { n: live.buses.size, time }) : t('tr.liveWait'), live.at && !live.ok ? 'bad' : '']);
  }
  $('transitStats').replaceChildren(...statRows(rows));

  // Daily riders on the lines here (bus networks report one figure for the whole network).
  const r = tr?.ridership;
  const byKey = new Map();
  for (const l of tr?.lines ?? []) {
    const n = l.ridershipKey ? r?.counts[l.ridershipKey] : undefined;
    if (!Number.isFinite(n) || n <= 0) continue;
    const label = l.rail ? l.long || l.name : t('tr.busNet', { name: t(`feed.${l.feed}`) });
    const e = byKey.get(l.ridershipKey) ?? { n, labels: new Set() };
    e.labels.add(label);
    byKey.set(l.ridershipKey, e);
  }
  const ranked = [...byKey.values()].sort((a, b) => b.n - a.n).slice(0, 6);
  $('ridershipWrap').hidden = !ranked.length;
  $('ridershipHead').textContent = r ? t('tr.riders', { date: r.date }) : '';
  $('ridership').replaceChildren(...ranked.map((e) => el('li', {},
    el('span', { text: [...e.labels].map(tidyName).join(' / ') }), el('b', { text: fmt.format(e.n) }))));
}

$('baselineBtn').onclick = () => {
  planner.baseline = { ...planner.scores };
  refreshDashboard();
};
$('agentsToggle').addEventListener('change', (e) => {
  if (!agents) return;
  agents.mesh.visible = e.target.checked;
  if (e.target.checked) agents.setTrips(planner.trips);
});

// ---------- saved plans ----------

// A plan is the bricks, terrain and Build/Plant/Bulldoze/yard edits plus the scores they produced,
// kept per place in localStorage. Workshop plans also carry the round, ranked items and reasons.
const plans = { list: [], active: null, dirty: false, stored: true, pinned: null, armed: undefined };
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

function plansKey() {
  return `realterra.plans.${sel.lat.toFixed(4)},${sel.lon.toFixed(4)},${sel.size}`;
}

function readPlans() {
  Object.assign(plans, { active: null, dirty: false, terrainDirty: false, pinned: null, armed: undefined });
  try {
    const list = JSON.parse(localStorage.getItem(plansKey()) ?? '[]');
    const valid = (p) => p && typeof p.name === 'string' && Array.isArray(p.bricks) && p.scores && p.summary;
    plans.list = Array.isArray(list) ? list.filter(valid) : [];
    plans.stored = true;
  } catch {
    plans.list = [];
    plans.stored = false;
  }
  $('planName').placeholder = nextPlanName();
}

function writePlans() {
  try {
    localStorage.setItem(plansKey(), JSON.stringify(plans.list));
  } catch {
    plans.stored = false;
  }
}

function nextPlanName() {
  for (let i = 0; ; i++) {
    const name = `Plan ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) + 1 : ''}`;
    if (!plans.list.some((p) => p.name === name)) return name;
  }
}

// Bricks or terrain changed since the last save or load.
const hasUnsaved = () => plans.dirty || plans.terrainDirty || (plans.active === null && planner.tiles.size > 0);

$('planForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!planner) return;
  const name = $('planName').value.trim() || nextPlanName();
  const why = await askWhy({ title: t('why.title', { name }) });
  if (why === false || !planner) return;
  savePlan(name, { why, round: roundKind(), items: planItems(world, planner) });
  $('planName').value = '';
});

// A name not yet used by a saved plan: "Dream", then "Dream 2", "Dream 3"...
function uniqueName(base) {
  for (let k = 1; ; k++) {
    const name = k === 1 ? base : `${base} ${k}`;
    if (!plans.list.some((p) => p.name === name)) return name;
  }
}

// Small picture of the current view for the gallery. Rendered here so the canvas still holds it.
function thumbnail() {
  try {
    renderFrame(0);
    const c = document.createElement('canvas');
    const src = renderer.domElement;
    c.width = 240;
    c.height = Math.round((240 * src.height) / Math.max(1, src.width));
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch {
    return null;
  }
}

// extra: { why, round, items, checks } from the workshop.
function savePlan(name, extra = {}) {
  const plan = {
    name,
    bricks: planner.snapshot(),
    terrain: world.terrainDiff(),
    edits: world.editsSnapshot(planner.tiles),
    scores: { ...planner.scores },
    summary: { ...planner.summary },
    greening: greeningSummary(greenNow),
    why: extra.why ?? null,
    round: extra.round ?? null,
    items: extra.items ?? [],
    checks: extra.checks ?? null,
    thumb: thumbnail(),
    saved: Date.now(),
  };
  const i = plans.list.findIndex((p) => p.name === name);
  if (i >= 0) plans.list[i] = plan;
  else plans.list.push(plan);
  Object.assign(plans, { active: name, dirty: false, terrainDirty: false, armed: undefined });
  writePlans();
  $('planName').placeholder = nextPlanName();
  renderPlans();
  updateWorkshop();
  recordPlan(plan);
  toast(t(i >= 0 ? 'plans.updated' : 'plans.saved', { name }));
  return plan;
}

// ----- export / import -----

const PLAN_FILE = 'realterra-plans';

$('exportPlans').onclick = () => {
  if (!planner) return;
  if (!plans.list.length) return toast(t('plans.noneExport'));
  const file = {
    format: PLAN_FILE,
    version: 1,
    place: { name: sel.name, lat: sel.lat, lon: sel.lon, size: sel.size },
    plans: plans.list.map(({ name, bricks, terrain, edits, why, round, items, checks, thumb, saved }) => ({
      name, bricks, terrain: terrain ?? null, edits: edits ?? null, why: why ?? null, round: round ?? null, items: items ?? [], checks: checks ?? null, thumb: thumb ?? null, saved,
    })),
  };
  const blob = new Blob([JSON.stringify(file, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${sel.name.replace(/[^\w-]+/g, '_')}_${sel.size / 1000}km_plans.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(t('plans.exported', { n: plans.list.length }));
};

$('importPlans').onclick = () => $('importFile').click();
$('importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !planner) return;
  try {
    toast(importPlans(JSON.parse(await f.text())));
  } catch (err) {
    toast(t('plans.importFail', { msg: err.message }));
  }
});

// Bricks are grid cell indices, so a file only fits the same place and area size.
// Scores are recomputed here rather than trusted from the file.
function importPlans(file) {
  if (file?.format !== PLAN_FILE || !Array.isArray(file.plans)) throw new Error(t('plans.notFile'));
  const p = file.place ?? {};
  if (p.size !== sel.size || Math.abs(p.lat - sel.lat) > 1e-4 || Math.abs(p.lon - sel.lon) > 1e-4) {
    throw new Error(t('plans.otherPlace', { name: p.name ?? '?', km: p.size / 1000 }));
  }
  const n = G * G;
  // Parks and transit hubs have no floors; older saves store null for them.
  const validBrick = (b) => Array.isArray(b) && Number.isInteger(b[0]) && b[0] >= 0 && b[0] < n && TYPOLOGIES[b[1]]
    && (TYPOLOGIES[b[1]].floors ? Number.isFinite(b[2]) && b[2] >= 1 && b[2] <= 60 : true);
  let added = 0, skipped = 0;
  for (const raw of file.plans) {
    if (typeof raw?.name !== 'string' || !Array.isArray(raw.bricks) || !raw.bricks.every(validBrick)) {
      skipped++;
      continue;
    }
    let name = raw.name.trim().slice(0, 40) || nextPlanName();
    for (let k = 2; plans.list.some((q) => q.name === name); k++) name = `${raw.name.trim().slice(0, 34)} (${k})`;
    const bricks = raw.bricks.map(([c, type, floors]) => [c, type, TYPOLOGIES[type].floors ? Math.round(floors) : 0]);
    const sim = planner.simulate(bricks);
    const terrain = World.validTerrainDiff(raw.terrain, world.N) ? raw.terrain : null;
    const edits = World.validEdits(raw.edits) ? raw.edits : null;
    // Scores here cover the bricks only; loading the plan recomputes them with its edits.
    const why = validWhy(raw.why) ? raw.why : null;
    const round = raw.round === 'dream' || raw.round === 'reality' ? raw.round : null;
    const items = Array.isArray(raw.items) ? raw.items.filter((it) => typeof it?.id === 'string' && Number.isFinite(it.n)) : [];
    const thumb = typeof raw.thumb === 'string' && raw.thumb.startsWith('data:image/') ? raw.thumb : null;
    const checks = raw.checks && typeof raw.checks === 'object' ? raw.checks : null;
    plans.list.push({ name, bricks, terrain, edits, why, round, items, checks, thumb, greening: null, scores: sim.scores, summary: sim.summary, saved: Number(raw.saved) || Date.now() });
    added++;
  }
  writePlans();
  $('planName').placeholder = nextPlanName();
  refreshDashboard();
  return t(skipped ? 'plans.importedSkip' : 'plans.imported', { n: added, skipped });
}

function validWhy(w) {
  const strs = (a) => Array.isArray(a) && a.every((v) => typeof v === 'string');
  return w && typeof w === 'object' && strs(w.reasons) && Array.isArray(w.items)
    && w.items.every((it) => typeof it?.id === 'string' && strs(it.reasons)) && (w.note === undefined || typeof w.note === 'string');
}

// Loads a saved plan (or the real city for null). Unsaved bricks need a second click, unless
// force is set by a caller that has already asked.
function switchPlan(plan, { force = false } = {}) {
  const id = plan ? plan.name : '';
  if (!force && hasUnsaved() && plans.armed !== id) {
    plans.armed = id;
    toast(t('plans.unsavedSwitch'));
    return;
  }
  plans.armed = undefined;
  // Order matters: clear bricks, rewind player edits, replay the plan's edits, then lay its bricks
  // (which clear their cells) and finally fit everything to its terrain.
  planner.load([]);
  world.resetEdits();
  const exact = world.applyEdits(plan?.edits ?? null);
  planner.load(plan ? plan.bricks : []);
  world.applyTerrainDiff(plan?.terrain ?? null); // plans saved before terrain support get the loaded terrain
  world.finishEdit();
  if (!exact) toast(t('plans.inexact'));
  clearHistory(); // loading rebuilds every brick, so older undo steps no longer line up
  updateGreening();
  if (plan) {
    // Refresh the stored numbers so the comparison matches what is on screen.
    plan.scores = { ...planner.scores };
    plan.summary = { ...planner.summary };
    plan.greening = greeningSummary(greenNow);
    writePlans();
  }
  log('load_plan', { plan: plan?.name ?? null });
  plans.active = plan ? plan.name : null;
  plans.dirty = plans.terrainDirty = false;
  updateStats();
  refreshDashboard();
  refreshOverlay();
  if ($('agentsToggle').checked) agents.setTrips(planner.trips);
}

function deletePlan(plan) {
  plans.list = plans.list.filter((p) => p !== plan);
  if (plans.active === plan.name) plans.active = null;
  if (plans.pinned === plan.name) plans.pinned = null;
  writePlans();
  $('planName').placeholder = nextPlanName();
  refreshDashboard();
}

function planRow(label, meta, active, onLoad, onDelete) {
  const li = document.createElement('li');
  li.classList.toggle('on', active);
  const load = document.createElement('button');
  load.className = 'plan-load';
  load.title = t('plans.load');
  const name = document.createElement('span');
  name.textContent = label;
  const info = document.createElement('small');
  info.textContent = meta;
  load.append(name, info);
  load.onclick = onLoad;
  li.append(load);
  if (onDelete) {
    const del = document.createElement('button');
    del.className = 'plan-del';
    del.textContent = '×';
    del.title = t('plans.delete');
    del.onclick = () => {
      if (del.dataset.armed) return onDelete();
      del.dataset.armed = '1';
      del.textContent = t('plans.deleteQ');
      setTimeout(() => {
        delete del.dataset.armed;
        del.textContent = '×';
      }, 2500);
    };
    li.append(del);
  }
  return li;
}

function renderPlans() {
  const rows = [planRow(t('plans.real'), t('plans.noBricks'), plans.active === null && planner.tiles.size === 0, () => switchPlan(null))];
  for (const p of plans.list) {
    const edited = plans.active === p.name && (plans.dirty || plans.terrainDirty) ? ` · ${t('plans.edited')}` : '';
    const parts = [t('plans.bricks', { n: p.bricks.length }), p.terrain && t('plans.terrain'), p.edits && t('plans.edits')].filter(Boolean).join(' + ');
    const tag = p.round ? `${t(`round.${p.round}`)} · ` : '';
    rows.push(planRow(p.name, `${tag}${parts}${edited}`, plans.active === p.name, () => switchPlan(p), () => deletePlan(p)));
  }
  $('planList').replaceChildren(...rows);
  renderCompare();
  $('planNote').textContent = plans.stored ? t('plans.note') : t('plans.noStorage');
}

// Columns: the real city, every saved plan, and the current bricks if they are unsaved.
function compareColumns() {
  const cols = [{ id: '', label: t('plans.real'), ...planner.initial, greening: greenBase }];
  for (const p of plans.list) cols.push({ id: p.name, label: p.name, scores: p.scores, summary: p.summary, greening: p.greening });
  if (hasUnsaved()) cols.push({ id: '*', label: t('plans.unsaved'), scores: planner.scores, summary: planner.summary, greening: greenNow });
  return cols;
}

function renderCompare() {
  const cols = compareColumns();
  $('compareWrap').hidden = cols.length < 2;
  if (cols.length < 2) {
    $('compare').replaceChildren();
    return;
  }
  // Greening rows need numbers saved with the plan; imported plans have none until loaded.
  const green = (f) => (c) => (c.greening ? f(c.greening) : null);
  const rows = [
    ...INDICATORS.map((ax) => ({ label: t(`ind.${ax.id}.short`), get: (c) => Math.round(c.scores[ax.id] * 100), better: 1 })),
    { label: t('cmp.residents'), get: (c) => c.summary.residents, fmt: (v) => compact.format(v), better: 0 },
    { label: t('cmp.jobs'), get: (c) => c.summary.jobs, fmt: (v) => compact.format(v), better: 0 },
    { label: t('cmp.car'), get: (c) => Math.round(c.summary.car * 100), fmt: (v) => `${v}%`, better: -1 },
    { label: t('cmp.co2'), get: (c) => Math.round(c.summary.co2Day), better: -1 },
    { label: t('cmp.canopy'), get: green((g) => Math.round(g.canopyPct * 10) / 10), fmt: (v) => `${v}%`, better: 1 },
    { label: t('cmp.heat'), get: green((g) => Math.round(heatDelta(g, greenBase) * 10) / 10), fmt: (v) => gfmt.dT(v), better: -1 },
    { label: t('cmp.runoff'), get: green((g) => Math.round(g.runoffM3)), fmt: (v) => compact.format(v), better: -1 },
    { label: t('cmp.water'), get: green((g) => Math.round(g.waterM3 * 10) / 10), better: -1 },
    { label: t('cmp.cost'), get: green((g) => Math.round(g.cost)), fmt: (v) => compact.format(v), better: 0 },
  ];
  const activeId = plans.active ?? (planner.tiles.size ? '*' : '');
  const head = document.createElement('tr');
  head.append(document.createElement('th'));
  for (const col of cols) {
    const th = document.createElement('th');
    th.classList.toggle('active', col.id === (hasUnsaved() ? '*' : activeId));
    th.classList.toggle('pinned', col.id === plans.pinned);
    const b = document.createElement('button');
    b.textContent = col.label;
    b.title = t('cmp.showRadar', { name: col.label });
    b.onclick = () => {
      plans.pinned = plans.pinned === col.id ? null : col.id;
      refreshDashboard();
    };
    th.append(b);
    head.append(th);
  }
  const thead = document.createElement('thead');
  thead.append(head);
  const tbody = document.createElement('tbody');
  for (const r of rows) {
    const vals = cols.map(r.get);
    const known = vals.filter((v) => v !== null);
    const best = !known.length ? null : r.better > 0 ? Math.max(...known) : r.better < 0 ? Math.min(...known) : null;
    const spread = known.length > 1 && Math.max(...known) !== Math.min(...known);
    const tr = document.createElement('tr');
    const label = document.createElement('td');
    label.textContent = r.label;
    tr.append(label);
    vals.forEach((v) => {
      const td = document.createElement('td');
      td.textContent = v === null ? '–' : r.fmt ? r.fmt(v) : v;
      if (best !== null && spread && v === best) td.className = 'best';
      tr.append(td);
    });
    tbody.append(tr);
  }
  $('compare').replaceChildren(thead, tbody);
}

// ---------- missions ----------

const missions = {
  list: [], active: null, won: false, wonStars: 0, wonBricks: 0, results: {}, armed: null,
  hintCount: 0, // how many witness bricks have been revealed this run
};
const HINT_STEP = 3;

// Revealed witness bricks the player has not yet placed as shown.
function openHints() {
  const m = missions.active;
  if (!m || missions.won || !missions.hintCount || !planner) return [];
  return m.witness.slice(0, missions.hintCount).filter(([c, type, floors]) => {
    const t = planner.tiles.get(c);
    return !t || t.type !== type || (TYPOLOGIES[type].floors && t.floors < floors);
  });
}

// Ghost buildings over hint cells: ground paint alone hides under roads and real buildings.
const hintGroup = new THREE.Group();
scene.add(hintGroup);
scene.add(gameMarks);
const hintMats = new Map();
const hintFill = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, depthWrite: false });

function hintMaterials(color) {
  if (!hintMats.has(color)) {
    const fill = hintFill.clone();
    fill.color.set(color);
    hintMats.set(color, { fill, line: new THREE.LineBasicMaterial({ color }) });
  }
  return hintMats.get(color);
}

function refreshHintGhosts() {
  for (const o of hintGroup.children) o.geometry.dispose();
  hintGroup.clear();
  for (const [c, type, floors] of openHints()) {
    const t = TYPOLOGIES[type];
    const [x, z] = planner.center(c);
    const side = planner.cell * Math.sqrt(t.coverage ?? 0.8);
    const h = t.coverage ? floors * 3.2 : type === 'transit' ? 6 : 3;
    const geo = new THREE.BoxGeometry(side, h, side).translate(0, h / 2, 0);
    const { fill, line } = hintMaterials(t.color);
    const box = new THREE.Mesh(geo, fill);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), line);
    box.position.set(x, world.yAt(x, z), z);
    edges.position.copy(box.position);
    box.renderOrder = edges.renderOrder = 5;
    hintGroup.add(box, edges);
  }
}

function hintText(bricks) {
  const groups = new Map();
  for (const [, type, floors] of bricks) {
    const key = `${type}|${TYPOLOGIES[type].floors ? floors : 0}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return [...groups].map(([key, n]) => {
    const [type, floors] = key.split('|');
    return `${n} × ${t(`brick.${type}`)}${+floors ? ` (${t('ms.floors', { n: floors })})` : ''}`;
  }).join(', ');
}

function missionsKey() {
  return `realterra.missions.${sel.lat.toFixed(4)},${sel.lon.toFixed(4)},${sel.size}`;
}

function readMissionResults() {
  try {
    const r = JSON.parse(localStorage.getItem(missionsKey()) ?? '{}');
    missions.results = r && typeof r === 'object' ? r : {};
  } catch {
    missions.results = {};
  }
}

function writeMissionResults() {
  try {
    localStorage.setItem(missionsKey(), JSON.stringify(missions.results));
  } catch {
    // Storage unavailable: results last for this page only.
  }
}

const starText = (n) => '★'.repeat(n) + '☆'.repeat(3 - n);

function starsEl(n) {
  const span = document.createElement('span');
  span.className = 'stars';
  span.setAttribute('aria-label', `${n} of 3 stars`);
  for (let k = 0; k < 3; k++) {
    const s = document.createElement('span');
    s.textContent = '★';
    if (k >= n) s.className = 'off';
    span.append(s);
  }
  return span;
}

function renderMissions() {
  const earned = missions.list.reduce((n, m) => n + (missions.results[m.id]?.stars ?? 0), 0);
  $('missionIntro').textContent = missions.list.length
    ? t('ms.intro', { n: missions.list.length, place: sel.name, earned, max: missions.list.length * 3 })
    : t('ms.none');
  $('missionList').replaceChildren(...missions.list.map((m) => {
    const li = document.createElement('li');
    li.className = 'mission';
    li.classList.toggle('active', missions.active?.id === m.id);
    const head = document.createElement('div');
    head.className = 'mission-head';
    const title = document.createElement('strong');
    title.textContent = m.title;
    const diff = document.createElement('span');
    diff.className = `diff diff-${m.level}`;
    diff.textContent = m.difficulty;
    head.append(title, diff);
    const brief = document.createElement('p');
    brief.className = 'muted small';
    brief.textContent = m.brief;
    const goals = document.createElement('ul');
    for (const g of m.goals) {
      const gl = document.createElement('li');
      gl.textContent = g.label;
      goals.append(gl);
    }
    const foot = document.createElement('div');
    foot.className = 'mission-foot';
    const best = missions.results[m.id];
    let result;
    if (best) {
      result = starsEl(best.stars);
      result.title = t('ms.best', { n: best.bricks });
    } else {
      result = document.createElement('span');
      result.className = 'muted small';
      result.textContent = t('ms.notDone');
    }
    const start = document.createElement('button');
    const active = missions.active?.id === m.id;
    start.textContent = t(active ? 'ms.inProgress' : best ? 'ms.again' : 'ms.start');
    start.disabled = active;
    start.onclick = () => startMission(m);
    foot.append(result, start);
    li.append(head, brief, goals, foot);
    return li;
  }));
}

// Back to the city as loaded: no bricks, edits or terrain changes, and no undo history.
function resetToReal() {
  planner.load([]);
  world.resetEdits();
  planner.compute();
  world.applyTerrainDiff(null);
  world.finishEdit();
  clearHistory();
  Object.assign(plans, { active: null, dirty: false, terrainDirty: false, armed: undefined });
  updateGreening();
  updateStats();
  refreshDashboard();
  refreshOverlay();
  if ($('agentsToggle').checked) agents.setTrips(planner.trips);
}

// Starts from the real city so the brick budget is fair. Unsaved bricks need a second click.
function startMission(m) {
  if (roundKind()) return toast(t('round.noMissions'));
  if (hasUnsaved() && missions.armed !== m.id) {
    missions.armed = m.id;
    toast(t('ms.resetWarn'));
    return;
  }
  missions.armed = null;
  Object.assign(missions, { active: m, won: false, wonStars: 0, wonBricks: 0, hintCount: 0 });
  resetToReal();
  setTool('plan');
  renderMissions();
  setSheet(false); // on phones, close the panel sheet so the grid is in view
  log('mission_start', { mission: m.id });
  toast(t('ms.started', { title: m.title }));
}

function abandonMission() {
  Object.assign(missions, { active: null, won: false, hintCount: 0 });
  updateMissionHud();
  renderMissions();
  refreshOverlay();
}

// Redraws the goal tracker and runs the win check; called after every scoring change.
function updateMissionHud() {
  const m = missions.active;
  $('missionHud').hidden = !m;
  if (!m) return;
  const r = checkMission(m, planner);
  if (r.done && !missions.won) {
    const stars = Math.min(starsFor(m, r.bricks), missions.hintCount ? 2 : 3);
    Object.assign(missions, { won: true, wonStars: stars, wonBricks: r.bricks });
    const prev = missions.results[m.id];
    if (!prev || stars > prev.stars || (stars === prev.stars && r.bricks < prev.bricks)) {
      missions.results[m.id] = { stars, bricks: r.bricks, at: Date.now() };
      writeMissionResults();
    }
    log('mission_won', { mission: m.id, stars, bricks: r.bricks });
    toast(t('ms.complete', { title: m.title, stars: starText(stars), n: r.bricks, budget: m.budget }));
    renderMissions();
  }
  $('missionHud').classList.toggle('won', missions.won);
  $('mhudKicker').textContent = missions.won
    ? `${t('ms.completeKicker')} · ${starText(missions.wonStars)}`
    : `${t('ms.kicker')} · ${m.difficulty}${missions.hintCount ? ` · ${t('ms.hintsUsed')}` : ''}`;
  $('mhudTitle').textContent = m.title;
  $('mhudSave').hidden = !missions.won;
  $('mhudClose').textContent = t(missions.won ? 'ui.close' : 'ms.abandon');
  const left = m.witness.length - missions.hintCount;
  $('mhudHint').hidden = missions.won;
  $('mhudHint').disabled = left <= 0;
  $('mhudHint').textContent = missions.hintCount ? t('ms.hintLeft', { n: Math.max(0, left) }) : t('ms.hint');
  const open = missions.won ? [] : openHints();
  $('mhudHintText').hidden = !open.length;
  $('mhudHintText').textContent = open.length ? t('ms.try', { what: hintText(open) }) : '';
  $('mhudGoals').replaceChildren(...r.goals.map((g, i) => {
    const li = document.createElement('li');
    li.classList.toggle('met', g.met);
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.textContent = g.met ? '✓' : '○';
    const label = document.createElement('span');
    label.textContent = g.label;
    const val = document.createElement('span');
    val.className = 'val';
    val.textContent = goalValueText(g, g.value);
    li.append(tick, label, val);
    if (i === 0 && !g.met) {
      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = `${Math.round(g.progress * 100)}%`;
      bar.append(fill);
      li.append(bar);
    }
    return li;
  }));
}

$('mhudClose').onclick = abandonMission;
$('mhudSave').onclick = () => {
  const m = missions.active;
  if (m) savePlan(`${m.title} ${starText(missions.wonStars)}`);
};
$('mhudHint').onclick = () => {
  const m = missions.active;
  if (!m || missions.won) return;
  missions.hintCount = Math.min(m.witness.length, missions.hintCount + HINT_STEP);
  if (state.tool !== 'plan') setTool('plan');
  updateMissionHud();
  refreshOverlay();
};

// ---------- tools ----------

const state = {
  tool: 'orbit', radius: {}, strength: 5, buildType: 'house', rot: 0, active: false, target: 0, plantAcc: 0,
  planType: 'housing', floors: Object.fromEntries(Object.entries(TYPOLOGIES).map(([k, ty]) => [k, ty.floors])),
  lastCell: -1, overlay: 'off',
  species: null, // index into SPECIES for Plant and Yard, or null for the local mix
  yard: null, // { ix, iz }: north-west cover cell of the yard being edited
  yardPick: { kind: 'plant' }, // Yard tool: 'plant', { kind: 'cover', cover }, or 'remove'
  lastCover: '',
  snap: true, // Build: face the nearest road
  shift: false, // Shift held: place freely, or drag a rectangle of bricks
  planMode: 'paint', // Plan: 'paint' cell by cell or 'rect'
  plantMode: 'brush', // Plant: 'brush', 'line' or 'road'
  spacing: 10, // Plant line and road modes: metres between trees
  yardMode: 'paint', // Yard ground: 'paint', 'rect' or 'fill'
  rect: null, // rectangle being dragged: { plan: true, start, end } (cells) or { yard: true, start, end } ([ix, iz])
  lineStart: null, // Plant line mode: [x, z] where the drag began
  plantSpots: [], // Plant line and road modes: where trees would go
  alt: false, // Alt held: Plant erases, Plan picks up a brick
  buildMode: 'place', // Build: 'place', 'row' or 'select'
  selected: null, // Build select: the player building selected
  press: null, // Build select: { b, x, y, offset } while a press may turn into a move
  moving: null, // Build select: { b, spec, offset } while dragging a building
  clipboard: null, // Build: spec of a copied building
  paste: false, // Build: placing copies of the clipboard
  row: null, // Build row: { x, z, rot, dir } where the row starts
  rowList: null, // Build row: placements under way
  place: null, // Build: the last placement worked out for the cursor
  hoverCell: -1, // Plan: the grid cell under the pointer
};
for (const tl of TOOLS) if (tl.radius) state.radius[tl.id] = tl.radius;

for (const tl of TOOLS) {
  const b = document.createElement('button');
  b.dataset.tool = tl.id;
  const icon = document.createElement('span');
  icon.className = 'tool-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = tl.icon;
  const label = document.createElement('span');
  label.className = 'tool-label';
  const kbd = document.createElement('kbd');
  kbd.textContent = tl.key;
  b.append(icon, label, kbd);
  b.onclick = () => setTool(tl.id);
  $('tools').append(b);
}
for (const id of Object.keys(BUILD_TYPES)) {
  const b = document.createElement('button');
  b.dataset.type = id;
  b.classList.toggle('on', id === state.buildType);
  b.onclick = () => {
    state.buildType = id;
    state.paste = false;
    for (const o of $('buildTypes').children) o.classList.toggle('on', o === b);
    renderSelectInfo();
    needsPick = true;
  };
  $('buildTypes').append(b);
}

// Brick palette for the planning grid.
for (const [id, ty] of [...Object.entries(TYPOLOGIES), ['erase', { color: '#9aa5b1' }]]) {
  const b = document.createElement('button');
  b.dataset.type = id;
  const sw = document.createElement('i');
  sw.style.background = ty.color;
  b.append(sw, document.createElement('span'));
  b.onclick = () => setPlanType(id);
  $('planTypes').append(b);
}

// Text on the tool bar and palettes, redone when the language changes.
function renderToolLabels() {
  for (const b of $('tools').children) {
    b.querySelector('.tool-label').textContent = t(`tool.${b.dataset.tool}`);
    b.title = `${t(`tool.${b.dataset.tool}`)} (${toolById[b.dataset.tool].key})`;
  }
  for (const b of $('buildTypes').children) b.textContent = t(`build.${b.dataset.type}`);
  for (const b of $('planTypes').children) b.querySelector('span').textContent = t(b.dataset.type === 'erase' ? 'brick.erase' : `brick.${b.dataset.type}`);
  renderCoverPalette();
}

// ----- plant palette (Plant and Yard tools) -----

function speciesInfo(i) {
  if (i === null) return t('sp.mixInfo');
  const s = SPECIES[i];
  const native = s.native === null ? '' : ` · ${t(s.native ? 'sp.native' : 'sp.notNative')}`;
  return `${t(`sp.${s.id}`)}${s.sci ? ` (${s.sci})` : ''} · ${t('sp.shade')} ${'●'.repeat(s.shade)}${'○'.repeat(3 - s.shade)}${s.food ? ` · ${t('sp.food')}` : ''}${native} · 💧 ${s.water} L/${t('u.day')} · RM ${s.cost}`;
}

function renderPlantPalette() {
  const lat = world ? world.frame.lat : sel.lat;
  const chips = [null, ...paletteFor(lat)].map((i) => {
    const s = i === null ? null : SPECIES[i];
    const lock = locked(i);
    const b = el('button', {
      type: 'button',
      disabled: lock,
      class: `sp-chip${state.species === i && (state.tool !== 'yard' || state.yardPick.kind === 'plant') ? ' on' : ''}`,
      title: lock ? t('gm.locked') : speciesInfo(i),
      onclick: () => {
        state.species = i;
        state.yardPick = { kind: 'plant' };
        renderPlantPalette();
        renderCoverPalette();
        needsPick = true;
      },
    },
    el('span', { class: 'chip-icon', text: lock ? '🔒' : s ? s.icon : '🎲', 'aria-hidden': 'true' }),
    el('span', { text: s ? t(`sp.${s.id}`) : t('sp.mix') }),
    s ? el('small', { class: 'sp-tags', text: `${s.shade >= 2 ? '☂️' : ''}${s.food ? '🍎' : ''}${s.native ? '🌿' : ''}` }) : null);
    return b;
  });
  $('speciesList').replaceChildren(...chips);
  $('speciesInfo').textContent = speciesInfo(state.species);
}

function renderCoverPalette() {
  const pick = state.yardPick;
  $('coverList').replaceChildren(...COVERS.map((cv, i) => el('button', {
    type: 'button',
    class: pick.kind === 'cover' && pick.cover === i ? 'on' : '',
    onclick: () => { state.yardPick = { kind: 'cover', cover: i }; renderCoverPalette(); renderPlantPalette(); needsPick = true; },
  }, el('i', { style: `background:${cv.color}` }), el('span', { text: `${cv.icon} ${t(`cover.${cv.id}`)}` }))),
  el('button', {
    type: 'button',
    class: pick.kind === 'remove' ? 'on' : '',
    onclick: () => { state.yardPick = { kind: 'remove' }; renderCoverPalette(); renderPlantPalette(); needsPick = true; },
  }, el('i', { style: 'background:#55606b' }), el('span', { text: `🧹 ${t('yard.remove')}` })));
  if (pick.kind === 'cover') {
    const cv = COVERS[pick.cover];
    $('coverInfo').textContent = t('yard.coverInfo', { name: t(`cover.${cv.id}`), runoff: Math.round(cv.runoff * 100), water: cv.water, cost: cv.cost });
  } else $('coverInfo').textContent = pick.kind === 'remove' ? t('yard.removeInfo') : '';
}

function setPlanType(id) {
  state.planType = id;
  for (const o of $('planTypes').children) o.classList.toggle('on', o.dataset.type === id);
  const floors = state.floors[id];
  $('floorsRow').hidden = !floors;
  if (floors) {
    $('floors').value = floors;
    $('floorsOut').textContent = floors;
  }
  needsPick = true;
}

$('floors').addEventListener('input', (e) => {
  state.floors[state.planType] = +e.target.value;
  $('floorsOut').textContent = e.target.value;
  needsPick = true;
});

// Mode buttons for Plan, Plant and Yard.
function wireModes(id, key, after) {
  for (const b of $(id).children) {
    b.onclick = () => {
      state[key] = b.dataset.mode;
      for (const o of $(id).children) o.classList.toggle('on', o === b);
      after?.();
      needsPick = true;
    };
  }
}
wireModes('planMode', 'planMode');
wireModes('buildMode', 'buildMode', () => {
  state.row = null;
  state.press = null;
  state.paste = false;
  renderSelectInfo();
});
wireModes('yardMode', 'yardMode');
wireModes('plantMode', 'plantMode', () => {
  $('spacingRow').hidden = state.plantMode !== 'line' && state.plantMode !== 'road';
  $('brushOpts').hidden = state.plantMode === 'line' || state.plantMode === 'road';
});

function setMode(id, key, mode) {
  state[key] = mode;
  for (const o of $(id).children) o.classList.toggle('on', o.dataset.mode === mode);
}
$('spacing').addEventListener('input', (e) => {
  state.spacing = +e.target.value;
  $('spacingOut').textContent = `${state.spacing} m`;
  needsPick = true;
});
$('spacingOut').textContent = `${state.spacing} m`;
$('snapToggle').addEventListener('change', (e) => {
  state.snap = e.target.checked;
  needsPick = true;
});

function setRadius(r) {
  r = Math.round(Math.min(400, Math.max(5, r)));
  state.radius[state.tool] = r;
  $('radius').value = r;
  $('radiusOut').textContent = `${r} m`;
  needsPick = true;
}

function setTool(id) {
  if (photo && id !== 'orbit') {
    toast(t('photo.paused'));
    return;
  }
  if (state.tool !== id) log('tool', { tool: id });
  state.tool = id;
  state.active = false;
  const tl = toolById[id];
  for (const b of $('tools').children) b.classList.toggle('on', b.dataset.tool === id);
  $('brushOpts').hidden = !tl.brush;
  $('toolOpts').classList.toggle('empty', id === 'orbit'); // phones hide the options sheet for Look
  $('strengthRow').hidden = !(tl.sculpt || id === 'plant');
  $('buildOpts').hidden = id !== 'build';
  $('planOpts').hidden = id !== 'plan';
  $('plantOpts').hidden = id !== 'plant' && id !== 'yard';
  $('yardOpts').hidden = id !== 'yard';
  $('plantModeRow').hidden = id !== 'plant';
  if (id === 'plant') $('brushOpts').hidden = state.plantMode === 'line' || state.plantMode === 'road';
  state.selected = null;
  state.press = null;
  state.paste = false;
  state.row = null;
  if (id === 'build') renderSelectInfo();
  if (id === 'yard') renderYardTools();
  showCrowns(null);
  state.rect = null;
  state.lineStart = null;
  hidePlanPreview();
  showPlantSpots(null);
  if (id === 'plan') {
    setTab('plan');
    if (state.overlay === 'off') setOverlayMode('landuse');
  }
  if (id === 'plant' && state.yardPick.kind !== 'plant') state.yardPick = { kind: 'plant' };
  if (id === 'plant' || id === 'yard') {
    renderPlantPalette();
    renderCoverPalette();
  }
  world?.showYard(id === 'yard' ? state.yard : null);
  if (tl.brush) setRadius(state.radius[id]);
  renderToolHint();
  controls.mouseButtons = id === 'orbit'
    ? { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
    : { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  // Touch: Look keeps one-finger orbit; tools take one finger and orbit/zoom with two.
  controls.touches = id === 'orbit'
    ? { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }
    : { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  needsPick = true;
  refreshOverlay();
}

function renderToolHint() {
  const id = state.tool;
  const hint = id === 'yard' && !state.yard ? t('hint.yardPick', { click: t(COARSE ? 'click.touch' : 'click.mouse') }) : toolHint(id);
  $('toolHint').textContent = id === 'orbit' ? hint : `${hint} ${t(COARSE ? 'view.touch' : 'view.mouse')}`;
}

// Phones: the side panel is a sheet opened from the top bar; the mission tracker folds to its title.
function setSheet(open) {
  document.body.classList.toggle('side-open', open);
  $('panelBtn').setAttribute('aria-expanded', String(open));
  $('panelBtn').textContent = open ? '✕' : '☰';
}
$('panelBtn').onclick = () => setSheet(!document.body.classList.contains('side-open'));
$('missionHud').querySelector('.mhud-head').addEventListener('click', (e) => {
  if (e.target.closest('button')) return;
  $('missionHud').classList.toggle('collapsed');
});

const ROT_STEP = Math.PI / 12; // 15°
$('rotateBtn').onclick = () => rotateBy(ROT_STEP);
$('rotateBackBtn').onclick = () => rotateBy(-ROT_STEP);
$('dupBtn').onclick = () => duplicateSelected();
$('delBtn').onclick = () => deleteSelected();
$('copyYardBtn').onclick = () => copyYard();
$('radius').addEventListener('input', (e) => setRadius(+e.target.value));
$('strength').addEventListener('input', (e) => {
  state.strength = +e.target.value;
  $('strengthOut').textContent = state.strength;
});
$('strengthOut').textContent = state.strength;

// Brush cursor: a ribbon ring draped over the terrain (WebGL lines are always 1 px thin).
const RING_SEG = 72;
const ringGeo = new THREE.BufferGeometry();
ringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((RING_SEG + 1) * 2 * 3), 3));
ringGeo.setIndex(Array.from({ length: RING_SEG }, (_, i) => {
  const a = i * 2;
  return [a, a + 1, a + 2, a + 1, a + 3, a + 2];
}).flat());
const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
  depthTest: false, transparent: true, opacity: 0.9, side: THREE.DoubleSide,
}));
ring.renderOrder = 10;
ring.frustumCulled = false;
ring.visible = false;
scene.add(ring);

const ghost = new THREE.Mesh(
  new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
  new THREE.MeshStandardMaterial({ color: 0xffb000, transparent: true, opacity: 0.55, depthWrite: false }),
);
ghost.visible = false;
scene.add(ghost);

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerIn = false;
let needsPick = false;
let hit = null;

function pick() {
  if (!pointerIn) return null;
  camera.updateMatrixWorld(); // pointer events can arrive before the next render
  raycaster.setFromCamera(pointer, camera);
  let best = world.raycastTerrain(raycaster.ray);
  if (state.tool === 'bulldoze' || (state.tool === 'build' && state.buildMode === 'select' && !state.moving && !state.paste)) {
    const b = world.pickBuilding(raycaster.ray);
    if (b && (!best || b.distance < best.distance)) best = b;
  }
  return best;
}

// Drapes the cursor ribbon along a closed outline of RING_SEG + 1 points around (cx, cz).
function drapeOutline(points, cx, cz, geo = ringGeo) {
  const w = Math.max(0.6, Math.hypot(camera.position.x - cx, camera.position.y - world.yAt(cx, cz), camera.position.z - cz) * 0.004);
  const pos = geo.attributes.position;
  points.forEach(([x, z], i) => {
    const len = Math.hypot(x - cx, z - cz) || 1;
    const ux = (x - cx) / len * w, uz = (z - cz) / len * w;
    const y = world.yAt(x, z) + 1.5;
    pos.setXYZ(i * 2, x - ux, y, z - uz);
    pos.setXYZ(i * 2 + 1, x + ux, y, z + uz);
  });
  pos.needsUpdate = true;
}

// Points along a rectangle's outline, for the draped cursor ribbon.
function rectOutline([x0, z0, x1, z1]) {
  const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const per = RING_SEG / 4;
  return Array.from({ length: RING_SEG + 1 }, (_, i) => {
    const k = Math.min(3, Math.floor(i / per)), f = (i - k * per) / per;
    const a = corners[k], b = corners[(k + 1) % 4];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  });
}

function circleOutline(x, z, r) {
  return Array.from({ length: RING_SEG + 1 }, (_, i) => {
    const a = i / RING_SEG * Math.PI * 2;
    return [x + Math.cos(a) * r, z + Math.sin(a) * r];
  });
}

function updateCursor() {
  const tl = toolById[state.tool];
  const cell = hit && state.tool === 'plan' ? planner.cellAt(hit.point.x, hit.point.z) : -1;
  const yard = hit && state.tool === 'yard' && state.yard && (inYard(hit.point.x, hit.point.z) || state.rect?.yard);
  const spots =hit && state.tool === 'plant' && state.plantMode !== 'brush';
  ring.visible = !!(hit && tl.brush && !spots) || cell >= 0 || !!yard;
  ghost.visible = false;
  state.hoverCell = cell;
  state.plantSpots = spots ? plantSpots() : [];
  showPlantSpots(spots ? state.plantSpots : null);
  showCrowns(hit && (state.tool === 'plant' || state.tool === 'yard') ? hit.point : null);
  if (cell >= 0) {
    if (state.rect?.plan) state.rect.end = cell;
    const [a, b] = state.rect?.plan ? [state.rect.start, cell] : [cell, cell];
    const bounds = boundsOf(planner.cellRect(a), planner.cellRect(b));
    drapeOutline(rectOutline(bounds), (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2);
    const def = TYPOLOGIES[state.planType];
    ring.material.color.set(def ? def.color : '#ffffff');
    showPlanPreview(rectCells(a, b));
  } else {
    hidePlanPreview();
  }
  if (yard) {
    const { x, z } = hit.point;
    if (state.rect?.yard) {
      state.rect.end = clampToYard(world.coverCellAt(x, z));
      const bounds = boundsOf(world.coverRect(...state.rect.start), world.coverRect(...state.rect.end));
      drapeOutline(rectOutline(bounds), (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2);
      ring.material.color.set(state.yardPick.kind === 'cover' ? COVERS[state.yardPick.cover].color : '#ff9a3c');
    } else if (state.yardPick.kind === 'plant') {
      const s = SPECIES[state.species ?? 0];
      drapeOutline(circleOutline(x, z, state.species === null ? 3 : Math.max(0.8, s.canopy * 0.6)), x, z);
      ring.material.color.setHex(world.isOpen(x, z) ? 0x5fd068 : 0xe0453a);
    } else {
      drapeOutline(rectOutline(world.coverRect(...world.coverCellAt(x, z))), x, z);
      ring.material.color.set(state.yardPick.kind === 'cover' ? COVERS[state.yardPick.cover].color : '#ff9a3c');
    }
  } else if (ring.visible && cell < 0) {
    drapeOutline(circleOutline(hit.point.x, hit.point.z, state.radius[state.tool]), hit.point.x, hit.point.z);
    const erasing = state.tool === 'plant' && (state.plantMode === 'erase' || state.alt);
    ring.material.color.setHex(erasing ? 0xe0453a : tl.color);
  }
  updateBuildCursor();
}

// ----- Build: snapping and blocked spots -----

const SETBACK = 3; // metres from the road's edge to a snapped building's front: pavement and verge

// Where a building would go for the pointer at (x, z): turned to face the nearest road within
// 40 m and set back from it (unless snapping is off or Shift is held), and whether it fits there.
function buildPlacement(x, z, bt = buildTemplate()) {
  let px = x, pz = z, rot = state.rot;
  const road = state.snap && !state.shift ? world.nearestRoad(x, z, 40) : null;
  if (road) {
    const [rx, rz, half, dx, dz] = road;
    let nx = -dz, nz = dx; // across the road, towards the pointer
    if ((x - rx) * nx + (z - rz) * nz < 0) { nx = -nx; nz = -nz; }
    // Its depth runs away from the road; R turns it on top of that.
    const across = Math.abs(Math.cos(state.rot)) * bt.d / 2 + Math.abs(Math.sin(state.rot)) * bt.w / 2;
    const back = half + SETBACK + across;
    px = rx + nx * back;
    pz = rz + nz * back;
    rot = Math.atan2(-dz, dx) + state.rot;
  }
  const ring = world.boxRing(px, pz, bt.w, bt.d, rot);
  return {
    x: px, z: pz, rot, ring, dir: road ? [road[3], road[4]] : null,
    ok: world.canPlace(ring), outside: ring.some(([a, b]) => Math.abs(a) > world.h || Math.abs(b) > world.h),
  };
}

// What Build places: the building being moved, a copy, or the chosen type.
function buildTemplate() {
  if (state.moving) return state.moving.spec;
  if (state.paste && state.clipboard) return state.clipboard;
  const bt = BUILD_TYPES[state.buildType];
  return { w: bt.w, d: bt.d, h: bt.h, cat: bt.cat, color: bt.color, rot: 0 };
}

const own = (b) => !!(b?.mesh && b.spec && !b.tile && b.alive);

// Points round a polygon's outline, for the draped ribbons.
function polyOutline(poly) {
  const lens = poly.map((a, i) => { const b = poly[(i + 1) % poly.length]; return Math.hypot(b[0] - a[0], b[1] - a[1]); });
  const total = lens.reduce((x, y) => x + y, 0) || 1;
  return Array.from({ length: RING_SEG + 1 }, (_, i) => {
    let d = (i / RING_SEG) * total, k = 0;
    while (k < poly.length - 1 && d > lens[k]) { d -= lens[k]; k++; }
    const a = poly[k], b = poly[(k + 1) % poly.length], f = Math.min(1, d / (lens[k] || 1));
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  });
}

// The selected building's outline, in amber.
const selGeo = ringGeo.clone();
const selRing = new THREE.Mesh(selGeo, new THREE.MeshBasicMaterial({ color: 0xffb000, depthTest: false, transparent: true, opacity: 0.95, side: THREE.DoubleSide }));
selRing.renderOrder = 10;
selRing.frustumCulled = false;
selRing.visible = false;
scene.add(selRing);

// See-through blocks for a row of buildings under way: amber where they fit, red where blocked.
const rowGhosts = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
  new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5, depthWrite: false }),
  40,
);
rowGhosts.count = 0;
rowGhosts.frustumCulled = false;
scene.add(rowGhosts);

function updateBuildCursor() {
  if (state.selected && !state.selected.alive) state.selected = null;
  selRing.visible = state.tool === 'build' && !!state.selected;
  if (selRing.visible) drapeOutline(polyOutline(state.selected.ring), state.selected.cx, state.selected.cz, selGeo);
  rowGhosts.count = 0;
  if (state.tool !== 'build' || !hit) return;
  if (state.buildMode === 'select' && !state.moving && !state.paste) {
    const b = hit.building;
    if (own(b) && b !== state.selected) {
      ring.visible = true;
      drapeOutline(polyOutline(b.ring), b.cx, b.cz);
      ring.material.color.setHex(0xffffff);
    }
    return;
  }
  const tpl = buildTemplate();
  if (state.buildMode === 'row' && state.row && !state.paste) {
    state.rowList = rowPlacements(hit.point.x, hit.point.z);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(tpl.w, tpl.h, tpl.d), ps = new THREE.Vector3();
    state.rowList.forEach((p, k) => {
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.rot);
      rowGhosts.setMatrixAt(k, m.compose(ps.set(p.x, world.yOf(world.footprintBase(p.ring)), p.z), q, sc));
      rowGhosts.setColorAt(k, new THREE.Color(p.ok ? 0xffb000 : 0xe0453a));
    });
    rowGhosts.count = state.rowList.length;
    rowGhosts.instanceMatrix.needsUpdate = true;
    if (rowGhosts.instanceColor) rowGhosts.instanceColor.needsUpdate = true;
    return;
  }
  const off = state.moving?.offset ?? [0, 0];
  const p = state.place = buildPlacement(hit.point.x + off[0], hit.point.z + off[1], tpl);
  ghost.visible = true;
  ghost.scale.set(tpl.w, tpl.h, tpl.d);
  ghost.rotation.y = p.rot;
  ghost.position.set(p.x, world.yOf(world.footprintBase(p.ring)), p.z);
  ghost.material.color.setHex(p.ok ? 0xffb000 : 0xe0453a);
}

// Buildings in a row from where the drag began: along the road when it snapped to one, else
// along the drag. Houses touch, like terraces; other types keep 4 m apart.
function rowPlacements(x, z) {
  const tpl = buildTemplate(), r = state.row;
  let dx, dz, len;
  if (r.dir) {
    [dx, dz] = r.dir;
    len = (x - r.x) * dx + (z - r.z) * dz;
    if (len < 0) { dx = -dx; dz = -dz; len = -len; }
  } else {
    len = Math.hypot(x - r.x, z - r.z);
    dx = len > 0.01 ? (x - r.x) / len : 1;
    dz = len > 0.01 ? (z - r.z) / len : 0;
  }
  const rot = r.dir ? r.rot : Math.atan2(-dz, dx) + state.rot;
  // Spacing along the row from the footprint's extent in that direction.
  const c = Math.cos(rot), sn = Math.sin(rot);
  const ux = (c * dx - sn * dz), uz = (sn * dx + c * dz); // the row direction in the building's own axes
  const along = Math.abs(ux) * tpl.w + Math.abs(uz) * tpl.d + (tpl.cat === 'res' && tpl.h < 10 ? 0 : 4);
  const n = Math.min(40, Math.floor(len / along) + 1);
  return Array.from({ length: n }, (_, k) => {
    const px = r.x + dx * along * k, pz = r.z + dz * along * k;
    const ring = world.boxRing(px, pz, tpl.w, tpl.d, rot);
    return { x: px, z: pz, rot, ring, ok: world.canPlace(ring) };
  });
}

function selectBuilding(b) {
  state.selected = b;
  renderSelectInfo();
  needsPick = true;
}

function buildingName(spec) {
  const id = Object.keys(BUILD_TYPES).find((k) => {
    const t2 = BUILD_TYPES[k];
    return t2.w === spec.w && t2.d === spec.d && t2.h === spec.h;
  });
  return id ? t(`build.${id}`) : t('sel.building');
}

function renderSelectInfo() {
  const show = state.buildMode === 'select' || state.paste;
  $('selectOpts').hidden = !show;
  if (!show) return;
  const b = state.selected, sp = b?.spec;
  $('selectInfo').textContent = state.paste
    ? t('build.pasting', { click: t(COARSE ? 'click.touch' : 'click.mouse') })
    : sp ? t('sel.info', { name: buildingName(sp), w: Math.round(sp.w), d: Math.round(sp.d), h: Math.round(sp.h) }) : t('sel.none');
  $('dupBtn').disabled = !b;
  $('delBtn').disabled = !b;
}

function startMove() {
  const { b, offset } = state.press;
  beginEdit();
  state.rot = state.snap ? 0 : b.spec.rot ?? 0;
  state.moving = { b, spec: { ...b.spec }, offset };
  world.removeBuilding(b);
  world.flushBuildings();
  state.selected = null;
  needsPick = true;
}

// Ends a press, drag or row in Build. Returns true when it handled the pointer release.
function finishBuildDrag() {
  if (state.moving) {
    const { b, spec } = state.moving;
    const p = state.place;
    const nb = p?.ok ? world.placeBlock({ ...spec, x: p.x, z: p.z, rot: p.rot }) : null;
    if (!nb) {
      world.restoreBuilding(b);
      toast(t('build.blocked'));
    }
    world.flushBuildings();
    state.moving = null;
    state.press = null;
    selectBuilding(nb ?? b);
    afterEdit();
    return true;
  }
  if (state.row) {
    const tpl = buildTemplate();
    let n = 0;
    for (const p of state.rowList ?? []) if (p.ok && world.placeBlock({ ...tpl, x: p.x, z: p.z, rot: p.rot })) n++;
    state.row = null;
    state.rowList = null;
    if (n) afterEdit();
    else {
      edits.pending = null;
      toast(t('build.blocked'));
    }
    needsPick = true;
    return true;
  }
  state.press = null;
  return state.tool === 'build';
}

// Drops a drag without changing anything (a second finger arrived).
function cancelBuildDrag() {
  if (state.moving) {
    world.restoreBuilding(state.moving.b);
    world.flushBuildings();
    selectBuilding(state.moving.b);
  }
  state.moving = state.press = state.row = state.rowList = null;
}

function rotateBy(a) {
  if (state.tool === 'build' && state.buildMode === 'select' && state.selected && !state.moving) {
    const b = state.selected;
    beginEdit();
    world.removeBuilding(b);
    const nb = world.placeBlock({ ...b.spec, rot: (b.spec.rot ?? 0) + a });
    if (!nb) {
      world.restoreBuilding(b);
      edits.pending = null;
      toast(t('build.blocked'));
    }
    world.flushBuildings();
    if (nb) {
      selectBuilding(nb);
      afterEdit();
    }
    return;
  }
  state.rot += a;
  needsPick = true;
}

function deleteSelected() {
  const b = state.selected;
  if (!b) return;
  beginEdit();
  world.removeBuilding(b);
  world.flushBuildings();
  state.selected = null;
  renderSelectInfo();
  afterEdit();
}

function copySelected() {
  if (!state.selected) return false;
  state.clipboard = { ...state.selected.spec };
  toast(t('sel.copied'));
  return true;
}

function pasteCopies() {
  if (!state.clipboard) return;
  setMode('buildMode', 'buildMode', 'place');
  state.paste = true;
  state.selected = null;
  state.rot = state.snap ? 0 : state.clipboard.rot ?? 0;
  renderSelectInfo();
  needsPick = true;
}

function duplicateSelected() {
  if (copySelected()) pasteCopies();
}

// ----- Plan: rectangles and the hover preview -----

function boundsOf(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function rectCells(a, b) {
  const [i0, i1] = [a % G, b % G].sort((p, q) => p - q), [j0, j1] = [Math.floor(a / G), Math.floor(b / G)].sort((p, q) => p - q);
  const cells = [];
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cells.push(j * G + i);
  return cells;
}

// See-through blocks showing the bricks about to be laid.
const brickGhosts = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.38, depthWrite: false }),
  G * G,
);
brickGhosts.count = 0;
brickGhosts.renderOrder = 5;
brickGhosts.frustumCulled = false;
scene.add(brickGhosts);

function drawBrickGhosts(cells, type, floors) {
  const def = TYPOLOGIES[type];
  brickGhosts.count = def ? cells.length : 0;
  if (!def) return;
  brickGhosts.material.color.set(def.color);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
  cells.forEach((c, k) => {
    const [x, z] = planner.center(c);
    const side = planner.cell * (def.coverage ? Math.sqrt(def.coverage) : type === 'transit' ? 0.4 : 0.9);
    const h = def.coverage ? floors * 3.2 : type === 'transit' ? 6 : 1.5;
    brickGhosts.setMatrixAt(k, m.compose(ps.set(x, world.yAt(x, z), z), q, sc.set(side, h, side)));
  });
  brickGhosts.instanceMatrix.needsUpdate = true;
}

let previewKey = '', previewInputs = null;
let lastClient = { x: 0, y: 0 };

// A card by the pointer with what the bricks would change: people, jobs and each score.
function showPlanPreview(cells) {
  const card = $('planPreview');
  if (state.active && !state.rect) return hidePlanPreview(); // painting cell by cell: keep the view clear
  const type = state.planType, floors = TYPOLOGIES[type]?.floors ? state.floors[type] : 0;
  const here = cells.length === 1 ? planner.tiles.get(cells[0]) : null;
  const key = `${cells[0]}:${cells[cells.length - 1]}:${type}:${floors}:${here?.type}:${here?.floors}`;
  card.hidden = false;
  card.style.left = `${Math.min(lastClient.x + 18, innerWidth - card.offsetWidth - 8)}px`;
  card.style.top = `${Math.min(lastClient.y + 18, innerHeight - card.offsetHeight - 8)}px`;
  if (key === previewKey && previewInputs === planner.inputs) return;
  previewKey = key;
  previewInputs = planner.inputs;
  drawBrickGhosts(type === 'erase' ? [] : cells, type, floors);
  const p = planner.preview(cells, type, floors);
  const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt.format(Math.abs(Math.round(v)))}`;
  const title = [t(type === 'erase' ? 'brick.erase' : `brick.${type}`)];
  if (floors) title.push(t('pv.floors', { n: floors }));
  if (cells.length > 1) title.push(t('pv.cells', { n: cells.length }));
  const dRes = p.summary.residents - planner.summary.residents, dJobs = p.summary.jobs - planner.summary.jobs;
  const scores = INDICATORS.map(({ id }) => [id, (p.scores[id] - planner.scores[id]) * 100]).filter(([, d]) => Math.abs(d) >= 0.5);
  card.replaceChildren(
    el('b', { text: title.join(' · ') }),
    el('div', { class: 'muted', text: `${t('pv.people', { v: signed(dRes) })} · ${t('pv.jobs', { v: signed(dJobs) })}` }),
    ...(scores.length
      ? scores.map(([id, d]) => el('div', { class: d > 0 ? 'up' : 'down', text: `${t(`ind.${id}.short`)} ${signed(d)}` }))
      : [el('div', { class: 'muted', text: t('pv.same') })]),
    here ? el('div', { class: 'muted', text: t('pv.here', { name: `${t(`brick.${here.type}`)}${here.floors ? ` · ${t('pv.floors', { n: here.floors })}` : ''}` }) }) : null,
    here && TYPOLOGIES[here.type].floors ? el('div', { class: 'muted', text: t('pv.floorKeys') }) : null,
  );
}

function hidePlanPreview() {
  $('planPreview').hidden = true;
  brickGhosts.count = 0;
  previewKey = '';
}

function pickBrick(c) {
  const tile = planner.tiles.get(c);
  if (!tile) return toast(t('plan.pickNone'));
  if (TYPOLOGIES[tile.type].floors) state.floors[tile.type] = tile.floors;
  setPlanType(tile.type);
  setMode('planMode', 'planMode', 'paint');
  toast(t('plan.picked', { name: `${t(`brick.${tile.type}`)}${tile.floors ? ` · ${t('pv.floors', { n: tile.floors })}` : ''}` }));
}

// One more or one fewer floor on the brick in a cell, as its own undo step.
function changeFloors(c, d) {
  const tile = planner.tiles.get(c);
  if (!tile || !TYPOLOGIES[tile.type].floors) return;
  const f = Math.min(60, Math.max(1, tile.floors + d));
  if (f === tile.floors) return;
  beginEdit();
  planner.paint(c, tile.type, f);
  brickDirty = true;
  planDirty = true;
  if (plans.active !== null) plans.dirty = true;
  afterEdit();
  previewKey = '';
}

function applyPlanRect() {
  const { start, end } = state.rect;
  if (planner.paintMany(rectCells(start, end), state.planType, state.floors[state.planType])) {
    brickDirty = true;
    planDirty = true;
    if (plans.active !== null) plans.dirty = true;
    plans.armed = undefined;
  }
}

// ----- Plant: lines and roadsides -----

const spotMarks = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.9, 0.9, 0.5, 12).translate(0, 0.25, 0),
  new THREE.MeshBasicMaterial({ color: 0x5fd068, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }),
  400,
);
spotMarks.count = 0;
spotMarks.renderOrder = 9;
spotMarks.frustumCulled = false;
scene.add(spotMarks);

// Each spot shows the chosen plant's grown crown.
function showPlantSpots(spots) {
  spotMarks.count = spots ? Math.min(spots.length, 400) : 0;
  if (!spots) return;
  const r = (state.species === null ? 4 : SPECIES[state.species].canopy) / 0.9;
  const m = new THREE.Matrix4(), s = new THREE.Matrix4().makeScale(r, 1, r);
  spots.slice(0, 400).forEach(([x, z], k) => spotMarks.setMatrixAt(k, m.makeTranslation(x, world.yAt(x, z) + 0.1, z).multiply(s)));
  spotMarks.instanceMatrix.needsUpdate = true;
}

// Grown crowns of the trees and shrubs near the pointer, so new planting can be spaced.
const crownMarks = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(1, 1, 0.3, 18).translate(0, 0.15, 0),
  new THREE.MeshBasicMaterial({ color: 0x1f6b2e, transparent: true, opacity: 0.22, depthTest: false, depthWrite: false }),
  400,
);
crownMarks.count = 0;
crownMarks.renderOrder = 8;
crownMarks.frustumCulled = false;
scene.add(crownMarks);

function showCrowns(at) {
  crownMarks.count = 0;
  if (!at || !world) return;
  const m = new THREE.Matrix4(), s = new THREE.Matrix4();
  let n = 0;
  for (let i = 0; i < world.treeCount && n < 400; i++) {
    if (!world.treeAlive[i]) continue;
    const x = world.treeX[i], z = world.treeZ[i];
    if (Math.abs(x - at.x) > 45 || Math.abs(z - at.z) > 45) continue;
    const sp = SPECIES[world.treeSpecies[i]];
    const r = sp.canopy * world.treeS[i] / (sp.scale ?? 1);
    crownMarks.setMatrixAt(n++, m.makeTranslation(x, world.yAt(x, z) + 0.05, z).multiply(s.makeScale(r, 1, r)));
  }
  crownMarks.count = n;
  crownMarks.instanceMatrix.needsUpdate = true;
}

// Tree spots every `spacing` metres: along the dragged line, or down both sides of the road
// nearest the pointer, on its verge beyond any pavement. Spots on roads, buildings or water, or
// too close to a tree already there, are left out.
function plantSpots() {
  const sp = state.spacing, { x, z } = hit.point;
  const raw = [];
  const along = (pts, offset, side) => {
    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-3) continue;
      const dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
      for (let u = carry; u <= len; u += sp) raw.push([a[0] + dx * u - dz * offset * side, a[1] + dz * u + dx * offset * side]);
      carry = (carry - len) % sp;
      if (carry < 0) carry += sp;
    }
  };
  if (state.plantMode === 'line') {
    if (!state.lineStart) raw.push([x, z]);
    else along([state.lineStart, [x, z]], 0, 1);
  } else {
    const road = world.nearestRoad(x, z, 30);
    if (!road) return [];
    const L = road[5], verge = L.width / 2 + (SIDEWALK[L.cls] ?? 0) + 1.3;
    along(L.pts, verge, 1);
    along(L.pts, verge, -1);
  }
  // Trees already standing, bucketed in 10 m cells.
  const near = new Map();
  for (let i = 0; i < world.treeCount; i++) {
    if (!world.treeAlive[i]) continue;
    const k = `${Math.floor(world.treeX[i] / 10)},${Math.floor(world.treeZ[i] / 10)}`;
    if (!near.has(k)) near.set(k, []);
    near.get(k).push(i);
  }
  const gap = sp * 0.45;
  const crowded = (px, pz) => {
    for (let a = Math.floor(px / 10) - 1; a <= Math.floor(px / 10) + 1; a++) {
      for (let b = Math.floor(pz / 10) - 1; b <= Math.floor(pz / 10) + 1; b++) {
        for (const i of near.get(`${a},${b}`) ?? []) if (Math.hypot(world.treeX[i] - px, world.treeZ[i] - pz) < gap) return true;
      }
    }
    return false;
  };
  return raw.filter(([px, pz]) => world.isOpen(px, pz) && !crowded(px, pz)).slice(0, 400);
}

function plantAtSpots(spots) {
  if (!spots.length) {
    toast(t('plant.none'));
    return false;
  }
  for (const [x, z] of spots) {
    if (world.addTree(x, z, 'street', null, state.species) < 0) {
      toast(t('plant.limit'));
      break;
    }
  }
  world.flushTrees();
  return true;
}

// ----- Yard: rectangles and fill -----

function clampToYard([ix, iz]) {
  const y = state.yard;
  return [Math.min(y.ix + y.nx - 1, Math.max(y.ix, ix)), Math.min(y.iz + y.nz - 1, Math.max(y.iz, iz))];
}

// Sets one cover cell to the current pick (a ground cover, or clearing for Remove).
function applyYardCell(ix, iz) {
  if (state.yardPick.kind === 'remove') {
    const [x0, z0] = world.coverRect(ix, iz);
    const gone = world.clearTrees(x0 + YARD_CELL / 2, z0 + YARD_CELL / 2, YARD_CELL * 0.75);
    return world.setCover(ix, iz, null, false) || gone > 0;
  }
  return world.setCover(ix, iz, state.yardPick.cover, false);
}

function applyYardRect() {
  const [a0, b0] = clampToYard(state.rect.start), [a1, b1] = clampToYard(state.rect.end);
  let changed = false;
  for (let iz = Math.min(b0, b1); iz <= Math.max(b0, b1); iz++) {
    for (let ix = Math.min(a0, a1); ix <= Math.max(a0, a1); ix++) changed = applyYardCell(ix, iz) || changed;
  }
  world.refreshGround();
  return changed;
}

// Flood fill from a cell across neighbours with the same ground, inside the yard, stopping at
// buildings, roads and water.
function yardFill(x, z) {
  const [sx, sz] = world.coverCellAt(x, z);
  const same = world.covers.get(`${sx},${sz}`) ?? null;
  const mask = world.currentMask();
  const blocked = (ix, iz) => {
    const [x0, z0] = world.coverRect(ix, iz);
    return mask.at(x0 + YARD_CELL / 2, z0 + YARD_CELL / 2) > 128;
  };
  // Fill keeps to the kind of ground it starts on: open ground stops at buildings and roads.
  const startBlocked = blocked(sx, sz);
  const seen = new Set([`${sx},${sz}`]), queue = [[sx, sz]];
  let changed = false;
  while (queue.length) {
    const [ix, iz] = queue.shift();
    changed = applyYardCell(ix, iz) || changed;
    for (const [nx, nz] of [[ix + 1, iz], [ix - 1, iz], [ix, iz + 1], [ix, iz - 1]]) {
      const key = `${nx},${nz}`;
      if (seen.has(key) || !inYardCell(nx, nz) || (world.covers.get(key) ?? null) !== same) continue;
      if (blocked(nx, nz) !== startBlocked) continue;
      seen.add(key);
      queue.push([nx, nz]);
    }
  }
  world.refreshGround();
  return changed;
}

function inYardCell(ix, iz) {
  const y = state.yard;
  return ix >= y.ix && iz >= y.iz && ix < y.ix + y.nx && iz < y.iz + y.nz;
}

// A house's own frame: centre, u along its longest wall, v towards the nearest road (its front),
// and its half size along each.
function houseFrame(b) {
  let best = 0, ux = 1, uz = 0;
  b.ring.forEach((a, i) => {
    const c = b.ring[(i + 1) % b.ring.length], len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (len > best) { best = len; ux = (c[0] - a[0]) / len; uz = (c[1] - a[1]) / len; }
  });
  let vx = -uz, vz = ux;
  const road = world.nearestRoad(b.cx, b.cz, 60);
  if (road && (road[0] - b.cx) * vx + (road[1] - b.cz) * vz < 0) { vx = -vx; vz = -vz; ux = -ux; uz = -uz; }
  let hu = 0, hv = 0;
  for (const [x, z] of b.ring) {
    hu = Math.max(hu, Math.abs((x - b.cx) * ux + (z - b.cz) * uz));
    hv = Math.max(hv, Math.abs((x - b.cx) * vx + (z - b.cz) * vz));
  }
  return {
    cx: b.cx, cz: b.cz, ux, uz, vx, vz, hu, hv,
    local: (x, z) => [(x - b.cx) * ux + (z - b.cz) * uz, (x - b.cx) * vx + (z - b.cz) * vz],
    world: (u, v) => [b.cx + ux * u + vx * v, b.cz + uz * u + vz * v],
  };
}

// The building clicked on (or the house nearest the click), for fitting a yard to it.
function houseAt(x, z) {
  let best = null, bd = 15;
  for (const b of world.buildings) {
    if (!b.alive) continue;
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInRing([x, z], b.ring)) return b;
    if (b.cat !== 'res') continue;
    const d = Math.hypot(b.cx - x, b.cz - z) - (b.rad ?? 0);
    if (d < bd) { bd = d; best = b; }
  }
  return best;
}

// Garden margins round a house: each side grows in 2 m steps (to 14 m) until it meets a road,
// another building or water.
function plotAround(b) {
  const mask = world.currentMask();
  const blocked = (x, z) => mask.at(x, z) > 128;
  const m = { w: 2, e: 2, n: 2, s: 2 };
  for (const side of ['w', 'e', 'n', 's']) {
    for (let k = 4; k <= 14; k += 2) {
      let hitAny = false;
      for (let t2 = -k; t2 <= (side === 'w' || side === 'e' ? b.maxZ - b.minZ : b.maxX - b.minX) + k && !hitAny; t2 += 2) {
        const x = side === 'w' ? b.minX - k + 1 : side === 'e' ? b.maxX + k - 1 : b.minX + t2;
        const z = side === 'n' ? b.minZ - k + 1 : side === 's' ? b.maxZ + k - 1 : b.minZ + t2;
        hitAny = blocked(x, z);
      }
      if (hitAny) break;
      m[side] = k;
    }
  }
  return [b.minX - m.w, b.minZ - m.n, b.maxX + m.e, b.maxZ + m.s];
}

const LAYOUTS = ['front', 'rain', 'edible'];
const coverId = (id) => COVERS.findIndex((c) => c.id === id);

// Ready-made yards laid out from the house's frame: the front faces the road.
function applyLayout(id) {
  const y = state.yard, b = y?.house;
  if (!b?.alive) return toast(t('yard.noHouse'));
  const f = houseFrame(b), mask = world.currentMask();
  const tropical = Math.abs(world.frame.lat) < 23.5;
  const sp = (trop, temp) => speciesIndex(tropical ? trop : temp);
  const cells = [];
  for (let iz = y.iz; iz < y.iz + y.nz; iz++) {
    for (let ix = y.ix; ix < y.ix + y.nx; ix++) {
      const [x0, z0] = world.coverRect(ix, iz), x = x0 + YARD_CELL / 2, z = z0 + YARD_CELL / 2;
      if (mask.at(x, z) > 128) continue;
      const [u, v] = f.local(x, z);
      cells.push({ ix, iz, x, z, u, v, dist: Math.max(Math.abs(u) - f.hu, Math.abs(v) - f.hv), e: world.heightAt(x, z) });
    }
  }
  if (!cells.length) return;
  const plants = [];
  const lowCut = [...cells].sort((a, c) => a.e - c.e)[Math.floor(cells.length * 0.2)]?.e ?? -Infinity;
  for (const c of cells) {
    let cover = 'lawn';
    if (id === 'front') {
      if (c.v > f.hv && Math.abs(c.u) <= 1.6) cover = 'paving'; // driveway
      else if (c.dist <= 2) cover = 'flowers';
    } else if (id === 'rain') {
      if (c.dist <= 2) cover = 'mulch';
      else if (c.e <= lowCut) cover = 'raingarden';
    } else if (id === 'edible') {
      if (c.v < -f.hv - 1) cover = Math.floor((-c.v - f.hv) / YARD_CELL) % 2 ? 'mulch' : 'veg';
      else if (c.dist <= 2) cover = 'mulch';
    }
    world.setCover(c.ix, c.iz, coverId(cover), false);
  }
  if (id === 'front') {
    plants.push([f.world(f.hu + 1.5, f.hv + 1.5), sp('hibiscus', 'lavender')], [f.world(-f.hu - 1.5, f.hv + 1.5), sp('hibiscus', 'lavender')]);
    plants.push([f.world(0, -f.hv - 5), sp('mango', 'apple')]);
  } else if (id === 'rain') {
    const low = cells.filter((c) => c.e <= lowCut && c.dist > 2).slice(0, 3);
    for (const c of low) plants.push([[c.x + 1.5, c.z], sp('pandan', 'currant')]);
    const far = cells.reduce((a, c) => (c.dist > a.dist ? c : a), cells[0]);
    plants.push([[far.x, far.z], sp('tembusu', 'maple')]);
  } else if (id === 'edible') {
    plants.push([f.world(f.hu, -f.hv - 6), sp('rambutan', 'apple')], [f.world(-f.hu, -f.hv - 6), sp('durian', 'cherry')]);
    for (const u of [-f.hu, 0, f.hu]) plants.push([f.world(u, f.hv + 1.2), sp('pandan', 'currant')]);
  }
  for (const [[x, z], s2] of plants) {
    if (s2 < 0 || !world.isOpen(x, z)) continue;
    let near = false;
    for (let i = 0; i < world.treeCount && !near; i++) near = world.treeAlive[i] === 1 && Math.hypot(world.treeX[i] - x, world.treeZ[i] - z) < 1.5;
    if (!near) world.addTree(x, z, 'park', null, s2);
  }
  world.flushTrees();
  world.refreshGround();
}

// Houses like the yard's own (homes of about the same size) within 90 m, nearest first.
function copyTargets() {
  const src = state.yard?.house;
  if (!src?.alive) return [];
  return world.buildings
    .filter((b) => b !== src && b.alive && b.cat === 'res' && b.area > src.area * 0.65 && b.area < src.area * 1.5
      && Math.hypot(b.cx - src.cx, b.cz - src.cz) < 90)
    .sort((a, b) => Math.hypot(a.cx - src.cx, a.cz - src.cz) - Math.hypot(b.cx - src.cx, b.cz - src.cz))
    .slice(0, 16);
}

// Repeats this yard's ground covers and the plants added in it round each similar house, turned
// to face that house's own road.
function copyYard() {
  const y = state.yard, src = y?.house;
  const targets = copyTargets();
  if (!targets.length) return toast(t(src ? 'yard.copyNone' : 'yard.noHouse'));
  const f = houseFrame(src);
  const covers = [], plants = [];
  for (let iz = y.iz; iz < y.iz + y.nz; iz++) {
    for (let ix = y.ix; ix < y.ix + y.nx; ix++) {
      const c = world.covers.get(`${ix},${iz}`);
      if (c === undefined) continue;
      const [x0, z0] = world.coverRect(ix, iz);
      covers.push([...f.local(x0 + YARD_CELL / 2, z0 + YARD_CELL / 2), c]);
    }
  }
  const [x0, z0] = world.coverRect(y.ix, y.iz), [x1, z1] = world.coverRect(y.ix + y.nx - 1, y.iz + y.nz - 1);
  for (let i = world.treeCount0; i < world.treeCount; i++) {
    if (!world.treeAlive[i]) continue;
    const x = world.treeX[i], z = world.treeZ[i];
    if (x >= x0 && x <= x1 + YARD_CELL && z >= z0 && z <= z1 + YARD_CELL) plants.push([...f.local(x, z), world.treeKind[i], world.treeSpecies[i]]);
  }
  if (!covers.length && !plants.length) return toast(t('yard.copyNone'));
  beginEdit();
  const mask = world.currentMask();
  for (const b of targets) {
    const g = houseFrame(b);
    for (const [u, v, c] of covers) {
      const [x, z] = g.world(u, v);
      if (Math.abs(x) >= world.h || Math.abs(z) >= world.h) continue;
      // The cell the point falls in is checked, not the point: turned patterns land off-grid.
      const [ix, iz] = world.coverCellAt(x, z), [cx0, cz0] = world.coverRect(ix, iz);
      if (mask.at(cx0 + YARD_CELL / 2, cz0 + YARD_CELL / 2) > 128) continue;
      world.setCover(ix, iz, c, false);
    }
    for (const [u, v, kind, s2] of plants) {
      const [x, z] = g.world(u, v);
      if (world.isOpen(x, z)) world.addTree(x, z, 'park', kind, s2);
    }
  }
  world.flushTrees();
  world.refreshGround();
  afterEdit();
  toast(t('yard.copied', { n: targets.length }));
}

function renderYardTools() {
  const house = state.yard?.house?.alive;
  $('yardLayouts').replaceChildren(...LAYOUTS.map((id) => el('button', {
    type: 'button',
    disabled: !house,
    title: house ? '' : t('yard.noHouse'),
    text: t(`layout.${id}`),
    onclick: () => {
      beginEdit();
      applyLayout(id);
      afterEdit();
    },
  })));
  const n = house ? copyTargets().length : 0;
  $('copyYardBtn').textContent = house ? (n ? t('yard.copy', { n }) : t('yard.copyNone')) : t('yard.noHouse');
  $('copyYardBtn').disabled = !n;
}

function applyTool(dt) {
  const { x, z } = hit.point;
  const r = state.radius[state.tool];
  if (toolById[state.tool].sculpt) {
    world.sculpt(state.tool, x, z, r, state.strength, dt, state.target);
  } else if (state.tool === 'plant' && (state.plantMode === 'erase' || (state.plantMode === 'brush' && state.alt))) {
    world.clearTrees(x, z, r);
  } else if (state.tool === 'plant' && state.plantMode === 'brush') {
    state.plantAcc += state.strength * dt * 6;
    const n = Math.floor(state.plantAcc);
    state.plantAcc -= n;
    if (n && !world.plant(x, z, r, n, state.species)) toast(t('plant.limit'));
  } else if (state.tool === 'bulldoze') {
    world.bulldoze(x, z, r, hit.building);
  }
}

// Bricks are placed from pointer events, one per newly entered cell, not per frame.
function paintBrick() {
  hit = pick();
  if (!hit) return;
  const c = planner.cellAt(hit.point.x, hit.point.z);
  if (c < 0 || c === state.lastCell) return;
  state.lastCell = c;
  const changed = state.planType === 'erase'
    ? planner.erase(c)
    : planner.paint(c, state.planType, state.floors[state.planType]);
  if (changed) {
    brickDirty = true; // the model is rerun at most every BRICK_MS while painting
    planDirty = true;
    if (plans.active !== null) plans.dirty = true;
    plans.armed = undefined;
  }
}

// ----- yard: one house lot on a 2 m grid -----

function inYard(x, z) {
  if (!state.yard) return false;
  return inYardCell(...world.coverCellAt(x, z));
}

// Centres a yard on a point (kept inside the area) and flies the camera down to it.
// Opens a yard: fitted round the house clicked (out to its road and neighbours), or a 40 m square
// on open ground. Cells stay on the area's north-up 2 m grid.
function placeYard(x, z) {
  const cellsAcross = Math.floor(world.S / YARD_CELL);
  const house = houseAt(x, z);
  if (house) {
    const [a0, b0, a1, b1] = plotAround(house);
    const [ix0, iz0] = world.coverCellAt(a0, b0), [ix1, iz1] = world.coverCellAt(a1, b1);
    const ix = Math.max(0, ix0), iz = Math.max(0, iz0);
    state.yard = { ix, iz, nx: Math.min(36, Math.min(cellsAcross - 1, ix1) - ix + 1), nz: Math.min(36, Math.min(cellsAcross - 1, iz1) - iz + 1), house };
  } else {
    const max = cellsAcross - YARD_CELLS;
    const [cx, cz] = world.coverCellAt(x, z);
    state.yard = {
      ix: Math.min(max, Math.max(0, cx - YARD_CELLS / 2)),
      iz: Math.min(max, Math.max(0, cz - YARD_CELLS / 2)),
      nx: YARD_CELLS, nz: YARD_CELLS, house: null,
    };
  }
  world.showYard(state.yard);
  renderYardTools();
  const [x0, z0] = world.coverRect(state.yard.ix, state.yard.iz);
  const span = Math.max(state.yard.nx, state.yard.nz) * YARD_CELL / 40;
  const tx = x0 + (state.yard.nx * YARD_CELL) / 2, tz = z0 + (state.yard.nz * YARD_CELL) / 2, ty = world.yAt(tx, tz);
  flyTo(new THREE.Vector3(tx, ty, tz), new THREE.Vector3(tx + 22 * span, ty + 48 * span, tz + 38 * span));
  renderToolHint();
  log('yard', { x: Math.round(tx), z: Math.round(tz) });
}

// One action per newly entered 2 m cell (covers, remove) or per tap (plants).
function yardAction(first) {
  hit = pick();
  if (!hit || !inYard(hit.point.x, hit.point.z)) return false;
  const { x, z } = hit.point;
  const [ix, iz] = world.coverCellAt(x, z);
  const key = `${ix},${iz}`;
  const pickKind = state.yardPick.kind;
  if (pickKind === 'plant') {
    if (!first) return false;
    if (!world.isOpen(x, z)) return false;
    const sp = state.species;
    // Plants keep a little space from each other so a tap does not stack them.
    const gap = sp === null ? 2 : Math.max(0.6, SPECIES[sp].canopy * (isShrub(SPECIES[sp]) ? 0.8 : 0.4));
    for (let i = 0; i < world.treeCount; i++) {
      if (world.treeAlive[i] && Math.hypot(world.treeX[i] - x, world.treeZ[i] - z) < gap) return false;
    }
    if (world.addTree(x, z, 'park', null, sp) < 0) {
      toast(t('plant.limit'));
      return false;
    }
    world.flushTrees();
    return true;
  }
  if (key === state.lastCover) return false;
  state.lastCover = key;
  if (pickKind === 'remove') {
    const [x0, z0] = world.coverRect(ix, iz);
    const gone = world.clearTrees(x0 + YARD_CELL / 2, z0 + YARD_CELL / 2, YARD_CELL * 0.75);
    return world.setCover(ix, iz, null) || gone > 0;
  }
  return world.setCover(ix, iz, state.yardPick.cover);
}

$('leaveYard').onclick = () => {
  state.yard = null;
  world?.showYard(null);
  setTool('orbit');
};

// ----- camera flights -----

let flight = null;
function flyTo(target, position, ms = 900) {
  flight = {
    t0: performance.now(), ms,
    fromT: controls.target.clone(), fromP: camera.position.clone(), toT: target, toP: position,
  };
}

function stepFlight(now) {
  if (!flight) return;
  const k = Math.min(1, (now - flight.t0) / flight.ms);
  const e = k * k * (3 - 2 * k);
  controls.target.lerpVectors(flight.fromT, flight.toT, e);
  camera.position.lerpVectors(flight.fromP, flight.toP, e);
  needsPick = true;
  if (k >= 1) flight = null;
}

// The edit itself shows at once; indicators, dashboard and commuters follow after that frame.
function afterEdit() {
  world.finishEdit();
  commitEdit();
  refreshPending = true;
  shadowDirty = farDirty = true;
  needsPick = true; // the cursor shows the new state (a just-placed building blocks its spot)
  if (state.tool === 'yard' && state.yard) renderYardTools();
}

function refreshAll() {
  updateStats();
  planner.compute();
  updateGreening();
  refreshDashboard();
  refreshOverlay();
  if ($('agentsToggle').checked) agents.setTrips(planner.trips);
}

// ---------- undo / redo ----------

// One entry per stroke (or click, for Build): world state and grid bricks before and after.
const edits = { undo: [], redo: [], pending: null };
const HISTORY_MAX = 30;
const EDIT_NAME = {
  raise: 'raise', lower: 'lower', smooth: 'smooth', flatten: 'flatten',
  build: 'build', plant: 'plant', bulldoze: 'bulldoze', plan: 'plan', yard: 'yard',
};

function beginEdit() {
  edits.pending = {
    tool: state.tool,
    before: world.capture(!!toolById[state.tool].sculpt),
    tilesBefore: new Map(planner.tiles),
  };
}

function commitEdit() {
  const p = edits.pending;
  edits.pending = null;
  if (!p) return;
  const after = world.capture(!!p.before.elev);
  const tilesAfter = new Map(planner.tiles);
  if (!editChanged(p.before, after, p.tilesBefore, tilesAfter)) return;
  if (p.before.elev) plans.terrainDirty = true;
  else plans.dirty = true; // bricks, builds, planting and bulldozing all belong to the plan now
  edits.undo.push({ ...p, after, tilesAfter });
  if (edits.undo.length > HISTORY_MAX) edits.undo.shift();
  edits.redo = [];
  updateHistoryButtons();
  log('edit', {
    tool: p.tool,
    bricks: planner.tiles.size,
    trees: world.treesAlive,
    covers: after.covers.size,
  });
}

function editChanged(a, b, ta, tb) {
  if (a.elev) return a.elev.some((v, i) => v !== b.elev[i]);
  if (a.lines !== b.lines || a.alive.length !== b.alive.length || a.trees.length !== b.trees.length) return true;
  if (a.covers.size !== b.covers.size || [...a.covers].some(([k, v]) => b.covers.get(k) !== v)) return true;
  if (a.alive.some((v, i) => v !== b.alive[i]) || a.trees.some((v, i) => v !== b.trees[i])) return true;
  if (ta.size !== tb.size) return true;
  for (const [c, t] of ta) if (tb.get(c) !== t) return true;
  return false;
}

function clearHistory() {
  Object.assign(edits, { undo: [], redo: [], pending: null });
  updateHistoryButtons();
}

function stepHistory(dir) {
  if (!world || state.active) return;
  const [from, to] = dir === 'undo' ? [edits.undo, edits.redo] : [edits.redo, edits.undo];
  const e = from.pop();
  if (!e) return toast(t(dir === 'undo' ? 'undo.none' : 'redo.none'));
  world.restore(dir === 'undo' ? e.before : e.after);
  planner.tiles = new Map(dir === 'undo' ? e.tilesBefore : e.tilesAfter);
  to.push(e);
  if (plans.active !== null) plans.dirty = true;
  if (e.before.elev) plans.terrainDirty = true;
  refreshPending = true;
  updateHistoryButtons();
  log(dir, { tool: e.tool });
  toast(t(dir === 'undo' ? 'undo.did' : 'redo.did', { what: t(`edit.${EDIT_NAME[e.tool]}`) }));
}

function updateHistoryButtons() {
  $('undoBtn').disabled = !edits.undo.length;
  $('redoBtn').disabled = !edits.redo.length;
}

$('undoBtn').onclick = () => stepHistory('undo');
$('redoBtn').onclick = () => stepHistory('redo');

const canvas = renderer.domElement;
function setPointer(e) {
  state.shift = e.shiftKey;
  state.alt = e.altKey;
  lastClient = { x: e.clientX, y: e.clientY };
  const r = canvas.getBoundingClientRect();
  pointerIn = r.width > 0 && r.height > 0;
  if (pointerIn) pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  needsPick = true;
}
// Touch: one finger uses the tool, two fingers orbit and pinch-zoom (OrbitControls). A one-finger
// stroke waits briefly (or until the finger moves) so a second finger can turn it into a gesture
// without editing anything.
const TOUCH_HOLD_MS = 140, TOUCH_SLOP_PX = 10;
const touches = new Set();
let pendingTouch = null;

function cancelPendingTouch() {
  if (pendingTouch) clearTimeout(pendingTouch.timer);
  pendingTouch = null;
}

function firePendingTouch() {
  const p = pendingTouch;
  cancelPendingTouch();
  if (p) startStroke(p.event);
}

canvas.addEventListener('pointermove', (e) => {
  setPointer(e);
  if (pendingTouch && e.pointerId === pendingTouch.event.pointerId
    && Math.hypot(e.clientX - pendingTouch.event.clientX, e.clientY - pendingTouch.event.clientY) > TOUCH_SLOP_PX) {
    firePendingTouch();
  }
  if (state.press && !state.moving && Math.hypot(e.clientX - state.press.x, e.clientY - state.press.y) > 6) startMove();
  if (state.active && state.tool === 'plan' && !state.rect) paintBrick();
  if (state.active && state.tool === 'yard' && !state.rect) yardAction(false);
});
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'touch') return; // lifting a finger is handled by pointerup
  pointerIn = false;
  needsPick = true;
});
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') {
    startStroke(e);
    return;
  }
  touches.add(e.pointerId);
  if (touches.size === 1) {
    if (!world || state.tool === 'orbit') return;
    setPointer(e);
    pendingTouch = { event: e, timer: setTimeout(firePendingTouch, TOUCH_HOLD_MS) };
    return;
  }
  // A second finger: this is a view gesture. Drop the waiting stroke, or close one already started.
  cancelPendingTouch();
  if (state.active) {
    state.active = false;
    state.rect = null;
    state.lineStart = null;
    cancelBuildDrag();
    afterEdit();
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (e.pointerType !== 'touch') return;
  // A quick tap never moved or waited long enough: run it now (Build places, Plan paints a cell).
  if (pendingTouch && pendingTouch.event.pointerId === e.pointerId) firePendingTouch();
  touches.delete(e.pointerId);
});
canvas.addEventListener('pointercancel', (e) => {
  touches.delete(e.pointerId);
  cancelPendingTouch();
});

function startStroke(e) {
  if (!world || e.button !== 0 || state.tool === 'orbit') return;
  setPointer(e);
  hit = pick();
  if (!hit) return;
  if (state.tool === 'yard' && !inYard(hit.point.x, hit.point.z)) {
    placeYard(hit.point.x, hit.point.z);
    return;
  }
  if (state.tool === 'plan' && (state.planMode === 'pick' || e.altKey)) {
    const c = planner.cellAt(hit.point.x, hit.point.z);
    if (c >= 0) pickBrick(c);
    return;
  }
  if (state.tool === 'build' && state.buildMode === 'select' && !state.paste) {
    const b = hit.building;
    if (!own(b)) {
      if (b) toast(t('sel.notOwn'));
      selectBuilding(null);
      return;
    }
    selectBuilding(b);
    state.press = { b, x: e.clientX, y: e.clientY, offset: [b.cx - hit.point.x, b.cz - hit.point.z] };
    state.active = true;
    return;
  }
  beginEdit();
  if (state.tool === 'build') {
    const p = buildPlacement(hit.point.x, hit.point.z);
    if (state.buildMode === 'row' && !state.paste) {
      state.row = { x: p.x, z: p.z, rot: p.rot, dir: p.dir };
      state.active = true;
      needsPick = true;
      return;
    }
    if (p.ok && world.placeBlock({ ...buildTemplate(), x: p.x, z: p.z, rot: p.rot })) afterEdit();
    else {
      edits.pending = null;
      toast(t(p.outside ? 'build.outside' : 'build.blocked'));
    }
    return;
  }
  if (state.tool === 'yard') {
    const ground = state.yardPick.kind !== 'plant';
    if (ground && state.yardMode === 'fill') {
      if (yardFill(hit.point.x, hit.point.z)) afterEdit();
      else edits.pending = null;
      return;
    }
    state.active = true;
    state.lastCover = '';
    if (ground && state.yardMode === 'rect') {
      const c = clampToYard(world.coverCellAt(hit.point.x, hit.point.z));
      state.rect = { yard: true, start: c, end: c };
      needsPick = true;
      return;
    }
    yardAction(true);
    return;
  }
  if (state.tool === 'plant' && state.plantMode === 'road') {
    if (plantAtSpots(plantSpots())) afterEdit();
    else edits.pending = null;
    needsPick = true;
    return;
  }
  if (state.tool === 'plant' && state.plantMode === 'line') {
    state.lineStart = [hit.point.x, hit.point.z];
    state.active = true;
    needsPick = true;
    return;
  }
  state.active = true;
  state.target = world.heightAt(hit.point.x, hit.point.z);
  state.plantAcc = 1;
  state.lastCell = -1;
  if (state.tool === 'plan') {
    const c = planner.cellAt(hit.point.x, hit.point.z);
    if ((state.planMode === 'rect' || e.shiftKey) && c >= 0) {
      state.rect = { plan: true, start: c, end: c };
      needsPick = true;
    } else paintBrick();
  }
}
window.addEventListener('pointerup', () => {
  if (!state.active) return;
  state.active = false;
  if (state.tool === 'build' && finishBuildDrag()) return;
  if (state.rect?.plan) applyPlanRect();
  else if (state.rect?.yard) applyYardRect();
  else if (state.tool === 'plant' && state.lineStart) plantAtSpots(state.plantSpots);
  state.rect = null;
  state.lineStart = null;
  needsPick = true;
  afterEdit();
});
// Shift places buildings freely and drags rectangles of bricks; Alt erases plants and picks up
// bricks. The cursor follows at once.
for (const type of ['keydown', 'keyup']) {
  window.addEventListener(type, (e) => {
    const key = e.key === 'Shift' ? 'shift' : e.key === 'Alt' ? 'alt' : null;
    if (!key || state[key] === (type === 'keydown')) return;
    state[key] = type === 'keydown';
    needsPick = true;
  });
}
// Alt + wheel turns the building being placed (or the selection) and changes a brick's floors,
// instead of zooming.
canvas.addEventListener('wheel', (e) => {
  if (!world || !e.altKey) return;
  const dir = e.deltaY < 0 ? 1 : -1;
  if (state.tool === 'build') rotateBy(dir * ROT_STEP);
  else if (state.tool === 'plan' && state.hoverCell >= 0) changeFloors(state.hoverCell, dir);
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, { capture: true, passive: false });
controls.addEventListener('change', () => { needsPick = true; });

window.addEventListener('keydown', (e) => {
  if (!world || $('hud').hidden || e.target.closest?.('input, textarea, select') || !$('modal').hidden || !$('tutorial').hidden) return;
  if (e.ctrlKey || e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) stepHistory('undo');
    else if (k === 'y' || (k === 'z' && e.shiftKey)) stepHistory('redo');
    else if (k === 'c' && state.tool === 'build' && state.selected) copySelected();
    else if (k === 'v' && state.tool === 'build' && state.clipboard) pasteCopies();
    else if (k === 'd' && state.tool === 'build' && state.selected) duplicateSelected();
    else return;
    e.preventDefault();
    return;
  }
  const tl = TOOLS.find((x) => x.key === e.key);
  if (tl) setTool(tl.id);
  else if (e.key === '[' && toolById[state.tool].brush) setRadius(state.radius[state.tool] * 0.8);
  else if (e.key === ']' && toolById[state.tool].brush) setRadius(state.radius[state.tool] * 1.25);
  else if (e.key === 'r' || e.key === 'R') rotateBy(e.shiftKey ? -ROT_STEP : ROT_STEP);
  else if ((e.key === 'Delete' || e.key === 'Backspace') && state.tool === 'build' && state.selected) deleteSelected();
  else if ((e.key === '+' || e.key === '=') && state.tool === 'plan' && state.hoverCell >= 0) changeFloors(state.hoverCell, 1);
  else if ((e.key === '-' || e.key === '_') && state.tool === 'plan' && state.hoverCell >= 0) changeFloors(state.hoverCell, -1);
  else if (e.key === 'Escape' && state.tool === 'build' && (state.paste || state.selected || state.row)) {
    state.paste = false;
    state.selected = null;
    state.row = null;
    renderSelectInfo();
    needsPick = true;
  } else if (e.key === 'Escape') setTool('orbit');
});

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, Math.min(9000, 2500 + msg.length * 40));
}

// ---------- quality and frame rate ----------

// Each level trades looks for speed. Auto drops a level after two slow seconds and climbs back
// after eight fast ones; a level that drops again soon after climbing is not retried for a minute.
const QUALITY = {
  high: { label: 'High', ao: true, aoScale: 1, bloom: true, shadow: 4096, ratio: 2, grass: 1, mirror: true, clouds: true },
  medium: { label: 'Medium', ao: true, aoScale: 0.5, bloom: true, shadow: 2048, ratio: 1.5, grass: 0.5, mirror: false, clouds: true },
  low: { label: 'Low', ao: false, aoScale: 0.5, bloom: false, shadow: 1024, ratio: 1, grass: 0, mirror: false, clouds: false },
};
const LEVELS = ['high', 'medium', 'low'];
const SLOW_FPS = 28, FAST_FPS = 55;
// Within a level, Auto first trims the drawing resolution in small steps (down to 70%) to hold a
// smooth frame rate, and only changes level when that isn't enough.
const TRIM_FPS = 42, MIN_SCALE = 0.7;
const quality = { mode: 'auto', level: null, scale: 1 };
const fps = { frames: 0, since: 0, value: 0, slow: 0, fast: 0, cooldownUntil: 0, noUpUntil: 0, lastUpAt: -Infinity };
let nightGlow = false; // set by the time of day; bloom only runs at night

function applyLevel(level) {
  if (quality.level === level) return;
  quality.level = level;
  const q = QUALITY[level];
  aoScale = q.aoScale;
  if (grass) grass.density = q.grass;
  setScale(1);
  if (sun.shadow.mapSize.x !== q.shadow) {
    sun.shadow.mapSize.set(q.shadow, q.shadow);
    sun.shadow.map?.dispose(); // recreated at the new size on the next frame
    sun.shadow.map = null;
    shadowDirty = farDirty = true;
  }
  $('ao').disabled = !q.ao;
  $('ao').parentElement.title = q.ao ? '' : t('q.aoOff', { level: t(`q.${level}`) });
  updateFpsBadge();
}

function setScale(scale) {
  quality.scale = scale;
  const ratio = Math.min(window.devicePixelRatio, QUALITY[quality.level].ratio) * scale;
  renderer.setPixelRatio(ratio);
  composer.setPixelRatio(ratio);
  resize();
}

function setQualityMode(mode) {
  quality.mode = mode;
  try { localStorage.setItem('realterra.quality', mode); } catch { /* per-session only */ }
  for (const b of $('qualitySeg').children) b.classList.toggle('on', b.dataset.quality === mode);
  Object.assign(fps, { slow: 0, fast: 0, noUpUntil: 0, cooldownUntil: performance.now() + 2000 });
  applyLevel(mode === 'auto' ? quality.level ?? 'high' : mode);
  if (mode !== 'auto' && quality.scale !== 1) setScale(1);
  updateFpsBadge();
}

function updateFpsBadge() {
  const v = Math.round(fps.value);
  const level = quality.level ? `${t(`q.${quality.level}`)}${quality.scale < 1 ? ` ${Math.round(quality.scale * 100)}%` : ''}` : '';
  $('fps').textContent = `${v || '–'} fps · ${quality.mode === 'auto' ? `${t('q.auto')} (${level})` : level}`;
  $('fps').dataset.speed = !v ? '' : v < 25 ? 'slow' : v < 45 ? 'ok' : 'fast';
}

function measureFrame(now, frameMs) {
  // A long gap means the tab was hidden or the page stalled for a reason other than drawing.
  if (frameMs > 250 || !fps.since) {
    fps.frames = 0;
    fps.since = now;
    return;
  }
  fps.frames++;
  const span = now - fps.since;
  if (span < 1000) return;
  fps.value = (fps.frames * 1000) / span;
  fps.frames = 0;
  fps.since = now;
  if (quality.mode === 'auto' && now > fps.cooldownUntil) autoStep(now);
  updateFpsBadge();
}

function autoStep(now) {
  const i = LEVELS.indexOf(quality.level);
  if (fps.value < TRIM_FPS && quality.scale > MIN_SCALE) {
    fps.slow = fps.fast = 0;
    setScale(Math.max(MIN_SCALE, +(quality.scale - 0.1).toFixed(2)));
    fps.cooldownUntil = now + 1000;
  } else if (fps.value > FAST_FPS && quality.scale < 1) {
    fps.slow = fps.fast = 0;
    setScale(Math.min(1, +(quality.scale + 0.05).toFixed(2)));
    fps.cooldownUntil = now + 2000;
  } else if (fps.value < SLOW_FPS) {
    fps.fast = 0;
    if (++fps.slow >= 2 && i < LEVELS.length - 1) {
      if (now - fps.lastUpAt < 15000) fps.noUpUntil = now + 60000; // climbing back did not hold
      applyLevel(LEVELS[i + 1]);
      Object.assign(fps, { slow: 0, cooldownUntil: now + 3000 });
    }
  } else if (fps.value > FAST_FPS) {
    fps.slow = 0;
    if (++fps.fast >= 8 && i > 0 && now > fps.noUpUntil) {
      applyLevel(LEVELS[i - 1]);
      Object.assign(fps, { fast: 0, lastUpAt: now, cooldownUntil: now + 3000 });
    }
  } else {
    fps.slow = fps.fast = 0;
  }
}

for (const b of $('qualitySeg').children) b.onclick = () => setQualityMode(b.dataset.quality);
{
  let saved = 'auto';
  try { saved = localStorage.getItem('realterra.quality') ?? 'auto'; } catch { /* default */ }
  setQualityMode(QUALITY[saved] || saved === 'auto' ? saved : 'auto');
}

// ---------- main loop ----------

let last = performance.now();
let lastStats = 0;
let statsDirty = false;
let planDirty = false;
let refreshPending = false; // full indicator refresh due after the next frame
let brickDirty = false; // bricks painted since the planning model last ran
let lastBrick = 0;
const BRICK_MS = 120;

// Frames are drawn only as often as needed: every frame while the camera, a tool or an edit is in
// play; about 30 fps while only commuters or buses move; about 15 fps when all is still, enough
// for drifting clouds, water and swaying trees. Saves battery and heat on tablets.
const MOVERS_MS = 30, IDLE_MS = 62;
let wakeUntil = 0;
const wake = () => { wakeUntil = performance.now() + 1500; };
for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown']) window.addEventListener(type, wake, { passive: true });
// Sliders, checkboxes and buttons can also change what casts shadows.
for (const type of ['input', 'change', 'click']) window.addEventListener(type, () => { wake(); shadowDirty = farDirty = true; }, { passive: true });

renderer.setAnimationLoop((now) => {
  if (!world || $('hud').hidden) {
    last = now;
    return;
  }
  const movers = !photo && ((agents && $('agentsToggle').checked) || live.moving || rain.active);
  const playing = gameTick(now) || !!walk; // a storm, the years running, or walking
  const busy = playing || now < wakeUntil || needsPick || state.active || flight || refreshPending || brickDirty
    || statsDirty || planDirty || hintGroup.children.length > 0 || !!photo || world.linesDirty;
  if (!busy && now - last < (movers ? MOVERS_MS : IDLE_MS)) return;
  const frameMs = now - last;
  const dt = Math.min(0.1, frameMs / 1000);
  last = now;
  // Frame rate (and Auto quality) only counts frames drawn at full speed.
  if (busy) measureFrame(now, frameMs);
  else fps.since = 0;
  stepFlight(now);
  if (walk) stepWalk(dt);
  else controls.update();
  if (needsPick || state.active) {
    hit = pick();
    needsPick = false;
    updateCursor();
  }
  if (state.active && hit) {
    applyTool(dt);
    statsDirty = true;
  }
  if (world.linesDirty) shadowDirty = farDirty = true;
  world.tick(now);
  if (world.dress.update(camera.position)) shadowDirty = true;
  if (world.updateTreeLod(camera.position)) shadowDirty = true;
  busMesh.visible = !photo && $('liveToggle').checked;
  if (live.moving) drawBuses(now);
  if (hintGroup.children.length) {
    const pulse = 0.34 + 0.18 * Math.sin(now / 250);
    for (const { fill } of hintMats.values()) fill.opacity = pulse;
  }
  if (agents && $('agentsToggle').checked && agents.update(dt) && state.overlay === 'traffic') refreshOverlay();
  if ((statsDirty || planDirty) && now - lastStats > 300) {
    updateStats();
    if (planDirty) refreshDashboard();
    statsDirty = planDirty = false;
    lastStats = now;
  }
  if (brickDirty && now - lastBrick > BRICK_MS) {
    planner.compute();
    refreshOverlay();
    brickDirty = false;
    lastBrick = now;
  }
  photo?.update();
  labels?.update(camera, now);
  const flash = rain.update(now, camera.position, camera.position.distanceTo(controls.target));
  if (grass) {
    if (photo || !world.trees.visible) grass.mesh.visible = false;
    else grass.update(camera.position, controls.target);
  }
  hemi.intensity = hemiBase + flash * 4;
  renderFrame(dt, now, movers);
  if (refreshPending && !state.active) {
    refreshPending = brickDirty = false;
    refreshAll();
  }
});

let shadowFrame = 0, lastShadow = 0, lastFar = 0;
const mirror = new WaterMirror(renderer);
let lastMirror = 0, lastMirrorY = null;
const lastMirrorView = new THREE.Matrix4();
const _frustum = new THREE.Frustum(), _pv = new THREE.Matrix4(), _ws = new THREE.Sphere();

// The water plane worth mirroring this frame: in view, below the camera, nearest to it.
function mirrorPlane() {
  _frustum.setFromProjectionMatrix(_pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  let best = null, bestD = Infinity;
  const consider = (mesh, y) => {
    if (!mesh?.visible || y > camera.position.y - 0.5) return;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    _ws.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
    if (!_frustum.intersectsSphere(_ws)) return;
    const d = Math.max(0, camera.position.distanceTo(_ws.center) - _ws.radius);
    if (d < bestD) { bestD = d; best = y; }
  };
  for (const wb of world.waterBodies) consider(wb.mesh, wb.mesh?.position.y);
  consider(world.sea, world.sea.scale.y);
  return best;
}
function renderFrame(dt, now, movers) {
  sky.position.copy(camera.position);
  sky.material.uniforms.uTime.value += dt;
  const skyT = sky.material.uniforms.uTime.value;
  cloudShade.x = skyT * 0.004;
  cloudShade.y = skyT * 0.0015;
  cloudShade.w = QUALITY[quality.level].clouds ? cloudShade.strength : 0;
  if (sun.castShadow) {
    fitShadow();
    // Moving commuters and buses refresh shadows every other frame; a slow heartbeat catches
    // any change that didn't flag itself.
    shadowFrame++;
    if (shadowDirty || state.active || (movers && shadowFrame % 2 === 0) || now - lastShadow > 500) {
      sun.shadow.needsUpdate = true;
      shadowDirty = false;
      lastShadow = now;
    }
    // The coarse map changes only with the scene, never with the camera.
    if (farDirty || (state.active && now - lastFar > 250) || now - lastFar > 2000) {
      farSun.shadow.needsUpdate = true;
      farDirty = false;
      lastFar = now;
    }
  }
  // Mirror reflections on water, on High quality only: one extra drawing at 40% resolution,
  // redone when the camera moves and otherwise four times a second (the ripples move on their own).
  const y = QUALITY[quality.level].mirror && !photo ? mirrorPlane() : null;
  if (y === null) {
    mirror.off();
    lastMirrorY = null;
  }
  else if (y !== lastMirrorY || !lastMirrorView.equals(camera.matrixWorld) || now - lastMirror > 250) {
    mirror.render(scene, camera, y, [...world.waterBodies.map((wb) => wb.mesh), world.sea, rain.mesh, grass?.mesh,
      ring, ghost, hintGroup], 0.4);
    lastMirrorY = y;
    lastMirrorView.copy(camera.matrixWorld);
    lastMirror = now;
  }
  // Google's photos already carry shading, and the AO pass would ignore their clipping.
  const q = QUALITY[quality.level];
  gtao.enabled = $('ao').checked && q.ao && !photo;
  bloom.enabled = nightGlow && q.bloom && !photo;
  if (gtao.enabled || bloom.enabled) composer.render(dt);
  else renderer.render(scene, camera);
}

// ---------- photo, and before and after ----------

// Cursors, brush rings, ghosts and hints are hidden for pictures. Returns a function that shows
// them again.
function hideCursors() {
  const shown = [ring, ghost, hintGroup, gameMarks, selRing, rowGhosts, brickGhosts, spotMarks, crownMarks].filter((o) => o?.visible);
  shown.forEach((o) => { o.visible = false; });
  return () => shown.forEach((o) => { o.visible = true; });
}

// Draws one frame now and copies it, before the browser clears the canvas.
function grabView() {
  renderFrame(0, performance.now(), false);
  const src = renderer.domElement, c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

// Place name and local date and time, e.g. Perdana_Botanical_Garden_KL_2026-11-07_0945.
function fileStem() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${sel.name.replace(/[^\w-]+/g, '_')}_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

// The current view as a PNG for posters and reports: 3840 px along its long side (at most four
// times the screen), with no cursors. Names are page text, so they are left out.
$('photoBtn').onclick = () => {
  if (!world) return;
  if (photo) return toast(t('photo.noGoogle'));
  const show = hideCursors();
  let shot = null;
  try {
    const k = Math.min(4, Math.max(renderer.getPixelRatio(), 3840 / Math.max(window.innerWidth, window.innerHeight)));
    renderer.setPixelRatio(k);
    composer.setPixelRatio(k);
    resize();
    shadowDirty = farDirty = true;
    shot = grabView();
  } catch (err) {
    console.error(err);
  } finally {
    setScale(quality.scale);
    show();
  }
  if (!shot) return toast(t('photo.failed'));
  const name = `${fileStem()}.png`;
  toast(t('photo.saving')); // encoding a large PNG takes a few seconds
  shot.toBlob((blob) => {
    if (!blob) return toast(t('photo.failed'));
    download(name, blob, 'image/png');
    toast(t('photo.saved', { name }));
  }, 'image/png');
  log('photo', { width: shot.width, height: shot.height });
};

// Before and after: the city as loaded and the current plan from the same viewpoint, with a
// divider to drag between them. The world is wound back to the city as loaded for one frame, then
// put back exactly as it was (the way undo does), so plans, scores and undo are untouched.
function settleWorld() {
  if (world.linesDirty) world.buildLines();
  if (world.shrubsDirty) {
    world.dress.refreshShrubs(world.surfaceMask, (x, z) => world.roadCuts.some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) < r));
    world.shrubsDirty = false;
  }
  world.updateTreeLod(camera.position);
  shadowDirty = farDirty = true;
}

function realCity() {
  const w = world, trees = new Uint8Array(w.treeCount).fill(1, 0, w.treeCount0);
  return {
    elev: w.elev0.slice(), alive: Uint8Array.from(w.buildings, (b, i) => (i < w.osmCount ? 1 : 0)), trees,
    lines: w.lines0, cuts: [], paint: new Map(), covers: new Map(),
  };
}

$('compareBtn').onclick = () => {
  if (!world || state.active || !$('cmpView').hidden) return;
  if (photo) return toast(t('cmp.noGoogle'));
  if (!planner.tiles.size && !world.editsSnapshot(planner.tiles) && !world.terrainDiff()) return toast(t('cmp.nothing'));
  const show = hideCursors();
  const overlay = world.overlay;
  if (overlay) world.setOverlay(null);
  const now = world.capture(true);
  let before = null, after = null;
  try {
    settleWorld();
    after = grabView();
    world.restore(realCity());
    settleWorld();
    before = grabView();
  } catch (err) {
    console.error(err);
  } finally {
    world.restore(now);
    settleWorld();
    if (overlay) world.setOverlay(overlay);
    show();
  }
  if (!before) return;
  openCompare(before, after);
  log('compare');
};

function openCompare(before, after) {
  const box = $('cmpView');
  for (const c of [before, after]) c.className = 'cmp-shot';
  after.classList.add('cmp-after');
  box.querySelector('.cmp-shots').replaceChildren(before, after);
  $('cmpBefore').textContent = t('cmp.real');
  $('cmpAfter').textContent = plans.active !== null && !hasUnsaved() ? plans.active : t('cmp.plan');
  const set = (share) => {
    const x = Math.min(100, Math.max(0, share * 100));
    after.style.clipPath = `inset(0 0 0 ${x}%)`;
    $('cmpLine').style.left = `${x}%`;
    $('cmpLine').setAttribute('aria-valuenow', String(Math.round(x)));
  };
  set(0.5);
  let dragging = false;
  const at = (e) => set(e.clientX / window.innerWidth);
  box.onpointerdown = (e) => {
    if (e.target.closest('button')) return;
    dragging = true;
    box.setPointerCapture(e.pointerId);
    at(e);
  };
  box.onpointermove = (e) => { if (dragging) at(e); };
  box.onpointerup = box.onpointercancel = () => { dragging = false; };
  $('cmpLine').onkeydown = (e) => {
    const step = { ArrowLeft: -0.05, ArrowRight: 0.05 }[e.key];
    if (!step) return;
    e.preventDefault();
    set(+$('cmpLine').getAttribute('aria-valuenow') / 100 + step);
  };
  box.hidden = false;
  $('cmpLine').focus();
}

function closeCompare() {
  $('cmpView').hidden = true;
  $('cmpView').querySelector('.cmp-shots').replaceChildren();
}
$('cmpClose').onclick = closeCompare;
// Keys stay inside the comparison, so tool shortcuts don't act on the hidden view.
$('cmpView').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') closeCompare();
});

// ---------- walk mode ----------

// Eye level, 1.7 m above the ground: drag to look, W A S D or the arrow keys to walk (Shift runs),
// Esc to leave. There are no collisions; walls can be walked through.
let walk = null;
const walkKeys = new Set();
const WALK_KEYS = { w: 'f', arrowup: 'f', s: 'b', arrowdown: 'b', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r', shift: 'run' };

function startWalk() {
  if (!world || walk || photo) return;
  setTool('orbit');
  const dir = camera.getWorldDirection(new THREE.Vector3());
  walk = { x: controls.target.x, z: controls.target.z, yaw: Math.atan2(dir.x, dir.z), pitch: 0, near: camera.near, far: camera.far, sky: sky.scale.x, drag: null };
  controls.enabled = false;
  // A near plane close enough for walls at arm's length; the far plane and sky come in to keep depth precise.
  camera.near = 0.4;
  camera.far = 6000;
  camera.updateProjectionMatrix();
  sky.scale.setScalar(5500);
  $('walkBar').hidden = false;
  document.body.classList.add('walking');
  log('walk_start');
}

function stopWalk() {
  if (!walk) return;
  const w = walk;
  walk = null;
  walkKeys.clear();
  camera.near = w.near;
  camera.far = w.far;
  camera.updateProjectionMatrix();
  sky.scale.setScalar(w.sky);
  controls.enabled = true;
  const y = world.yAt(w.x, w.z);
  controls.target.set(w.x, y, w.z);
  camera.position.set(w.x - Math.sin(w.yaw) * 80, y + 60, w.z - Math.cos(w.yaw) * 80);
  $('walkBar').hidden = true;
  document.body.classList.remove('walking');
  shadowDirty = true;
}

function stepWalk(dt) {
  const w = walk, speed = (walkKeys.has('run') ? 15 : 5) * dt;
  const f = (walkKeys.has('f') ? 1 : 0) - (walkKeys.has('b') ? 1 : 0), r = (walkKeys.has('r') ? 1 : 0) - (walkKeys.has('l') ? 1 : 0);
  const lim = world.S / 2 - 2;
  w.x = THREE.MathUtils.clamp(w.x + (Math.sin(w.yaw) * f - Math.cos(w.yaw) * r) * speed, -lim, lim);
  w.z = THREE.MathUtils.clamp(w.z + (Math.cos(w.yaw) * f + Math.sin(w.yaw) * r) * speed, -lim, lim);
  const y = world.yAt(w.x, w.z) + 1.7;
  camera.position.set(w.x, y, w.z);
  const cp = Math.cos(w.pitch);
  camera.lookAt(w.x + Math.sin(w.yaw) * cp, y + Math.sin(w.pitch), w.z + Math.cos(w.yaw) * cp);
  // Shadows, grass and rain follow the ground a little ahead.
  const ax = THREE.MathUtils.clamp(w.x + Math.sin(w.yaw) * 20, -lim, lim), az = THREE.MathUtils.clamp(w.z + Math.cos(w.yaw) * 20, -lim, lim);
  controls.target.set(ax, world.yAt(ax, az), az);
}

$('walkBtn').onclick = () => (walk ? stopWalk() : startWalk());
$('walkExit').onclick = stopWalk;
for (const b of document.querySelectorAll('#walkBar [data-walk]')) {
  const k = b.dataset.walk;
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); walkKeys.add(k); });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(type, () => walkKeys.delete(k));
}
window.addEventListener('keydown', (e) => {
  if (!walk || e.target.closest?.('input, textarea, select')) return;
  if (e.key === 'Escape') return stopWalk();
  const k = WALK_KEYS[e.key.toLowerCase()];
  if (!k) return;
  walkKeys.add(k);
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
window.addEventListener('keyup', (e) => walkKeys.delete(WALK_KEYS[e.key.toLowerCase()]));
window.addEventListener('blur', () => walkKeys.clear());
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!walk) return;
  walk.drag = { x: e.clientX, y: e.clientY };
  renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!walk?.drag) return;
  walk.yaw -= (e.clientX - walk.drag.x) * 0.004;
  walk.pitch = THREE.MathUtils.clamp(walk.pitch - (e.clientY - walk.drag.y) * 0.004, -1.2, 1.2);
  walk.drag = { x: e.clientX, y: e.clientY };
});
for (const type of ['pointerup', 'pointercancel']) renderer.domElement.addEventListener(type, () => { if (walk) walk.drag = null; });

// ---------- paper board ----------

// Straight-down picture of the whole area, north up, without cursors, hints, commuters or fog.
function captureTopDown(px = 2048) {
  const S = world.S;
  const top = world.yOf(world.hiElev) + 50;
  const cam = new THREE.OrthographicCamera(-S / 2, S / 2, S / 2, -S / 2, 1, top + 10);
  cam.position.set(0, top, 0);
  cam.up.set(0, 0, -1);
  cam.lookAt(0, 0, 0);
  const hidden = [ring, ghost, hintGroup, sky, agents?.mesh, busMesh, rain.mesh, grass?.mesh].filter((o) => o?.visible);
  hidden.forEach((o) => { o.visible = false; });
  const fog = scene.fog;
  scene.fog = null;
  // A plain base map: no overlay colours, and no long shadows hiding the streets.
  const overlay = world.overlay;
  if (overlay) world.setOverlay(null);
  const shadows = sun.castShadow;
  sun.castShadow = farSun.castShadow = false;
  const size = renderer.getSize(new THREE.Vector2());
  const ratio = renderer.getPixelRatio();
  renderer.setPixelRatio(1);
  renderer.setSize(px, px, false);
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL('image/jpeg', 0.92);
  renderer.setPixelRatio(ratio);
  renderer.setSize(size.x, size.y, false);
  scene.fog = fog;
  sun.castShadow = farSun.castShadow = shadows;
  shadowDirty = farDirty = true;
  if (overlay) world.setOverlay(overlay);
  hidden.forEach((o) => { o.visible = true; });
  return url;
}

$('printBtn').onclick = async () => {
  if (!world) return;
  if (photo) return toast(t('print.noPhoto'));
  toast(t('print.preparing'));
  try {
    await printBoard({ image: captureTopDown(), place: sel.name, sizeM: world.S, lat: world.frame.lat });
    log('print_board');
  } catch (err) {
    console.error(err);
    toast(t('print.failed', { msg: err.message }));
  }
};

// ---------- language ----------

function renderLanguage() {
  applyStatic(document);
  $('langBtn').textContent = getLang() === 'ms' ? 'EN' : 'BM';
  $('langBtn').title = t('lang.switch');
  $('pickLangBtn').textContent = $('langBtn').textContent;
  $('pickLangBtn').title = $('langBtn').title;
  renderToolLabels();
  renderGame();
  applyGrowth();
  select(sel, false);
  refreshResearch(); // its labels depend on demo mode, so they are set after the static text
  if (!world) return;
  renderToolHint();
  labels?.relabel();
  renderPlantPalette();
  renderYardTools();
  renderSelectInfo();
  setOverlayMode(state.overlay);
  updateWaterLabel();
  updateStats();
  planner.compute(); // indicator descriptions are written in the current language
  // Missions are regenerated with the new wording; the active one is matched by id.
  const activeId = missions.active?.id;
  missions.list = makeMissions(planner);
  if (activeId) missions.active = missions.list.find((m) => m.id === activeId) ?? missions.active;
  renderMissions();
  refreshDashboard();
  updateFpsBadge();
  renderLocal();
}

function toggleLang() {
  setLang(getLang() === 'ms' ? 'en' : 'ms');
  log('language', { lang: getLang() });
}
$('langBtn').onclick = toggleLang;
$('pickLangBtn').onclick = toggleLang;
$('helpBtn').onclick = () => startTutorial(() => log('tutorial_done'));
onLang(renderLanguage);

// ---------- workshop and research ----------

const app = {
  get world() { return world; },
  get planner() { return planner; },
  get plans() { return plans; },
  controls,
  greening: () => greenNow,
  greenBase: () => greenBase,
  place: () => ({ name: sel.name, lat: +sel.lat.toFixed(4), lon: +sel.lon.toFixed(4), size: sel.size }),
  toast, setTool, setTab, setSheet, setOverlayMode,
  savePlan, switchPlan, hasUnsaved, resetToReal, uniqueName,
  missionActive: () => !!missions.active,
  // For the game: camera, weather, water, time and growth, each through the usual path.
  fly: (x, z) => {
    const y = world.yAt(x, z);
    flyTo(new THREE.Vector3(x, y, z), new THREE.Vector3(x + 120, y + 140, z + 120));
  },
  storm: (on) => {
    if (on) rain.setWeather(1, true, sky.material.uniforms.horizon.value);
    else setTime(+$('time').value);
  },
  setWater: (level) => {
    world.setWaterLevel(level);
    $('water').value = level;
    updateWaterLabel();
    updateStats();
    shadowDirty = true;
  },
  timeOfDay: () => +$('time').value,
  setTimeOfDay: (v) => {
    $('time').value = v;
    setTime(+v);
  },
  overlay: () => state.overlay,
  setGrowthYears: (years) => {
    world.setGrowth(years);
    shadowDirty = farDirty = true;
  },
  endGrowth: () => {
    $('growth').value = 3;
    applyGrowth();
  },
  renderPalette: () => renderPlantPalette(),
  openPlace: (p) => {
    select(p, true);
    generate();
  },
  abandonMission,
  pin: (name) => {
    plans.pinned = name;
    refreshDashboard();
  },
  log,
};
initGame(app);
initWorkshop(app);
initResearch(app);
renderLanguage();

// Debug handle for the browser console.
window.realterra = {
  get world() { return world; },
  get planner() { return planner; },
  get agents() { return agents; },
  get labels() { return labels; },
  get photo() { return photo; },
  get greening() { return greenNow; },
  get greenBase() { return greenBase; },
  state, plans, app,
  quality, fps, measureFrame,
  missions,
  camera, controls, scene, renderer, sky, sun, hemi, cloudShade,
  steps: { beginEdit, commitEdit, afterEdit, refreshAll, updateStats, updateGreening, refreshDashboard, refreshOverlay },
};
