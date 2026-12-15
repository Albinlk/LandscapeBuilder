class_name ToolManager
extends Node3D
## Tool state machine.
##   0 Inspect   navigate; the status line shows the ground height under the cursor
##   1 Road      left-click places control points (snapped to the ground) with a live preview,
##               coloured by grade, with walls shown; Enter or double-click commits, right-click cancels
##   2 Bulldoze  drag: heights revert to the pristine base, roads and buildings in the brush go
##   3 Level     drag: raise, lower or flatten (R, L, F); [ ] radius, - = opacity

signal mode_changed(mode: Mode)
signal status_changed(text: String)

enum Mode { INSPECT, ROAD, BULLDOZE, LEVEL }

var camera: Camera3D
var modifier: TerrainModifier
var roads: RoadNetworkManager
var buildings: BuildingManager

var mode: Mode = Mode.INSPECT
var brush_mode: TerrainBrush.Mode = TerrainBrush.Mode.RAISE
var radius: float = 12.0
var opacity: float = 0.6
var road_class: String = "residential"

var _hit: Vector3 = Vector3.INF
var _points: PackedVector3Array = PackedVector3Array()
var _preview: RoadSegment
var _preview_for: PackedVector3Array = PackedVector3Array()
var _stroking: bool = false
var _flatten_height: float = 0.0
var _right_down_at: Vector2 = Vector2.ZERO
var _cursor: MeshInstance3D


func _ready() -> void:
	_cursor = MeshInstance3D.new()
	var ring: TorusMesh = TorusMesh.new()
	ring.inner_radius = 0.96
	ring.outer_radius = 1.0
	ring.rings = 48
	_cursor.mesh = ring
	var m: StandardMaterial3D = StandardMaterial3D.new()
	m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	m.albedo_color = Color(1.0, 0.85, 0.2)
	m.no_depth_test = true
	_cursor.material_override = m
	add_child(_cursor)
	set_mode(Mode.INSPECT)


func set_mode(m: Mode) -> void:
	_cancel_road()
	_stroking = false
	mode = m
	mode_changed.emit(m)
	_status()


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo:
		var key: Key = (event as InputEventKey).physical_keycode
		match key:
			KEY_0, KEY_1, KEY_2, KEY_3: set_mode((int(key) - int(KEY_0)) as Mode)
			KEY_R: brush_mode = TerrainBrush.Mode.RAISE
			KEY_L: brush_mode = TerrainBrush.Mode.LOWER
			KEY_F: brush_mode = TerrainBrush.Mode.FLATTEN
			KEY_BRACKETLEFT: radius = maxf(2.0, radius / 1.25)
			KEY_BRACKETRIGHT: radius = minf(200.0, radius * 1.25)
			KEY_MINUS: opacity = maxf(0.05, opacity - 0.1)
			KEY_EQUAL: opacity = minf(1.0, opacity + 0.1)
			KEY_ENTER, KEY_KP_ENTER: _commit_road()
			KEY_ESCAPE: _cancel_road()
		_status()
	elif event is InputEventMouseButton:
		var mb: InputEventMouseButton = event
		if mb.button_index == MOUSE_BUTTON_LEFT:
			if mb.pressed and _hit != Vector3.INF:
				match mode:
					Mode.ROAD:
						if mb.double_click:
							_commit_road()
						elif _points.is_empty() or _points[_points.size() - 1].distance_to(_hit) > 1.0:
							_points.append(_hit)
					Mode.BULLDOZE, Mode.LEVEL:
						_stroking = true
						_flatten_height = _hit.y
			elif not mb.pressed:
				_stroking = false
			_status()
		elif mb.button_index == MOUSE_BUTTON_RIGHT and mode == Mode.ROAD:
			# A right click cancels; a right drag (orbit) does not.
			if mb.pressed:
				_right_down_at = mb.position
			elif mb.position.distance_to(_right_down_at) < 5.0:
				_cancel_road()
				_status()


func _physics_process(_delta: float) -> void:
	if camera == null:
		return
	var mouse: Vector2 = get_viewport().get_mouse_position()
	var from: Vector3 = camera.project_ray_origin(mouse)
	var query: PhysicsRayQueryParameters3D = PhysicsRayQueryParameters3D.create(
		from, from + camera.project_ray_normal(mouse) * 10000.0, TerrainModifier.TERRAIN_LAYER)
	var hit: Dictionary = get_world_3d().direct_space_state.intersect_ray(query)
	_hit = hit.position if not hit.is_empty() else Vector3.INF


func _process(delta: float) -> void:
	var brush: bool = mode == Mode.BULLDOZE or mode == Mode.LEVEL
	_cursor.visible = brush and _hit != Vector3.INF
	if _cursor.visible:
		_cursor.global_position = _hit + Vector3.UP * 0.3
		_cursor.scale = Vector3(radius, 1.0, radius)
	if _stroking and _hit != Vector3.INF:
		if mode == Mode.LEVEL:
			TerrainBrush.apply(modifier, _hit, radius, opacity, brush_mode, delta, _flatten_height)
		elif mode == Mode.BULLDOZE:
			TerrainBrush.revert(modifier, _hit, radius)
			var r: int = roads.remove_in_circle(_hit, radius)
			var b: int = buildings.remove_in_circle(_hit, radius)
			if r + b > 0:
				status_changed.emit("Removed %d road(s), %d building(s)" % [r, b])
	if mode == Mode.ROAD:
		_update_preview()
	elif mode == Mode.INSPECT and _hit != Vector3.INF and Engine.get_process_frames() % 10 == 0:
		_status()


func _update_preview() -> void:
	var pts: PackedVector3Array = _points.duplicate()
	if _hit != Vector3.INF and not pts.is_empty():
		pts.append(_hit)
	if pts == _preview_for:
		return
	_preview_for = pts
	if _preview != null:
		_preview.queue_free()
		_preview = null
	if pts.size() < 2 or pts[pts.size() - 1].distance_to(pts[pts.size() - 2]) < 1.0:
		return
	_preview = RoadSegment.new()
	_preview.setup(_road_data(pts))
	add_child(_preview)
	_preview.sample(modifier)
	_preview.find_walls(modifier)
	_preview.rebuild_mesh()
	var tint: StandardMaterial3D = StandardMaterial3D.new()
	tint.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	tint.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	tint.albedo_color = _grade_colour(_preview.max_grade)
	for child: Node in _preview.get_children():
		(child as MeshInstance3D).material_override = tint
	_status()


func _commit_road() -> void:
	if _points.size() >= 2:
		var seg: RoadSegment = roads.add_road(_road_data(_points))
		status_changed.emit("Road built: %d m, steepest grade %.1f%%, %d m of retaining wall" % [
			roundi(seg.length()), seg.max_grade * 100.0, roundi(seg.wall_count * RoadSegment.SAMPLE_STEP)])
	_cancel_road()


func _cancel_road() -> void:
	_points.clear()
	_preview_for.clear()
	if _preview != null:
		_preview.queue_free()
		_preview = null


func _road_data(pts: PackedVector3Array) -> RoadData:
	var d: RoadData = RoadData.new()
	d.points = pts.duplicate()  # packed arrays are shared by reference; the tool clears its own
	d.road_class = road_class
	d.half_width = RoadData.half_width_for(road_class)
	return d


static func _grade_colour(grade: float) -> Color:
	if grade > RoadSegment.MAX_GRADE:
		return Color(0.9, 0.2, 0.15, 0.7)
	if grade > RoadSegment.WARN_GRADE:
		return Color(0.95, 0.7, 0.1, 0.7)
	return Color(0.2, 0.75, 0.35, 0.7)


func _status() -> void:
	var t: String = ""
	match mode:
		Mode.INSPECT:
			t = "Inspect: WASD / edges / middle-drag pan, right-drag orbit, wheel zoom"
			if _hit != Vector3.INF:
				t += "   ground %.1f m at (%.0f, %.0f)" % [_hit.y, _hit.x, _hit.z]
		Mode.ROAD:
			t = "Road: click to place points, Enter or double-click to build, right-click to cancel"
			if _preview != null:
				var g: float = _preview.max_grade * 100.0
				t += "   grade %.1f%%%s" % [g, "  TOO STEEP" if g > RoadSegment.MAX_GRADE * 100.0 else ("  steep" if g > RoadSegment.WARN_GRADE * 100.0 else "")]
				if _preview.wall_count > 0:
					t += "   walls ~%d m" % roundi(_preview.wall_count * RoadSegment.SAMPLE_STEP)
		Mode.BULLDOZE:
			t = "Bulldoze: drag to restore the ground and remove roads and buildings   radius %d m" % roundi(radius)
		Mode.LEVEL:
			t = "Level (%s): drag   radius %d m [ ]   opacity %d%% - =   R raise, L lower, F flatten" % [
				["raise", "lower", "flatten"][brush_mode], roundi(radius), roundi(opacity * 100.0)]
	status_changed.emit(t)
