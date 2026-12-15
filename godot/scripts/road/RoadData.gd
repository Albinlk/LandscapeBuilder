class_name RoadData
extends Resource
## What a road is, independent of its meshes: the spline control points and cross-section.
## This is all a save keeps for a road.

@export var points: PackedVector3Array = PackedVector3Array()
@export var half_width: float = 3.5
@export var shoulder_width: float = 1.5
@export var road_class: String = "residential"
@export var osm_id: int = 0


## Carriageway half-width in metres by OSM `highway` class.
static func half_width_for(road_class: String) -> float:
	match road_class.trim_suffix("_link"):
		"motorway", "trunk": return 7.0
		"primary": return 5.5
		"secondary": return 4.5
		"tertiary": return 4.0
		"service", "living_street": return 2.5
	return 3.5
