class_name RoadSegment
extends Path3D
## One road: a Curve3D through its control points, graded into the terrain (cut and fill) and
## meshed as a cambered ribbon with curbs, with retaining walls where a cut would exceed 45°.

const SAMPLE_STEP: float = 1.75 ## metres between samples along the curve
const FALLOFF: float = 6.0 ## metres from the shoulder edge back to natural ground
const WALL_SLOPE_DEG: float = 45.0
const WALL_PARAPET: float = 0.3
const SMOOTH_SAMPLES: int = 6 ## deck profile smoothing, ± samples (about ± 10 m)
const PIN_BLEND: float = 15.0 ## metres over which an end pinned to a junction height blends in
const WARN_GRADE: float = 0.08
const MAX_GRADE: float = 0.12

static var _deck_material: ShaderMaterial
static var _curb_material: StandardMaterial3D
static var _wall_material: StandardMaterial3D

var data: RoadData
## Metres of ribbon left off at each end, where a junction pad takes over.
var trim_start: float = 0.0
var trim_end: float = 0.0
## Deck heights the ends must meet (a junction's height); NAN = free.
var pin_start: float = NAN
var pin_end: float = NAN
## Steepest deck grade (rise over run) along the road after sampling.
var max_grade: float = 0.0
var wall_count: int = 0

var centre: PackedVector3Array = PackedVector3Array() ## deck centre per sample
var side: PackedVector3Array = PackedVector3Array() ## unit horizontal vector to the right
var dist: PackedFloat32Array = PackedFloat32Array() ## metres along the road
var wall_left: PackedFloat32Array = PackedFloat32Array() ## wall top height, NAN = no wall
var wall_right: PackedFloat32Array = PackedFloat32Array()

var _deck: MeshInstance3D
var _walls: MeshInstance3D


func setup(road: RoadData) -> void:
	data = road
	curve = Curve3D.new()
	curve.bake_interval = SAMPLE_STEP
	var p: PackedVector3Array = road.points
	for i: int in p.size():
		# Catmull-Rom handles: the curve passes through every control point smoothly.
		var t: Vector3 = (p[mini(i + 1, p.size() - 1)] - p[maxi(i - 1, 0)]) / 6.0
		curve.add_point(p[i], -t, t)


func length() -> float:
	return curve.get_baked_length()


## Samples the curve every SAMPLE_STEP metres and works out the deck profile: the natural
## centre-line heights, smoothed along the road and pinned at the ends.
func sample(mod: TerrainModifier) -> void:
	var total: float = length()
	var n: int = maxi(2, ceili(total / SAMPLE_STEP) + 1)
	centre.resize(n)
	side.resize(n)
	dist.resize(n)
	var natural: PackedFloat32Array = PackedFloat32Array()
	natural.resize(n)
	for i: int in n:
		var off: float = total * i / (n - 1)
		var p: Vector3 = curve.sample_baked(off, true)
		var t: Vector3 = curve.sample_baked(minf(off + 0.5, total), true) - curve.sample_baked(maxf(off - 0.5, 0.0), true)
		t.y = 0.0
		t = t.normalized() if t.length() > 1e-4 else Vector3.FORWARD
		centre[i] = p
		side[i] = Vector3(-t.z, 0.0, t.x)
		dist[i] = off
		natural[i] = mod.height_at(p.x, p.z)
	max_grade = 0.0
	for i: int in n:
		var sum: float = 0.0
		var k0: int = maxi(0, i - SMOOTH_SAMPLES)
		var k1: int = mini(n - 1, i + SMOOTH_SAMPLES)
		for k: int in range(k0, k1 + 1):
			sum += natural[k]
		var h: float = sum / (k1 - k0 + 1)
		if not is_nan(pin_start):
			h = lerpf(pin_start, h, smoothstep(0.0, PIN_BLEND, dist[i]))
		if not is_nan(pin_end):
			h = lerpf(pin_end, h, smoothstep(0.0, PIN_BLEND, total - dist[i]))
		centre[i].y = h
		if i > 0:
			max_grade = maxf(max_grade, absf(h - centre[i - 1].y) / maxf(dist[i] - dist[i - 1], 0.01))


## Cut and fill: inside RoadHalfWidth + ShoulderWidth the ground is set to the deck; beyond it,
## it blends back to natural ground over FALLOFF with a cubic Hermite (smoothstep). Where that
## blend would be a cut steeper than 45°, the ground is left natural behind a retaining wall.
func grade(mod: TerrainModifier) -> void:
	sample(mod)
	find_walls(mod)
	var n: int = centre.size()
	var half: float = data.half_width + RoadMeshGenerator.CURB_WIDTH + data.shoulder_width
	var reach: float = half + FALLOFF
	# Sub-steps between samples so no cell is skipped on the outside of bends.
	var step: float = mod.spacing * 0.7
	var sub: int = ceili(SAMPLE_STEP / step)
	var natural: Dictionary = {} # Vector2i -> height before this road
	var best: Dictionary = {} # Vector2i -> Vector2(metres from centre line, new height)
	for i: int in n - 1:
		for j: int in sub:
			var f: float = float(j) / sub
			var c: Vector3 = centre[i].lerp(centre[i + 1], f)
			var sv: Vector3 = side[i].lerp(side[i + 1], f).normalized()
			for s: int in [-1, 1]:
				var walled: bool = not is_nan(wall_left[i] if s < 0 else wall_right[i])
				var d: float = 0.0
				while d <= reach:
					if walled and d > half:
						break
					var cell: Vector2i = mod.cell_of(c + sv * (s * d))
					d += step
					# The cell's own distance from the centre line, not the probe's, so slopes stay smooth.
					var cp: Vector3 = mod.cell_pos(cell)
					var dc: float = absf((cp - c).dot(sv))
					if walled and dc > half:
						continue
					if not natural.has(cell):
						natural[cell] = mod.height_cell(cell)
					var h: float = c.y if dc <= half else lerpf(c.y, natural[cell], smoothstep(0.0, 1.0, (dc - half) / FALLOFF))
					var prev: Variant = best.get(cell)
					if prev == null or dc < (prev as Vector2).x:
						best[cell] = Vector2(dc, h)
	for cell: Vector2i in best:
		mod.set_cell(cell, (best[cell] as Vector2).y)
	mod.commit()


## Where the cut from the deck up to natural ground, over FALLOFF, would be steeper than 45°,
## flags a vertical cut: a retaining wall at the shoulder edge, topped just above the ground.
## Reads the terrain only, so the road-drawing preview can show walls before anything changes.
func find_walls(mod: TerrainModifier) -> void:
	var n: int = centre.size()
	var half: float = data.half_width + RoadMeshGenerator.CURB_WIDTH + data.shoulder_width
	var reach: float = half + FALLOFF
	wall_left.resize(n)
	wall_right.resize(n)
	wall_left.fill(NAN)
	wall_right.fill(NAN)
	wall_count = 0
	for i: int in n:
		for s: int in [-1, 1]:
			var out_p: Vector3 = centre[i] + side[i] * (s * reach)
			var cut: float = mod.height_at(out_p.x, out_p.z) - centre[i].y
			if cut > 0.0 and rad_to_deg(atan(cut / FALLOFF)) > WALL_SLOPE_DEG:
				var edge: Vector3 = centre[i] + side[i] * (s * (half + 0.5))
				var top: float = maxf(mod.height_at(edge.x, edge.z), centre[i].y) + WALL_PARAPET
				if s < 0:
					wall_left[i] = top
				else:
					wall_right[i] = top
				wall_count += 1


## [ribbon, walls] for the current samples and trims: the ribbon has surface 0 asphalt and
## surface 1 curbs; either entry is null when there is nothing to draw. The network merges these
## per chunk instead of giving each road its own draw calls.
func build_meshes() -> Array[ArrayMesh]:
	var i0: int = 0
	var i1: int = centre.size() - 1
	while i0 < i1 and dist[i0] < trim_start:
		i0 += 1
	while i1 > i0 and dist[i1] > length() - trim_end:
		i1 -= 1
	var ribbon: ArrayMesh = null
	if i1 - i0 >= 1:
		ribbon = RoadMeshGenerator.build_ribbon(centre.slice(i0, i1 + 1), side.slice(i0, i1 + 1), dist.slice(i0, i1 + 1), data.half_width)
	var walls: ArrayMesh = null
	if wall_count > 0:
		var st: SurfaceTool = SurfaceTool.new()
		st.begin(Mesh.PRIMITIVE_TRIANGLES)
		var half: float = data.half_width + RoadMeshGenerator.CURB_WIDTH + data.shoulder_width
		RoadMeshGenerator.build_walls(st, centre, side, dist, wall_left, -half)
		RoadMeshGenerator.build_walls(st, centre, side, dist, wall_right, half)
		walls = st.commit()
	return [ribbon, walls]


## Gives this road its own mesh children. Only the road-drawing preview uses this.
func rebuild_mesh() -> void:
	if _deck == null:
		_deck = MeshInstance3D.new()
		_deck.name = "Deck"
		add_child(_deck)
		_walls = MeshInstance3D.new()
		_walls.name = "Walls"
		add_child(_walls)
	var parts: Array[ArrayMesh] = build_meshes()
	_deck.mesh = parts[0]
	_walls.mesh = parts[1]


## True if any sample lies within `radius` of `p` (on the ground plane).
func touches(p: Vector3, radius: float) -> bool:
	for c: Vector3 in centre:
		if Vector2(c.x - p.x, c.z - p.z).length() <= radius:
			return true
	return false


static func deck_material() -> ShaderMaterial:
	if _deck_material == null:
		_deck_material = ShaderMaterial.new()
		_deck_material.shader = load("res://shaders/road_asphalt.gdshader")
	return _deck_material


static func curb_material() -> StandardMaterial3D:
	if _curb_material == null:
		_curb_material = StandardMaterial3D.new()
		_curb_material.albedo_color = Color(0.72, 0.71, 0.68)
		_curb_material.roughness = 0.85
	return _curb_material


static func wall_material() -> StandardMaterial3D:
	if _wall_material == null:
		_wall_material = StandardMaterial3D.new()
		_wall_material.albedo_color = Color(0.62, 0.6, 0.56)
		_wall_material.roughness = 0.9
		_wall_material.uv1_triplanar = true
		_wall_material.uv1_scale = Vector3.ONE * 0.5
	return _wall_material
