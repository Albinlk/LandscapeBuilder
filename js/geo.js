// Web Mercator helpers, map-tile mosaics and place search.

const R = 6378137;
const TILE = 256;
const MERC_HALF = Math.PI * R;

const ELEVATION_URL = (z, x, y) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const IMAGERY_URL = (z, x, y) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

function lonLatToMerc(lon, lat) {
  return [R * lon * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
}

function mercToLonLat(x, y) {
  return [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI];
}

// Local game frame: x = metres east, z = metres south, origin at the centre of the square.
// Mercator is conformal, so scaling by cos(lat) gives true metres near the centre.
export class LocalFrame {
  constructor(lat, lon, size) {
    this.lat = lat;
    this.lon = lon;
    this.size = size;
    [this.mx, this.my] = lonLatToMerc(lon, lat);
    this.k = Math.cos(lat * Math.PI / 180);
    const h = size / 2;
    const [w, s] = this.toLonLat(-h, h);
    const [e, n] = this.toLonLat(h, -h);
    this.bbox = { w, s, e, n };
  }

  toLocal(lon, lat) {
    const [mx, my] = lonLatToMerc(lon, lat);
    return [(mx - this.mx) * this.k, -(my - this.my) * this.k];
  }

  toLonLat(x, z) {
    return mercToLonLat(this.mx + x / this.k, this.my - z / this.k);
  }

  // Global tile-pixel coordinates of a local point at a zoom level.
  toPixel(x, z, zoom) {
    const scale = TILE * 2 ** zoom / (2 * MERC_HALF);
    return [(this.mx + x / this.k + MERC_HALF) * scale, (MERC_HALF - (this.my - z / this.k)) * scale];
  }

  // True metres per tile pixel at zoom 0 at the centre latitude.
  get metresPerPixelZ0() {
    return (2 * MERC_HALF / TILE) * this.k;
  }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Tile failed to load: ${url}`));
    img.src = url;
  });
}

// Downloads every tile covering the frame and draws them, unscaled, into one canvas.
async function fetchMosaic(frame, zoom, urlFn, { onTile, tolerant = false } = {}) {
  const h = frame.size / 2;
  const [px0, py0] = frame.toPixel(-h, -h, zoom);
  const [px1, py1] = frame.toPixel(h, h, zoom);
  const tx0 = Math.floor(px0 / TILE), ty0 = Math.floor(py0 / TILE);
  const tx1 = Math.floor(px1 / TILE), ty1 = Math.floor(py1 / TILE);
  const n = 2 ** zoom;
  const canvas = document.createElement('canvas');
  canvas.width = (tx1 - tx0 + 1) * TILE;
  canvas.height = (ty1 - ty0 + 1) * TILE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const total = canvas.width * canvas.height / TILE / TILE;
  let done = 0;
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      if (ty < 0 || ty >= n) continue;
      const wx = ((tx % n) + n) % n;
      jobs.push(loadImage(urlFn(zoom, wx, ty)).then((img) => {
        ctx.drawImage(img, (tx - tx0) * TILE, (ty - ty0) * TILE);
        onTile?.(++done, total);
      }));
    }
  }
  if (tolerant) await Promise.allSettled(jobs);
  else await Promise.all(jobs);
  return { canvas, ctx, ox: tx0 * TILE, oy: ty0 * TILE, px0, py0, px1, py1 };
}

function sampleBilinear(a, W, H, x, y) {
  x = Math.min(Math.max(x, 0), W - 1.001);
  y = Math.min(Math.max(y, 0), H - 1.001);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const i = y0 * W + x0;
  return (a[i] * (1 - fx) + a[i + 1] * fx) * (1 - fy) + (a[i + W] * (1 - fx) + a[i + W + 1] * fx) * fy;
}

// Returns an N x N grid of elevations in metres, row 0 = north edge.
// Terrarium tiles encode height as R*256 + G + B/256 - 32768, so they are decoded at native
// resolution first; scaling the encoded image would blend the channels into garbage.
export async function fetchElevation(frame, N, onTile) {
  const spacing = frame.size / (N - 1);
  const zoom = Math.max(1, Math.min(15, Math.ceil(Math.log2(frame.metresPerPixelZ0 / spacing))));
  const m = await fetchMosaic(frame, zoom, ELEVATION_URL, { onTile });
  const W = m.canvas.width, H = m.canvas.height;
  const px = m.ctx.getImageData(0, 0, W, H).data;
  const hm = new Float32Array(W * H);
  for (let i = 0, p = 0; i < hm.length; i++, p += 4) {
    hm[i] = px[p] * 256 + px[p + 1] + px[p + 2] / 256 - 32768;
  }
  const grid = new Float32Array(N * N);
  const h = frame.size / 2;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const [gx, gy] = frame.toPixel(-h + i * spacing, -h + j * spacing, zoom);
      grid[j * N + i] = sampleBilinear(hm, W, H, gx - m.ox - 0.5, gy - m.oy - 0.5);
    }
  }
  return grid;
}

// Satellite image of the square as a size x size canvas (at most 8 x 8 tiles).
export async function fetchImagery(frame, size) {
  const mpp0 = frame.metresPerPixelZ0;
  let zoom = Math.min(18, Math.ceil(Math.log2(mpp0 / (frame.size / size))));
  while (zoom > 1 && frame.size / (mpp0 / 2 ** zoom * TILE) > 7) zoom--;
  const m = await fetchMosaic(frame, zoom, IMAGERY_URL, { tolerant: true });
  const out = document.createElement('canvas');
  out.width = out.height = size;
  out.getContext('2d').drawImage(m.canvas, m.px0 - m.ox, m.py0 - m.oy, m.px1 - m.px0, m.py1 - m.py0, 0, 0, size, size);
  return out;
}

export async function geocode(query) {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=en&q=${encodeURIComponent(query)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  return (await res.json()).map((p) => ({ name: p.display_name, lat: +p.lat, lon: +p.lon }));
}
