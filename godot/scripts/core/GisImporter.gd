class_name GisImporter
extends RefCounted
## Reads the DEM (16-bit grayscale PNG or Float32 EXR) and the vector extract (GeoJSON or Overpass
## OSM JSON) into the local metric grid.

const LEVEL_HEIGHT: float = 3.2
const DEFAULT_BUILDING_HEIGHT: float = 6.0
## Roads RealTerra draws as ribbons; paths and tracks are left out.
const ROAD_CLASSES: PackedStringArray = [
	"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
	"service", "living_street", "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link",
]


## Heights in metres as an Image in FORMAT_RF, one pixel per DEM sample. Returns null on error.
static func load_dem(cfg: MapConfig) -> Image:
	if cfg.dem_path.get_extension().to_lower() == "exr":
		return load_exr(cfg.dem_path)
	# Godot's PNG loader drops 16-bit samples to 8 bits, so the PNG is decoded here, once, and
	# kept as a Float32 EXR in user:// for later loads.
	var cache: String = "user://dem_cache/%s_%d_%s.exr" % [
		cfg.dem_path.get_file().get_basename(), FileAccess.get_modified_time(cfg.dem_path),
		str(hash([cfg.min_elevation, cfg.max_elevation]))]
	if FileAccess.file_exists(cache):
		return load_exr(cache)
	var img: Image = decode_png16(FileAccess.get_file_as_bytes(cfg.dem_path), cfg.min_elevation, cfg.max_elevation)
	if img != null:
		DirAccess.make_dir_recursive_absolute("user://dem_cache")
		img.save_exr(cache, true)
	return img


## A Float32 EXR as single-channel heights (Godot may load greyscale EXRs as RGB).
static func load_exr(path: String) -> Image:
	var img: Image = Image.load_from_file(path)
	if img != null and img.get_format() != Image.FORMAT_RF:
		img.convert(Image.FORMAT_RF)
	return img


## Decodes a non-interlaced 16-bit grayscale PNG into metres with GeoUtils.pixel_to_height.
static func decode_png16(bytes: PackedByteArray, min_elevation: float, max_elevation: float) -> Image:
	if bytes.size() < 8 or bytes.slice(0, 8) != PackedByteArray([137, 80, 78, 71, 13, 10, 26, 10]):
		push_error("DEM is not a PNG file")
		return null
	var width: int = 0
	var height: int = 0
	var idat: PackedByteArray = PackedByteArray()
	var pos: int = 8
	while pos + 8 <= bytes.size():
		var length: int = _u32(bytes, pos)
		var type: String = bytes.slice(pos + 4, pos + 8).get_string_from_ascii()
		var body: PackedByteArray = bytes.slice(pos + 8, pos + 8 + length)
		if type == "IHDR":
			width = _u32(body, 0)
			height = _u32(body, 4)
			if body[8] != 16 or body[9] != 0 or body[12] != 0:
				push_error("DEM PNG must be 16-bit grayscale, not interlaced (bit depth %d, colour type %d)" % [body[8], body[9]])
				return null
		elif type == "IDAT":
			idat.append_array(body)
		elif type == "IEND":
			break
		pos += 12 + length
	var stride: int = width * 2
	var raw: PackedByteArray = idat.decompress_dynamic(-1, FileAccess.COMPRESSION_DEFLATE)
	if width == 0 or raw.size() < (stride + 1) * height:
		push_error("DEM PNG data is incomplete")
		return null
	var heights: PackedFloat32Array = PackedFloat32Array()
	heights.resize(width * height)
	var prev: PackedByteArray = PackedByteArray()
	prev.resize(stride)
	var cur: PackedByteArray = PackedByteArray()
	cur.resize(stride)
	var span: float = (max_elevation - min_elevation) / 65535.0
	for y: int in height:
		var row: int = y * (stride + 1)
		var filter: int = raw[row]
		for i: int in stride:
			var x: int = raw[row + 1 + i]
			var a: int = cur[i - 2] if i >= 2 else 0
			var b: int = prev[i]
			match filter:
				1: x += a
				2: x += b
				3: x += (a + b) >> 1
				4:
					var c: int = prev[i - 2] if i >= 2 else 0
					var p: int = a + b - c
					var pa: int = absi(p - a)
					var pb: int = absi(p - b)
					var pc: int = absi(p - c)
					x += a if pa <= pb and pa <= pc else (b if pb <= pc else c)
			cur[i] = x & 255
		var base: int = y * width
		for i: int in width:
			heights[base + i] = min_elevation + float((cur[2 * i] << 8) | cur[2 * i + 1]) * span
		var swap: PackedByteArray = prev
		prev = cur
		cur = swap
	return Image.create_from_data(width, height, false, Image.FORMAT_RF, heights.to_byte_array())


static func _u32(b: PackedByteArray, at: int) -> int:
	return (b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]


## Roads and buildings from a GeoJSON FeatureCollection or an Overpass `out geom` JSON.
static func load_features(cfg: MapConfig) -> Array[MapFeature]:
	var out: Array[MapFeature] = []
	if cfg.vector_path.is_empty() or not FileAccess.file_exists(cfg.vector_path):
		return out
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(cfg.vector_path))
	if not data is Dictionary:
		push_error("Vector file is not valid JSON: " + cfg.vector_path)
		return out
	var doc: Dictionary = data
	if doc.has("features"):
		for f: Dictionary in doc.features:
			var geom: Dictionary = f.get("geometry", {}) if f.get("geometry") is Dictionary else {}
			var rings: Array = []
			match geom.get("type", ""):
				"LineString": rings = [geom.coordinates]
				"MultiLineString": rings = geom.coordinates
				"Polygon": rings = [geom.coordinates[0]]
				"MultiPolygon": rings = geom.coordinates.map(func(p: Array) -> Array: return p[0])
			for ring: Array in rings:
				_add(out, cfg, int(f.get("id", 0)) if str(f.get("id", "")).is_valid_int() else 0, f.get("properties", {}), ring, false)
	elif doc.has("elements"):
		for el: Dictionary in doc.elements:
			if el.has("geometry"):
				_add(out, cfg, int(el.get("id", 0)), el.get("tags", {}), el.geometry, true)
	return out


static func _add(out: Array[MapFeature], cfg: MapConfig, id: int, tags: Dictionary, coords: Array, overpass: bool) -> void:
	var pts: PackedVector2Array = PackedVector2Array()
	for c: Variant in coords:
		var lat: float = float(c.lat) if overpass else float(c[1])
		var lon: float = float(c.lon) if overpass else float(c[0])
		pts.append(GeoUtils.latlon_to_local(lat, lon, cfg.center_lat, cfg.center_lon))
	var f: MapFeature = MapFeature.new()
	f.osm_id = id
	f.points = pts
	f.name = str(tags.get("name", ""))
	if tags.has("building") and pts.size() >= 4:
		f.kind = MapFeature.Kind.BUILDING
		if pts[0].is_equal_approx(pts[pts.size() - 1]):
			pts.remove_at(pts.size() - 1)
			f.points = pts
		f.height = _building_height(tags)
	elif str(tags.get("highway", "")) in ROAD_CLASSES and pts.size() >= 2:
		f.kind = MapFeature.Kind.ROAD
		f.road_class = str(tags.highway)
	else:
		return
	out.append(f)


static func _building_height(tags: Dictionary) -> float:
	var h: String = str(tags.get("height", "")).replace("m", "").strip_edges()
	if h.is_valid_float() and float(h) > 0.0:
		return float(h)
	var levels: String = str(tags.get("building:levels", ""))
	if levels.is_valid_float() and float(levels) > 0.0:
		return float(levels) * LEVEL_HEIGHT
	return DEFAULT_BUILDING_HEIGHT
