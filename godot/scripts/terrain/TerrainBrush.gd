class_name TerrainBrush
extends RefCounted
## Manual sculpting: raise, lower and flatten with a smooth round falloff, and the Bulldoze
## revert. All writes go through TerrainModifier, so they land in the edit buffer as deltas.

enum Mode { RAISE, LOWER, FLATTEN }

## Metres per second at the brush centre, full opacity.
const RAISE_RATE: float = 3.0


## One frame of a stroke. `flatten_height` is the height picked when the stroke began.
static func apply(mod: TerrainModifier, center: Vector3, radius: float, opacity: float, mode: Mode,
		dt: float, flatten_height: float) -> void:
	for c: Vector2i in _cells(mod, center, radius):
		var p: Vector3 = mod.cell_pos(c)
		var w: float = (1.0 - smoothstep(0.0, 1.0, Vector2(p.x - center.x, p.z - center.z).length() / radius)) * opacity
		if w <= 0.0:
			continue
		var h: float = p.y
		match mode:
			Mode.RAISE: h += RAISE_RATE * dt * w
			Mode.LOWER: h -= RAISE_RATE * dt * w
			Mode.FLATTEN: h = lerpf(h, flatten_height, minf(1.0, w * dt * 6.0))
		mod.set_cell(c, h)
	mod.commit()


## Bulldoze: every cell in the circle goes back to the pristine base height.
static func revert(mod: TerrainModifier, center: Vector3, radius: float) -> void:
	for c: Vector2i in _cells(mod, center, radius):
		var p: Vector3 = mod.cell_pos(c)
		if Vector2(p.x - center.x, p.z - center.z).length() <= radius:
			mod.revert_cell(c)
	mod.commit()


static func _cells(mod: TerrainModifier, center: Vector3, radius: float) -> Array[Vector2i]:
	var out: Array[Vector2i] = []
	var c0: Vector2i = mod.cell_of(center - Vector3(radius, 0.0, radius)).max(Vector2i.ZERO)
	var c1: Vector2i = mod.cell_of(center + Vector3(radius, 0.0, radius)).min(mod.size - Vector2i.ONE)
	for z: int in range(c0.y, c1.y + 1):
		for x: int in range(c0.x, c1.x + 1):
			out.append(Vector2i(x, z))
	return out
