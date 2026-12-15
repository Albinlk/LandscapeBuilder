class_name SaveLoadManager
extends RefCounted
## Saves to and loads from a Godot binary resource (.res).

const DEFAULT_PATH: String = "user://realterra_save.res"


static func save(path: String, map_config_path: String, roads: RoadNetworkManager, buildings: BuildingManager,
		terrain: TerrainModifier) -> Error:
	var s: SaveGame = SaveGame.new()
	s.map_config_path = map_config_path
	s.roads = roads.to_data()
	s.buildings = buildings.buildings
	s.terrain_edits = terrain.edits
	return ResourceSaver.save(s, path)


## Restores terrain edits first (roads and buildings sit on them), then roads and buildings.
static func load_into(path: String, map_config_path: String, roads: RoadNetworkManager, buildings: BuildingManager,
		terrain: TerrainModifier) -> Error:
	if not ResourceLoader.exists(path):
		return ERR_FILE_NOT_FOUND
	var s: SaveGame = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE) as SaveGame
	if s == null:
		return ERR_FILE_CORRUPT
	if s.map_config_path != map_config_path:
		push_warning("Save was made on %s, not %s" % [s.map_config_path, map_config_path])
		return ERR_INVALID_DATA
	terrain.apply_edits(s.terrain_edits)
	roads.load_roads(s.roads)
	buildings.load_buildings(s.buildings)
	return OK
