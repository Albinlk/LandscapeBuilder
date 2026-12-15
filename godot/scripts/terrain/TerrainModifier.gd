class_name TerrainModifier
extends Node
## Runtime height sampling and modification. Keeps three layers of heights:
##   base     the DEM as loaded (plus imported OSM road beds); never written to disk
##   edits    sparse player deltas over base (TerrainEditBuffer), the only thing saved
##   current  base + edits, what Terrain3D draws and the collision chunks hold
## Writes mark a dirty rectangle; commit() pushes only that rectangle to Terrain3D (only its
## regions regenerate) and rebuilds only the collision chunks it overlaps.

signal changed(rect: Rect2i)

## Physics layer the terrain collision lives on; tools raycast against this mask.
const TERRAIN_LAYER: int = 1
## Collision chunk size in cells.
const CHUNK: int = 64

@export var terrain: Terrain3D

var size: Vector2i = Vector2i.ZERO
var spacing: float = 1.0
## World X/Z of cell (0, 0); the grid is centred on the datum.
var origin: Vector2 = Vector2.ZERO
var base: PackedFloat32Array = PackedFloat32Array()
var current: PackedFloat32Array = PackedFloat32Array()
var edits: TerrainEditBuffer = TerrainEditBuffer.new()
## While true, writes go into the session base (used for OSM road beds on import), not edits.
var baking: bool = false

var _dirty: Rect2i = Rect2i()
var _has_dirty: bool = false
var _body: StaticBody3D
var _chunks: Array[CollisionShape3D] = []
var _chunk_count: Vector2i = Vector2i.ZERO


## Takes the DEM heights (FORMAT_RF, metres). Call publish() once the base is final.
func setup(heights: Image, cell_spacing: float) -> void:
	size = heights.get_size()
	spacing = cell_spacing
	origin = -Vector2(size - Vector2i.ONE) * spacing * 0.5
	base = heights.get_data().to_float32_array()
	current = base.duplicate()
	edits = TerrainEditBuffer.new()
	_has_dirty = false


## The session base (DEM plus imported road beds) as a FORMAT_RF image, for caching.
func base_image() -> Image:
	return Image.create_from_data(size.x, size.y, false, Image.FORMAT_RF, base.to_byte_array())


## Sends all current heights to Terrain3D and builds every collision chunk. Used on load only;
## edits go through commit().
func publish() -> void:
	if terrain != null:
		terrain.vertex_spacing = spacing
		terrain.collision_mode = 0  # Terrain3DCollision.DISABLED: chunks below are rebuilt per edit
		var img: Image = Image.create_from_data(size.x, size.y, false, Image.FORMAT_RF, current.to_byte_array())
		terrain.data.import_images([img, null, null], Vector3(origin.x, 0.0, origin.y), 0.0, 1.0)
		terrain.data.calc_height_range(true)
	_build_collision()
	_has_dirty = false
	changed.emit(Rect2i(Vector2i.ZERO, size))


# --- coordinates ---------------------------------------------------------------------------

func cell_of(p: Vector3) -> Vector2i:
	return Vector2i(roundi((p.x - origin.x) / spacing), roundi((p.z - origin.y) / spacing))


func cell_pos(c: Vector2i) -> Vector3:
	return Vector3(origin.x + c.x * spacing, height_cell(c), origin.y + c.y * spacing)


func in_bounds(c: Vector2i) -> bool:
	return c.x >= 0 and c.y >= 0 and c.x < size.x and c.y < size.y


# --- reads -------------------------------------------------------------------------------

func height_cell(c: Vector2i) -> float:
	var cc: Vector2i = c.clamp(Vector2i.ZERO, size - Vector2i.ONE)
	return current[cc.y * size.x + cc.x]


func base_cell(c: Vector2i) -> float:
	var cc: Vector2i = c.clamp(Vector2i.ZERO, size - Vector2i.ONE)
	return base[cc.y * size.x + cc.x]


## Bilinear height of the current surface at world X/Z (clamped at the map edge).
func height_at(x: float, z: float) -> float:
	var gx: float = clampf((x - origin.x) / spacing, 0.0, size.x - 1.001)
	var gz: float = clampf((z - origin.y) / spacing, 0.0, size.y - 1.001)
	var ix: int = int(gx)
	var iz: int = int(gz)
	var fx: float = gx - ix
	var fz: float = gz - iz
	var i: int = iz * size.x + ix
	var top: float = lerpf(current[i], current[i + 1], fx)
	var bottom: float = lerpf(current[i + size.x], current[i + size.x + 1], fx)
	return lerpf(top, bottom, fz)


# --- writes ------------------------------------------------------------------------------

func set_cell(c: Vector2i, h: float) -> void:
	if not in_bounds(c):
		return
	var i: int = c.y * size.x + c.x
	current[i] = h
	if baking:
		base[i] = h
	else:
		edits.set_delta(c, h - base[i])
	_mark(c)


## Back to the pristine base height (Bulldoze).
func revert_cell(c: Vector2i) -> void:
	if not in_bounds(c):
		return
	var i: int = c.y * size.x + c.x
	if current[i] == base[i]:
		return
	current[i] = base[i]
	edits.clear_cell(c)
	_mark(c)


## Replaces all player edits (Load). Cells edited before but not in `buffer` return to base.
func apply_edits(buffer: TerrainEditBuffer) -> void:
	current = base.duplicate()
	edits = TerrainEditBuffer.new()
	for cell: Vector2i in buffer.deltas:
		if in_bounds(cell):
			current[cell.y * size.x + cell.x] = base[cell.y * size.x + cell.x] + float(buffer.deltas[cell])
			edits.set_delta(cell, buffer.deltas[cell])
	publish()


## Pushes the dirty rectangle to Terrain3D and rebuilds the collision chunks it touches.
func commit() -> void:
	if not _has_dirty:
		return
	var rect: Rect2i = _dirty
	_has_dirty = false
	if baking:
		return  # the base is still being built; publish() sends it all at once
	if terrain != null and terrain.data != null:
		var data: Terrain3DData = terrain.data
		var regions: Dictionary = {}
		for z: int in range(rect.position.y, rect.end.y):
			for x: int in range(rect.position.x, rect.end.x):
				var p: Vector3 = Vector3(origin.x + x * spacing, 0.0, origin.y + z * spacing)
				data.set_height(p, current[z * size.x + x])
				regions[data.get_region_location(p)] = true
		for loc: Vector2i in regions:
			var region: Terrain3DRegion = data.get_region(loc)
			if region != null:
				region.set_edited(true)
		data.update_maps(Terrain3DRegion.TYPE_HEIGHT, false, false)
		for loc: Vector2i in regions:
			var region: Terrain3DRegion = data.get_region(loc)
			if region != null:
				region.calc_height_range()
				region.set_edited(false)
		data.calc_height_range(false)
	var c0: Vector2i = (rect.position - Vector2i.ONE) / CHUNK
	var c1: Vector2i = (rect.end + Vector2i.ONE) / CHUNK
	for cz: int in range(maxi(c0.y, 0), mini(c1.y, _chunk_count.y - 1) + 1):
		for cx: int in range(maxi(c0.x, 0), mini(c1.x, _chunk_count.x - 1) + 1):
			_fill_chunk(Vector2i(cx, cz))
	changed.emit(rect)


func _mark(c: Vector2i) -> void:
	var r: Rect2i = Rect2i(c, Vector2i.ONE)
	_dirty = _dirty.merge(r) if _has_dirty else r
	_has_dirty = true


# --- collision ---------------------------------------------------------------------------

func _build_collision() -> void:
	if _body == null:
		_body = StaticBody3D.new()
		_body.name = "TerrainCollision"
		_body.collision_layer = TERRAIN_LAYER
		_body.collision_mask = 0
		add_child(_body)
	for s: CollisionShape3D in _chunks:
		s.queue_free()
	_chunks.clear()
	_chunk_count = Vector2i(ceili(float(size.x - 1) / CHUNK), ceili(float(size.y - 1) / CHUNK))
	for cz: int in _chunk_count.y:
		for cx: int in _chunk_count.x:
			var s: CollisionShape3D = CollisionShape3D.new()
			s.shape = HeightMapShape3D.new()
			s.scale = Vector3.ONE * spacing  # uniform scale; heights are divided by spacing to match
			_body.add_child(s)
			_chunks.append(s)
			_fill_chunk(Vector2i(cx, cz))


func _fill_chunk(chunk: Vector2i) -> void:
	var c0: Vector2i = chunk * CHUNK
	var c1: Vector2i = (c0 + Vector2i.ONE * CHUNK).min(size - Vector2i.ONE)
	var w: int = c1.x - c0.x + 1
	var d: int = c1.y - c0.y + 1
	var map: PackedFloat32Array = PackedFloat32Array()
	map.resize(w * d)
	for z: int in d:
		var row: int = (c0.y + z) * size.x + c0.x
		for x: int in w:
			map[z * w + x] = current[row + x] / spacing
	var s: CollisionShape3D = _chunks[chunk.y * _chunk_count.x + chunk.x]
	var shape: HeightMapShape3D = s.shape
	shape.map_width = w
	shape.map_depth = d
	shape.map_data = map
	s.position = Vector3(origin.x + (c0.x + c1.x) * 0.5 * spacing, 0.0, origin.y + (c0.y + c1.y) * 0.5 * spacing)
