class_name RTSCamera3D
extends Camera3D
## City-builder camera orbiting a target on the ground. Edge scrolling, WASD and middle-drag
## pan; right-drag orbits; the wheel zooms exponentially. All motion eases toward goals, and the
## camera never drops below the terrain.

@export var pan_speed: float = 0.8 ## fraction of the view distance per second
@export var edge_margin_px: float = 12.0
@export var min_distance: float = 15.0
@export var max_distance: float = 2500.0
@export var min_pitch_deg: float = 12.0
@export var max_pitch_deg: float = 88.0
@export var ground_clearance: float = 3.0
@export var smoothing: float = 10.0 ## higher is snappier
@export var zoom_step: float = 1.18

var modifier: TerrainModifier

var _target: Vector3 = Vector3.ZERO
var _yaw: float = 0.0
var _pitch: float = deg_to_rad(50.0)
var _distance: float = 900.0
var _goal_target: Vector3 = Vector3.ZERO
var _goal_yaw: float = 0.0
var _goal_pitch: float = deg_to_rad(50.0)
var _goal_distance: float = 900.0
var _orbiting: bool = false
var _panning: bool = false


func look_from(target: Vector3, distance: float) -> void:
	_target = target
	_goal_target = target
	_distance = distance
	_goal_distance = distance
	_update_transform()


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		var mb: InputEventMouseButton = event
		match mb.button_index:
			MOUSE_BUTTON_WHEEL_UP:
				if mb.pressed and not mb.alt_pressed:
					_goal_distance = maxf(min_distance, _goal_distance / zoom_step)
			MOUSE_BUTTON_WHEEL_DOWN:
				if mb.pressed and not mb.alt_pressed:
					_goal_distance = minf(max_distance, _goal_distance * zoom_step)
			MOUSE_BUTTON_RIGHT:
				_orbiting = mb.pressed
			MOUSE_BUTTON_MIDDLE:
				_panning = mb.pressed
	elif event is InputEventMouseMotion:
		var mm: InputEventMouseMotion = event
		if _orbiting:
			_goal_yaw -= mm.relative.x * 0.006
			_goal_pitch = clampf(_goal_pitch + mm.relative.y * 0.004, deg_to_rad(min_pitch_deg), deg_to_rad(max_pitch_deg))
		if _panning:
			var k: float = _goal_distance * 0.0016
			_goal_target += (-_right() * mm.relative.x - _forward() * mm.relative.y) * k


func _process(delta: float) -> void:
	var move: Vector2 = Vector2.ZERO
	if Input.is_physical_key_pressed(KEY_W): move.y += 1.0
	if Input.is_physical_key_pressed(KEY_S): move.y -= 1.0
	if Input.is_physical_key_pressed(KEY_D): move.x += 1.0
	if Input.is_physical_key_pressed(KEY_A): move.x -= 1.0
	var vp: Viewport = get_viewport()
	var mouse: Vector2 = vp.get_mouse_position()
	var size: Vector2 = vp.get_visible_rect().size
	if get_window().has_focus() and Rect2(Vector2.ZERO, size).has_point(mouse) and not _orbiting and not _panning:
		if mouse.x < edge_margin_px: move.x -= 1.0
		elif mouse.x > size.x - edge_margin_px: move.x += 1.0
		if mouse.y < edge_margin_px: move.y += 1.0
		elif mouse.y > size.y - edge_margin_px: move.y -= 1.0
	if move != Vector2.ZERO:
		_goal_target += (_right() * move.x + _forward() * move.y).normalized() * pan_speed * _goal_distance * delta
	if modifier != null:
		var half: Vector2 = Vector2(modifier.size - Vector2i.ONE) * modifier.spacing * 0.5
		_goal_target.x = clampf(_goal_target.x, -half.x, half.x)
		_goal_target.z = clampf(_goal_target.z, -half.y, half.y)
		_goal_target.y = modifier.height_at(_goal_target.x, _goal_target.z)
	var t: float = 1.0 - exp(-smoothing * delta)
	_target = _target.lerp(_goal_target, t)
	_yaw = lerpf(_yaw, _goal_yaw, t)
	_pitch = lerpf(_pitch, _goal_pitch, t)
	_distance = exp(lerpf(log(_distance), log(_goal_distance), t))  # zoom eases evenly at every scale
	_update_transform()


func _update_transform() -> void:
	var offset: Vector3 = Vector3(sin(_yaw) * cos(_pitch), sin(_pitch), cos(_yaw) * cos(_pitch)) * _distance
	var pos: Vector3 = _target + offset
	if modifier != null:
		pos.y = maxf(pos.y, modifier.height_at(pos.x, pos.z) + ground_clearance)
	global_position = pos
	look_at(_target, Vector3.UP)


func _forward() -> Vector3:
	return Vector3(-sin(_yaw), 0.0, -cos(_yaw))


func _right() -> Vector3:
	return _forward().cross(Vector3.UP)
