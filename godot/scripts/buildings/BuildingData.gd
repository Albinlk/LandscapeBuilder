class_name BuildingData
extends Resource
## One building instance: its footprint on the local grid and its height. All a save keeps.

@export var footprint: PackedVector2Array = PackedVector2Array()
@export var height: float = 6.0
@export var osm_id: int = 0
@export var name: String = ""


func centroid() -> Vector2:
	var c: Vector2 = Vector2.ZERO
	for p: Vector2 in footprint:
		c += p
	return c / maxf(footprint.size(), 1)
