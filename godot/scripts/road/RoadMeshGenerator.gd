class_name RoadMeshGenerator
extends RefCounted
## Builds road ribbons, junction pads and retaining walls with SurfaceTool.
## Triangles are wound (left, ahead, right) so faces point up in Godot.

const CURB_WIDTH: float = 0.3
const CURB_HEIGHT: float = 0.15
const CAMBER: float = 0.02 ## crown rise per metre of half-width
const LIFT: float = 0.05 ## along the surface normal, above the graded terrain (no Z-fighting)
const WALL_THICKNESS: float = 0.4
const WALL_FOOTING: float = 0.5


## Deck ribbon (surface 0: asphalt) and curbs (surface 1). `centre` holds deck heights,
## `side` unit horizontal vectors to the right, `dist` metres along the road. UV2.x carries the
## carriageway width for the asphalt shader, so roads of any width can share one merged mesh.
static func build_ribbon(centre: PackedVector3Array, side: PackedVector3Array, dist: PackedFloat32Array,
		half_width: float) -> ArrayMesh:
	var n: int = centre.size()
	var normals: PackedVector3Array = _surface_normals(centre, side)
	# Cross-section, left to right: (offset across, height above deck, U).
	var deck: Array[Vector3] = [Vector3(-half_width, 0.0, 0.0), Vector3(0.0, half_width * CAMBER, 0.5), Vector3(half_width, 0.0, 1.0)]
	var curb_l: Array[Vector3] = [Vector3(-half_width - CURB_WIDTH, -0.3, 0.0), Vector3(-half_width - CURB_WIDTH, CURB_HEIGHT, 0.0),
		Vector3(-half_width, CURB_HEIGHT, 0.0), Vector3(-half_width, 0.0, 0.0)]
	var curb_r: Array[Vector3] = [Vector3(half_width, 0.0, 0.0), Vector3(half_width, CURB_HEIGHT, 0.0),
		Vector3(half_width + CURB_WIDTH, CURB_HEIGHT, 0.0), Vector3(half_width + CURB_WIDTH, -0.3, 0.0)]
	var curbs: Array[Vector3] = []
	curbs.append_array(curb_l)
	curbs.append_array(curb_r)
	var mesh: ArrayMesh = ArrayMesh.new()
	for profile: Array[Vector3] in [deck, curbs]:
		var st: SurfaceTool = SurfaceTool.new()
		st.begin(Mesh.PRIMITIVE_TRIANGLES)
		var w: int = profile.size()
		for i: int in n:
			for k: int in w:
				var c: Vector3 = profile[k]
				st.set_uv(Vector2(c.z, dist[i]))
				st.set_uv2(Vector2(half_width * 2.0, 0.0))
				st.set_normal(normals[i])
				st.add_vertex(centre[i] + side[i] * c.x + normals[i] * (c.y + LIFT))
		for i: int in n - 1:
			for k: int in w - 1:
				if profile != deck and k == 3:
					continue  # gap between the two curbs
				_quad(st, i * w + k, (i + 1) * w + k, i * w + k + 1, (i + 1) * w + k + 1)
		if profile != deck:
			st.generate_normals()  # curb faces point every way; smooth per face is enough
		st.commit(mesh)
	return mesh


## Flat junction pad: a disc at `centre` (deck height), drawn just above the ribbons.
static func build_junction(centre: Vector3, radius: float) -> ArrayMesh:
	var st: SurfaceTool = SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var sides: int = 24
	st.set_normal(Vector3.UP)
	st.set_uv(Vector2(0.5, centre.z))
	st.set_uv2(Vector2.ZERO)  # width 0: plain asphalt, no lane lines
	st.add_vertex(centre + Vector3.UP * (LIFT + 0.01))
	for k: int in sides + 1:
		var a: float = TAU * k / sides
		var p: Vector3 = centre + Vector3(cos(a), 0.0, sin(a)) * radius + Vector3.UP * (LIFT + 0.01)
		st.set_normal(Vector3.UP)
		st.set_uv(Vector2(0.5, p.z))
		st.set_uv2(Vector2.ZERO)
		st.add_vertex(p)
	for k: int in sides:
		st.add_index(0)
		st.add_index(k + 1)
		st.add_index(k + 2)
	return st.commit()


## Retaining wall pieces along one side. `top` holds the wall top height per sample, NAN where
## there is no wall. `offset` is signed metres from the centre line (negative = left).
static func build_walls(st: SurfaceTool, centre: PackedVector3Array, side: PackedVector3Array, dist: PackedFloat32Array,
		top: PackedFloat32Array, offset: float) -> void:
	var face: float = -signf(offset)  # wall face looks back towards the road
	for i: int in centre.size() - 1:
		if is_nan(top[i]) or is_nan(top[i + 1]):
			continue
		var a: Vector3 = centre[i] + side[i] * offset
		var b: Vector3 = centre[i + 1] + side[i + 1] * offset
		var back: float = signf(offset) * WALL_THICKNESS
		var a_back: Vector3 = a + side[i] * back
		var b_back: Vector3 = b + side[i + 1] * back
		var a0: Vector3 = Vector3(a.x, centre[i].y - WALL_FOOTING, a.z)
		var b0: Vector3 = Vector3(b.x, centre[i + 1].y - WALL_FOOTING, b.z)
		var a1: Vector3 = Vector3(a.x, top[i], a.z)
		var b1: Vector3 = Vector3(b.x, top[i + 1], b.z)
		var a2: Vector3 = Vector3(a_back.x, top[i], a_back.z)
		var b2: Vector3 = Vector3(b_back.x, top[i + 1], b_back.z)
		var v0: float = dist[i]
		var v1: float = dist[i + 1]
		# Face towards the road, then the coping on top.
		_wall_quad(st, a0, b0, a1, b1, v0, v1, side[i] * face)
		_wall_quad(st, a1, b1, a2, b2, v0, v1, Vector3.UP)


static func _wall_quad(st: SurfaceTool, a0: Vector3, b0: Vector3, a1: Vector3, b1: Vector3, v0: float, v1: float, normal: Vector3) -> void:
	# Pick the winding that makes the face look along `normal` (Godot's front normal for a
	# triangle (a, b, c) is (c - a) x (b - a)).
	var keep: bool = (b0 - a0).cross(a1 - a0).dot(normal) > 0.0
	var tris: PackedVector3Array = PackedVector3Array([a0, a1, b0, b0, a1, b1] if keep else [a0, b0, a1, b0, b1, a1])
	for p: Vector3 in tris:
		st.set_normal(normal)
		st.set_uv(Vector2((v0 if p == a0 or p == a1 else v1) * 0.5, p.y * 0.5))
		st.add_vertex(p)


static func _quad(st: SurfaceTool, a_i: int, a_next: int, b_i: int, b_next: int) -> void:
	for idx: int in [a_i, a_next, b_i, b_i, a_next, b_next]:
		st.add_index(idx)


static func _surface_normals(centre: PackedVector3Array, side: PackedVector3Array) -> PackedVector3Array:
	var out: PackedVector3Array = PackedVector3Array()
	var n: int = centre.size()
	out.resize(n)
	for i: int in n:
		var t: Vector3 = (centre[mini(i + 1, n - 1)] - centre[maxi(i - 1, 0)]).normalized()
		var up: Vector3 = side[i].cross(t).normalized()
		out[i] = up if up.y > 0.0 else -up
	return out
