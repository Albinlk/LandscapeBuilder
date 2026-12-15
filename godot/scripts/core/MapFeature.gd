class_name MapFeature
extends Resource
## One vector feature already projected to local metres (x, z).

enum Kind { ROAD, BUILDING }

@export var kind: Kind = Kind.ROAD
@export var osm_id: int = 0
@export var points: PackedVector2Array = PackedVector2Array()
## Road class from OSM `highway` (e.g. "residential"); building height in metres.
@export var road_class: String = ""
@export var height: float = 0.0
@export var name: String = ""
