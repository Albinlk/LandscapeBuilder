class_name RoadNetworkManager
extends Node3D
## The road graph: segments meet at nodes (shared end points). A node where three or more ends
## meet becomes a junction (two ends just continue the road): a flat pad at one height, with the ribbons trimmed back to it and
## every incident deck pinned to that height. New roads snap to nearby nodes, or split an
## existing road where they land on it. Meshes are merged per CHUNK-metre square (asphalt and
## pads, curbs, walls: three draw calls a chunk); a change rebuilds only the chunks it touches.

signal roads_changed

const SNAP: float = 6.0 ## metres within which a new end snaps to a node or a road
const JUNCTION_MARGIN: float = 1.0
const CHUNK: float = 256.0

var modifier: TerrainModifier
var segments: Array[RoadSegment] = []

## Node key -> deck height, kept so later roads meet existing junctions level.
var _node_height: Dictionary = {}
## Node key -> [centre, radius] of each junction pad.
var _pads: Dictionary = {}
var _chunk_mesh: Dictionary = {} # Vector2i -> MeshInstance3D
var _dirty: Dictionary = {} # chunk keys to rebuild
var _meshes: Node3D


func _ready() -> void:
	_meshes = Node3D.new()
	_meshes.name = "Meshes"
	add_child(_meshes)


func junction_count() -> int:
	return _pads.size()


static func chunk_of(p: Vector3) -> Vector2i:
	return Vector2i(floori(p.x / CHUNK), floori(p.z / CHUNK))


static func node_key(p: Vector3) -> Vector2i:
	return Vector2i(roundi(p.x * 2.0), roundi(p.z * 2.0))


## Adds a player road: snaps its ends, grades the terrain, meshes it.
func add_road(road: RoadData) -> RoadSegment:
	for end: int in [0, road.points.size() - 1]:
		road.points[end] = _snap(road.points[end])
	var seg: RoadSegment = _make(road)
	seg.grade(modifier)
	_record_ends(seg)
	_refresh_junctions(true)
	roads_changed.emit()
	return seg


## Imported OSM roads: ways are split where they share a vertex so every junction is a node,
## then graded with modifier.baking on, so their beds become part of the session base. With
## `grade` false (the base already holds the beds, from the cache) they are only sampled.
func import_osm(features: Array[MapFeature], grade: bool = true) -> void:
	var seen: Dictionary = {}
	for f: MapFeature in features:
		if f.kind == MapFeature.Kind.ROAD:
			for p: Vector2 in f.points:
				var k: Vector2i = node_key(Vector3(p.x, 0.0, p.y))
				seen[k] = int(seen.get(k, 0)) + 1
	for f: MapFeature in features:
		if f.kind != MapFeature.Kind.ROAD:
			continue
		var piece: PackedVector3Array = PackedVector3Array()
		for i: int in f.points.size():
			var p: Vector3 = Vector3(f.points[i].x, 0.0, f.points[i].y)
			piece.append(p)
			var shared: bool = int(seen[node_key(p)]) > 1
			if piece.size() >= 2 and (shared or i == f.points.size() - 1):
				var road: RoadData = RoadData.new()
				road.points = piece
				road.road_class = f.road_class
				road.half_width = RoadData.half_width_for(f.road_class)
				road.osm_id = f.osm_id
				var seg: RoadSegment = _make(road)
				if grade:
					seg.grade(modifier)
				else:
					seg.sample(modifier)
					seg.find_walls(modifier)
				_record_ends(seg)
				piece = PackedVector3Array([p])
	_refresh_junctions(grade)
	roads_changed.emit()


## Roads from a save: the terrain edits already hold their grading, so they are only sampled.
func load_roads(roads: Array[RoadData]) -> void:
	clear()
	for road: RoadData in roads:
		var seg: RoadSegment = _make(road)
		seg.sample(modifier)
		seg.find_walls(modifier)
		_record_ends(seg)
	_refresh_junctions()
	roads_changed.emit()


func clear() -> void:
	for seg: RoadSegment in segments:
		seg.queue_free()
	segments.clear()
	_node_height.clear()
	_pads.clear()
	for mi: MeshInstance3D in _chunk_mesh.values():
		mi.queue_free()
	_chunk_mesh.clear()
	_dirty.clear()


func to_data() -> Array[RoadData]:
	var out: Array[RoadData] = []
	for seg: RoadSegment in segments:
		out.append(seg.data)
	return out


## Bulldoze: removes every road passing within `radius`. Returns how many were removed.
func remove_in_circle(center: Vector3, radius: float) -> int:
	var gone: Array[RoadSegment] = []
	for seg: RoadSegment in segments:
		if seg.touches(center, radius):
			gone.append(seg)
	for seg: RoadSegment in gone:
		_dirty[_seg_chunk(seg)] = true
		segments.erase(seg)
		seg.queue_free()
	if not gone.is_empty():
		_refresh_junctions()
		roads_changed.emit()
	return gone.size()


func _make(road: RoadData) -> RoadSegment:
	var seg: RoadSegment = RoadSegment.new()
	seg.setup(road)
	for end: int in 2:
		var k: Vector2i = node_key(road.points[0 if end == 0 else road.points.size() - 1])
		if _node_height.has(k):
			if end == 0:
				seg.pin_start = _node_height[k]
			else:
				seg.pin_end = _node_height[k]
	add_child(seg)
	segments.append(seg)
	return seg


func _record_ends(seg: RoadSegment) -> void:
	for i: int in [0, seg.centre.size() - 1]:
		var k: Vector2i = node_key(seg.data.points[0 if i == 0 else seg.data.points.size() - 1])
		if not _node_height.has(k):
			_node_height[k] = seg.centre[i].y


## An end within SNAP of a node takes the node's position; one within SNAP of a road's middle
## splits that road there.
func _snap(p: Vector3) -> Vector3:
	var best: Vector3 = p
	var best_d: float = SNAP
	for seg: RoadSegment in segments:
		for q: Vector3 in [seg.data.points[0], seg.data.points[seg.data.points.size() - 1]]:
			var d: float = Vector2(q.x - p.x, q.z - p.z).length()
			if d < best_d:
				best_d = d
				best = q
	if best != p:
		return best
	for seg: RoadSegment in segments:
		var off: float = seg.curve.get_closest_offset(p)
		var q: Vector3 = seg.curve.sample_baked(off, true)
		if Vector2(q.x - p.x, q.z - p.z).length() < SNAP and off > SNAP and off < seg.length() - SNAP:
			_split(seg, off)
			return q
	return p


func _split(seg: RoadSegment, off: float) -> void:
	var at: Vector3 = seg.curve.sample_baked(off, true)
	var a: PackedVector3Array = PackedVector3Array()
	var b: PackedVector3Array = PackedVector3Array([at])
	for p: Vector3 in seg.data.points:
		if seg.curve.get_closest_offset(p) < off:
			a.append(p)
		else:
			b.append(p)
	a.append(at)
	_dirty[_seg_chunk(seg)] = true
	segments.erase(seg)
	seg.queue_free()
	for pts: PackedVector3Array in [a, b]:
		var road: RoadData = seg.data.duplicate()
		road.points = pts
		var part: RoadSegment = _make(road)
		part.sample(modifier)  # already graded as one road
		part.find_walls(modifier)
		_record_ends(part)


## Recounts which ends meet, places the junction pads and re-trims the ribbons around them,
## then rebuilds the chunks whose roads or pads changed. With `grade`, new or changed pads are
## also levelled into the terrain so the ground does not show through them.
func _refresh_junctions(grade: bool = false) -> void:
	var ends: Dictionary = {} # node key -> Array of [segment, is_start]
	for seg: RoadSegment in segments:
		for start: bool in [true, false]:
			var k: Vector2i = node_key(seg.data.points[0] if start else seg.data.points[seg.data.points.size() - 1])
			if not ends.has(k):
				ends[k] = []
			ends[k].append([seg, start])
	var pads: Dictionary = {}
	var trims: Dictionary = {} # segment -> Vector2(start trim, end trim)
	for k: Vector2i in ends:
		var list: Array = ends[k]
		if list.size() < 3:
			continue
		var radius: float = 0.0
		for e: Array in list:
			radius = maxf(radius, (e[0] as RoadSegment).data.half_width + RoadMeshGenerator.CURB_WIDTH + JUNCTION_MARGIN)
		var first: RoadSegment = list[0][0]
		var pos: Vector3 = first.centre[0] if list[0][1] else first.centre[first.centre.size() - 1]
		pos.y = _node_height.get(k, pos.y)
		pads[k] = [pos, radius]
		for e: Array in list:
			var t: Vector2 = trims.get(e[0], Vector2.ZERO)
			if e[1]:
				t.x = radius * 0.8
			else:
				t.y = radius * 0.8
			trims[e[0]] = t
	for k: Vector2i in pads:
		if not _pads.has(k) or _pads[k] != pads[k]:
			_dirty[chunk_of(pads[k][0])] = true
			if grade:
				_level_pad(pads[k][0], pads[k][1])
	if grade:
		modifier.commit()
	for k: Vector2i in _pads:
		if not pads.has(k):
			_dirty[chunk_of(_pads[k][0])] = true
	_pads = pads
	for seg: RoadSegment in segments:
		var t: Vector2 = trims.get(seg, Vector2.ZERO)
		if not seg.has_meta("meshed") or t != Vector2(seg.trim_start, seg.trim_end):
			seg.trim_start = t.x
			seg.trim_end = t.y
			seg.set_meta("meshed", true)
			_dirty[_seg_chunk(seg)] = true
	_rebuild_dirty()


## Ground under a pad at the pad's height, easing back to natural ground over FALLOFF.
func _level_pad(centre: Vector3, radius: float) -> void:
	var reach: float = radius + RoadSegment.FALLOFF
	var c0: Vector2i = modifier.cell_of(centre - Vector3(reach, 0.0, reach))
	var c1: Vector2i = modifier.cell_of(centre + Vector3(reach, 0.0, reach))
	for z: int in range(c0.y, c1.y + 1):
		for x: int in range(c0.x, c1.x + 1):
			var cell: Vector2i = Vector2i(x, z)
			var p: Vector3 = modifier.cell_pos(cell)
			var d: float = Vector2(p.x - centre.x, p.z - centre.z).length()
			if d <= reach and modifier.in_bounds(cell):
				modifier.set_cell(cell, lerpf(centre.y, p.y, smoothstep(radius, reach, d)))


func _seg_chunk(seg: RoadSegment) -> Vector2i:
	return chunk_of(seg.centre[seg.centre.size() / 2])


func _rebuild_dirty() -> void:
	for key: Vector2i in _dirty:
		var deck: SurfaceTool = SurfaceTool.new()
		var curb: SurfaceTool = SurfaceTool.new()
		var wall: SurfaceTool = SurfaceTool.new()
		for st: SurfaceTool in [deck, curb, wall]:
			st.begin(Mesh.PRIMITIVE_TRIANGLES)
		var counts: PackedInt32Array = [0, 0, 0]
		for seg: RoadSegment in segments:
			if _seg_chunk(seg) != key:
				continue
			var parts: Array[ArrayMesh] = seg.build_meshes()
			if parts[0] != null:
				deck.append_from(parts[0], 0, Transform3D.IDENTITY)
				curb.append_from(parts[0], 1, Transform3D.IDENTITY)
				counts[0] += 1
				counts[1] += 1
			if parts[1] != null and parts[1].get_surface_count() > 0:
				wall.append_from(parts[1], 0, Transform3D.IDENTITY)
				counts[2] += 1
		for pad: Array in _pads.values():
			if chunk_of(pad[0]) == key:
				deck.append_from(RoadMeshGenerator.build_junction(pad[0], pad[1]), 0, Transform3D.IDENTITY)
				counts[0] += 1
		if _chunk_mesh.has(key):
			_chunk_mesh[key].queue_free()
			_chunk_mesh.erase(key)
		if counts[0] + counts[2] == 0:
			continue
		var mesh: ArrayMesh = ArrayMesh.new()
		var mats: Array[Material] = [RoadSegment.deck_material(), RoadSegment.curb_material(), RoadSegment.wall_material()]
		for i: int in 3:
			if counts[i] > 0:
				[deck, curb, wall][i].commit(mesh)
				mesh.surface_set_material(mesh.get_surface_count() - 1, mats[i])
		var mi: MeshInstance3D = MeshInstance3D.new()
		mi.mesh = mesh
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF  # flat roads cast nothing worth a shadow pass
		_meshes.add_child(mi)
		_chunk_mesh[key] = mi
	_dirty.clear()
