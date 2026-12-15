class_name TerrainEditBuffer
extends Resource
## Player terrain edits as sparse deltas (metres) over the base heightmap, keyed by grid cell.
## The base heightmap on disk is never written; saves store only this buffer.

# shortcut: untyped Dictionary (Vector2i -> float) because typed dictionaries need Godot 4.4;
# switch to Dictionary[Vector2i, float] when the project's minimum moves to 4.4.
@export var deltas: Dictionary = {}

## Deltas smaller than this are treated as "back to base" and dropped, keeping the buffer sparse.
const EPSILON: float = 0.001


func get_delta(cell: Vector2i) -> float:
	return deltas.get(cell, 0.0)


func set_delta(cell: Vector2i, delta: float) -> void:
	if absf(delta) < EPSILON:
		deltas.erase(cell)
	else:
		deltas[cell] = delta


func clear_cell(cell: Vector2i) -> void:
	deltas.erase(cell)


func size() -> int:
	return deltas.size()
