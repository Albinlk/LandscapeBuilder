// Optional photorealistic view: Google Photorealistic 3D Tiles streamed with 3DTilesRendererJS and
// placed in the game's local frame (x east, z south, y up). Needs the player's own Google Maps
// Platform API key with the Map Tiles API enabled. The library loads only when first used.
import * as THREE from 'three';

const DRACO_DECODERS = 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/';
let libs = null;

function loadLibs() {
  libs ??= Promise.all([
    import('3d-tiles-renderer'),
    import('3d-tiles-renderer/plugins'),
    import('three/addons/loaders/DRACOLoader.js'),
  ]);
  return libs;
}

export class PhotorealView {
  constructor({ scene, camera, renderer, world, frame, onError }) {
    Object.assign(this, { scene, camera, renderer, world, frame, onError });
    this.tiles = null;
    this.calibrated = false;
    this.failed = false;
    // Keep the photo mesh inside the playable square, like the diorama block.
    const h = world.h;
    this.planes = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), h),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), h),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), h),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), h),
    ];
  }

  async start(apiKey) {
    const [{ TilesRenderer }, plugins, { DRACOLoader }] = await loadLibs();
    const { GoogleCloudAuthPlugin, GLTFExtensionsPlugin, ReorientationPlugin } = plugins;
    const tiles = new TilesRenderer();
    tiles.registerPlugin(new GoogleCloudAuthPlugin({ apiToken: apiKey, autoRefreshToken: true }));
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: new DRACOLoader().setDecoderPath(DRACO_DECODERS) }));
    // Puts the area's centre at the origin with +Y up (library frame: X west, Z north).
    tiles.registerPlugin(new ReorientationPlugin({
      lat: THREE.MathUtils.degToRad(this.frame.lat),
      lon: THREE.MathUtils.degToRad(this.frame.lon),
      height: 0,
    }));
    tiles.errorTarget = 20; // finer than the plugin's default of 40

    tiles.addEventListener('load-model', ({ scene }) => {
      this.gotModel = true;
      scene.traverse((o) => {
        if (!o.material) return;
        o.material.clippingPlanes = this.planes;
        // Photo textures already contain their lighting; tone mapping would only darken them.
        o.material.toneMapped = false;
      });
    });
    tiles.addEventListener('load-error', ({ error, url }) => {
      // The root request failing means the key is wrong, not enabled for Map Tiles, or unbilled.
      if (!this.failed && String(url ?? '').includes('root.json')) {
        this.failed = true;
        this.onError?.(error);
      }
    });
    tiles.addEventListener('tiles-load-end', () => {
      if (!this.calibrated) this.calibrate();
    });
    tiles.setCamera(this.camera);
    tiles.setResolutionFromRenderer(this.camera, this.renderer);

    // Turn the library frame (X west, Z north) into ours (X east, Z south). Tile heights are
    // above the ellipsoid; start with sea level at our height for 0 m, then calibrate.
    this.holder = new THREE.Group();
    this.holder.rotation.y = Math.PI;
    this.holder.position.y = this.world.yOf(0);
    this.holder.add(tiles.group);
    this.scene.add(this.holder);
    this.renderer.localClippingEnabled = true;
    this.tiles = tiles;
    // The auth plugin throws instead of reporting when Google rejects the key. If nothing has
    // arrived after a while, ask Google directly and pass its reason on. Only the stalled case
    // pays for this extra request, and Google does not bill rejected requests.
    this.watchdog = setTimeout(() => this.checkKey(apiKey), 8000);
  }

  async checkKey(apiKey) {
    if (!this.tiles || this.gotModel || this.failed) return;
    try {
      const res = await fetch(`https://tile.googleapis.com/v1/3dtiles/root.json?key=${encodeURIComponent(apiKey)}`);
      if (res.ok) return; // key is fine, the network is just slow
      const body = await res.json().catch(() => ({}));
      this.failed = true;
      this.onError?.(new Error(body?.error?.message ?? `Google returned ${res.status}`));
    } catch (err) {
      this.failed = true;
      this.onError?.(err);
    }
  }

  // Elevation tiles are relative to the geoid, Google's to the ellipsoid; the gap is tens of metres
  // and varies by region. Measure it: drop rays on a grid and match the photo ground to our terrain,
  // using the lowest hits (roofs and trees only ever sit above the ground).
  calibrate() {
    const h = this.world.h * 0.8, ray = new THREE.Raycaster(), gaps = [];
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const x = (i / 2) * h, z = (j / 2) * h;
        ray.set(new THREE.Vector3(x, 20000, z), new THREE.Vector3(0, -1, 0));
        const hit = ray.intersectObject(this.tiles.group, true)[0];
        if (hit) gaps.push(hit.point.y - this.world.yAt(x, z));
      }
    }
    if (gaps.length < 8) return; // not enough of the area loaded yet
    gaps.sort((a, b) => a - b);
    this.holder.position.y -= gaps[Math.floor(gaps.length * 0.2)];
    this.calibrated = true;
  }

  update() {
    if (!this.tiles) return;
    this.camera.updateMatrixWorld();
    this.tiles.update();
  }

  resize() {
    this.tiles?.setResolutionFromRenderer(this.camera, this.renderer);
  }

  attributions() {
    if (!this.tiles) return '';
    const list = this.tiles.getAttributions?.() ?? [];
    return list.filter((a) => a.type === 'string').map((a) => a.value).join(' ');
  }

  dispose() {
    clearTimeout(this.watchdog);
    if (!this.tiles) return;
    this.scene.remove(this.holder);
    this.tiles.dispose();
    this.tiles = null;
  }
}
