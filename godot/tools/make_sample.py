"""Builds a sample dataset for RealTerra Desktop: a 16-bit grayscale PNG DEM on the local metric
grid and an OSM GeoJSON extract, both centred on one point. It stands in for the QGIS workflow
(DEM reprojected to local UTM, exported as 16-bit PNG) so the project runs out of the box.

    py tools/make_sample.py --lat 3.1435 --lon 101.6850 --size 2048 --spacing 1 --out assets/heightmaps/perdana

Writes <out>.png, <out>.json (metadata), <out>.tres (MapConfig for Godot) and <out>.geojson.
Run from the godot/ folder.
Elevation: Mapzen Terrain Tiles (AWS Open Data). Map data: OpenStreetMap via Overpass (ODbL).
"""
import argparse, io, json, math, urllib.parse, urllib.request
import numpy as np
from PIL import Image

R = 6378137.0
UA = {"User-Agent": "RealTerraDesktop-sample/1.0"}


def get(url, data=None):
    req = urllib.request.Request(url, data=data, headers=UA)
    with urllib.request.urlopen(req, timeout=180) as r:
        return r.read()


def local_to_lonlat(x, z, clat, clon):
    # Inverse of GeoUtils.gd: X = dLon·R·cos(lat0), Z = -dLat·R (radians).
    lon = clon + np.degrees(x / (R * math.cos(math.radians(clat))))
    lat = clat - np.degrees(z / R)
    return lat, lon


def dem(clat, clon, size, spacing, zoom=15):
    n = int(round(size / spacing)) + 1
    xs = (np.arange(n) - (n - 1) / 2) * spacing
    X, Z = np.meshgrid(xs, xs)  # row index = Z (south is +Z), column = X (east)
    lat, lon = local_to_lonlat(X, Z, clat, clon)
    scale = 2 ** zoom * 256
    px = (lon + 180) / 360 * scale
    py = (1 - np.log(np.tan(np.radians(lat)) + 1 / np.cos(np.radians(lat))) / math.pi) / 2 * scale
    tx0, tx1 = int(px.min() // 256), int(px.max() // 256)
    ty0, ty1 = int(py.min() // 256), int(py.max() // 256)
    mosaic = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256), np.float64)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            png = get(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{tx}/{ty}.png")
            rgb = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), np.float64)
            h = rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
            mosaic[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = h
    # Bilinear sample at each grid point.
    u, v = px - tx0 * 256 - 0.5, py - ty0 * 256 - 0.5
    i0, j0 = np.floor(u).astype(int), np.floor(v).astype(int)
    fu, fv = u - i0, v - j0
    i0, j0 = np.clip(i0, 0, mosaic.shape[1] - 2), np.clip(j0, 0, mosaic.shape[0] - 2)
    m = mosaic
    return (m[j0, i0] * (1 - fu) * (1 - fv) + m[j0, i0 + 1] * fu * (1 - fv)
            + m[j0 + 1, i0] * (1 - fu) * fv + m[j0 + 1, i0 + 1] * fu * fv)


def overpass_query(clat, clon, size):
    lat_n, lon_w = local_to_lonlat(-size / 2, -size / 2, clat, clon)
    lat_s, lon_e = local_to_lonlat(size / 2, size / 2, clat, clon)
    bbox = f"{lat_s},{lon_w},{lat_n},{lon_e}"
    return f'[out:json][timeout:120];(way["highway"]({bbox});way["building"]({bbox}););out geom tags;'


def osm_geojson(clat, clon, size, osm_file=None):
    if osm_file:  # an Overpass response saved earlier (e.g. with curl)
        return to_geojson(json.load(open(osm_file, encoding="utf-8")))
    q = overpass_query(clat, clon, size)
    body = urllib.parse.urlencode({"data": q}).encode()
    for mirror in ("https://overpass-api.de", "https://overpass.private.coffee", "https://overpass.kumi.systems"):
        try:
            data = json.loads(get(mirror + "/api/interpreter", body))
            break
        except Exception as e:  # busy or broken mirror: try the next
            print(f"{mirror}: {e}")
    else:
        raise SystemExit("No Overpass mirror answered; save this query's result with curl and pass --osm-file:\n" + q)
    return to_geojson(data)


def to_geojson(data):
    feats = []
    for el in data["elements"]:
        coords = [[p["lon"], p["lat"]] for p in el.get("geometry", [])]
        if len(coords) < 2:
            continue
        tags = el.get("tags", {})
        if "building" in tags and coords[0] == coords[-1] and len(coords) >= 4:
            geom = {"type": "Polygon", "coordinates": [coords]}
        else:
            geom = {"type": "LineString", "coordinates": coords}
        feats.append({"type": "Feature", "id": el["id"], "properties": tags, "geometry": geom})
    return {"type": "FeatureCollection", "features": feats}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lat", type=float, required=True)
    ap.add_argument("--lon", type=float, required=True)
    ap.add_argument("--size", type=float, default=2048)
    ap.add_argument("--spacing", type=float, default=1.0)
    ap.add_argument("--out", required=True)
    ap.add_argument("--osm-file", help="Overpass JSON (out geom) to convert instead of querying")
    a = ap.parse_args()
    h = dem(a.lat, a.lon, a.size, a.spacing)
    lo, hi = float(np.floor(h.min())), float(np.ceil(h.max()))
    hi = max(hi, lo + 1)
    Image.fromarray(np.round((h - lo) / (hi - lo) * 65535).astype(np.uint16)).save(a.out + ".png")
    meta = {"center_lat": a.lat, "center_lon": a.lon, "min_elevation": lo, "max_elevation": hi,
            "pixel_spacing": a.spacing, "size_px": h.shape[0]}
    json.dump(meta, open(a.out + ".json", "w"), indent=2)
    res = "res://" + a.out.replace("\\", "/").lstrip("./")  # run from the godot/ folder
    tres = [
        '[gd_resource type="Resource" script_class="MapConfig" load_steps=2 format=3]', "",
        '[ext_resource type="Script" path="res://scripts/core/MapConfig.gd" id="1"]', "",
        "[resource]", 'script = ExtResource("1")',
        f'dem_path = "{res}.png"', f'vector_path = "{res}.geojson"',
        f"center_lat = {a.lat}", f"center_lon = {a.lon}",
        f"min_elevation = {lo}", f"max_elevation = {hi}", f"pixel_spacing = {a.spacing}", ""]
    open(a.out + ".tres", "w").write("\n".join(tres))
    # Godot would import the PNG as an 8-bit texture; keep the raw 16-bit file instead.
    open(a.out + ".png.import", "w").write('[remap]\n\nimporter="keep"\n')
    gj = osm_geojson(a.lat, a.lon, a.size, a.osm_file)
    json.dump(gj, open(a.out + ".geojson", "w"))
    print(f"{h.shape[0]}² px, {lo}–{hi} m, {len(gj['features'])} features")


if __name__ == "__main__":
    main()
