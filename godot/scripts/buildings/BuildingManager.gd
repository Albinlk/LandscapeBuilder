class_name BuildingManager
extends Node3D
## Extrudes building footprints into walls and flat roofs. Buildings are merged into one mesh per
## CHUNK-metre square (a few dozen draw calls for thousands of buildings); a change rebuilds only
## the chunks it touches. Each building stands on the lowest ground under its footprint.

const CHUNK: float = 256.0
const FOUNDATION: float = 0.5 ## metres sunk below the lowest ground point

var modifier: TerrainModifier
var buildings: Array[BuildingData] = []

var _chunks: Dictionary = {} # Vector2i -> MeshInstance3D
static var _material: StandardMaterial3D


func load_buildings(list: Array[BuildingData]) -> void:
	buildings = list.duplicate()
	for mi: MeshInstance3D in _chunks.values():
		mi.queue_free()
	_chunks.clear()
	var keys: Dictionary = {}
	for b: BuildingData in buildings:
		keys[_chunk_of(b)] = true
	for k: Vector2i in keys:
		_rebuild(k)


func import_osm(features: Array[MapFeature]) -> void:
	var list: Array[BuildingData] = []
	for f: MapFeature in features:
		if f.kind == MapFeature.Kind.BUILDING and f.points.size() >= 3:
			var b: BuildingData = BuildingData.new()
			b.footprint = f.points
			b.height = f.height
			b.osm_id = f.osm_id
			b.name = f.name
			list.append(b)
	load_buildings(list)


## Bulldoze: removes buildings whose centre lies within `radius`. Returns how many.
func remove_in_circle(center: Vector3, radius: float) -> int:
	var dirty: Dictionary = {}
	var keep: Array[BuildingData] = []
	var removed: int = 0
	for b: BuildingData in buildings:
		if b.centroid().distance_to(Vector2(center.x, center.z)) <= radius:
			dirty[_chunk_of(b)] = true
			removed += 1
		else:
			keep.append(b)
	buildings = keep
	for k: Vector2i in dirty:
		_rebuild(k)
	return removed


## Terrain changed under `rect` (grid cells): re-seat the buildings in the chunks it overlaps.
func on_terrain_changed(rect: Rect2i) -> void:
	var a: Vector3 = modifier.cell_pos(rect.position)
	var b: Vector3 = modifier.cell_pos(rect.end)
	var k0: Vector2i = Vector2i(floori(a.x / CHUNK), floori(a.z / CHUNK))
	var k1: Vector2i = Vector2i(floori(b.x / CHUNK), floori(b.z / CHUNK))
	if (k1 - k0).x > 16:
		return  # a whole-map refresh (load) rebuilds through load_buildings instead
	for kz: int in range(k0.y, k1.y + 1):
		for kx: int in range(k0.x, k1.x + 1):
			if _chunks.has(Vector2i(kx, kz)):
				_rebuild(Vector2i(kx, kz))


func _chunk_of(b: BuildingData) -> Vector2i:
	var c: Vector2 = b.centroid()
	return Vector2i(floori(c.x / CHUNK), floori(c.y / CHUNK))


func _rebuild(key: Vector2i) -> void:
	var st: SurfaceTool = SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var any: bool = false
	for b: BuildingData in buildings:
		if _chunk_of(b) == key:
			any = extrude(st, b, modifier) or any
	if _chunks.has(key):
		_chunks[key].queue_free()
		_chunks.erase(key)
	if not any:
		return
	st.generate_normals()
	var mi: MeshInstance3D = MeshInstance3D.new()
	mi.mesh = st.commit()
	mi.material_override = material()
	add_child(mi)
	_chunks[key] = mi


## Walls and a flat roof for one footprint. Returns false if the footprint cannot be triangulated.
static func extrude(st: SurfaceTool, b: BuildingData, mod: TerrainModifier) -> bool:
	var pts: PackedVector2Array = b.footprint
	if Geometry2D.is_polygon_clockwise(pts):
		pts = pts.duplicate()
		pts.reverse()
	var roof: PackedInt32Array = Geometry2D.triangulate_polygon(pts)
	if roof.is_empty():
		return false
	var lo: float = INF
	var hi: float = -INF
	for p: Vector2 in pts:
		var h: float = mod.height_at(p.x, p.y)
		lo = minf(lo, h)
		hi = maxf(hi, h)
	var y0: float = lo - FOUNDATION
	var y1: float = hi + b.height
	st.set_smooth_group(-1)  # flat: walls and roof keep sharp edges
	var tint: float = 0.82 + 0.16 * fposmod(float(b.osm_id) * 0.618, 1.0)
	st.set_color(Color(tint, tint * 0.98, tint * 0.95))
	var n: int = pts.size()
	for i: int in n:
		var a: Vector2 = pts[i]
		var c: Vector2 = pts[(i + 1) % n]
		var a0: Vector3 = Vector3(a.x, y0, a.y)
		var c0: Vector3 = Vector3(c.x, y0, c.y)
		var a1: Vector3 = Vector3(a.x, y1, a.y)
		var c1: Vector3 = Vector3(c.x, y1, c.y)
		for v: Vector3 in [a0, c0, a1, c0, c1, a1]:
			st.add_vertex(v)
	for i: int in range(0, roof.size(), 3):
		for k: int in [0, 1, 2]:
			var p: Vector2 = pts[roof[i + k]]
			st.add_vertex(Vector3(p.x, y1, p.y))
	return true


static func material() -> StandardMaterial3D:
	if _material == null:
		_material = StandardMaterial3D.new()
		_material.vertex_color_use_as_albedo = true
		_material.albedo_color = Color(0.86, 0.84, 0.8)
		_material.roughness = 0.8
	return _material
