class_name SaveGame
extends Resource
## Everything a save holds: road control points, building instances and the sparse terrain
## deltas. Meshes, collision and the base heightmap are rebuilt from the map on load.

@export var map_config_path: String = ""
@export var roads: Array[RoadData] = []
@export var buildings: Array[BuildingData] = []
@export var terrain_edits: TerrainEditBuffer = TerrainEditBuffer.new()
