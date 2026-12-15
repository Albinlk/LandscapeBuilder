class_name RealTerraMain
extends Node3D
## Loads a map and wires the systems together:
##   DEM -> TerrainModifier base -> OSM roads graded into the base -> Terrain3D + collision
##   -> OSM buildings -> camera, tools and HUD.

@export var map_config: MapConfig = preload("res://assets/heightmaps/perdana.tres")
## For integrated GPUs: no SSAO or MSAA, shorter shadows. Also on with `-- --laptop`.
@export var laptop_quality: bool = false

@onready var modifier: TerrainModifier = $Terrain/TerrainModifier
@onready var terrain: Terrain3D = $Terrain/Terrain3D
@onready var roads: RoadNetworkManager = $Roads
@onready var buildings: BuildingManager = $Buildings
@onready var camera: RTSCamera3D = $RTSCamera
@onready var tools: ToolManager = $Tools
@onready var hud: HUD = $HUD


func _ready() -> void:
	if laptop_quality or "--laptop" in OS.get_cmdline_user_args():
		($WorldEnvironment as WorldEnvironment).environment.ssao_enabled = false
		get_viewport().msaa_3d = Viewport.MSAA_DISABLED
		($Sun as DirectionalLight3D).directional_shadow_max_distance = 400.0
	var t0: int = Time.get_ticks_msec()
	var dem: Image = GisImporter.load_dem(map_config)
	if dem == null:
		push_error("Could not load the DEM " + map_config.dem_path)
		return
	var t_dem: int = Time.get_ticks_msec()
	var features: Array[MapFeature] = GisImporter.load_features(map_config)
	terrain.set_camera(camera)
	# Enable first: enabling fills the override with Terrain3D's default code, which ours then replaces.
	terrain.material.shader_override_enabled = true
	terrain.material.shader_override = load("res://shaders/terrain_pbr.gdshader")
	terrain.material.show_checkered = false  # Terrain3D shows a checker debug view when it has no texture assets
	terrain.material.update()
	roads.modifier = modifier
	buildings.modifier = modifier
	# The DEM with the OSM road beds graded in is cached, so only the first launch grades them.
	var baked_path: String = "user://dem_cache/%s_roads_%s.exr" % [map_config.dem_path.get_file().get_basename(), str(hash([
		FileAccess.get_modified_time(map_config.dem_path), FileAccess.get_modified_time(map_config.vector_path),
		map_config.min_elevation, map_config.max_elevation, map_config.pixel_spacing]))]
	if FileAccess.file_exists(baked_path):
		modifier.setup(GisImporter.load_exr(baked_path), map_config.pixel_spacing)
		roads.import_osm(features, false)
	else:
		modifier.setup(dem, map_config.pixel_spacing)
		modifier.baking = true
		roads.import_osm(features)
		modifier.baking = false
		DirAccess.make_dir_recursive_absolute("user://dem_cache")
		modifier.base_image().save_exr(baked_path, true)
	var t_roads: int = Time.get_ticks_msec()
	modifier.publish()
	buildings.import_osm(features)
	modifier.changed.connect(buildings.on_terrain_changed)
	var t_end: int = Time.get_ticks_msec()
	print("RealTerra: DEM %d ms, %d features, %d roads graded in %d ms, terrain + collision + %d buildings %d ms" % [
		t_dem - t0, features.size(), roads.segments.size(), t_roads - t_dem, buildings.buildings.size(), t_end - t_roads])

	camera.modifier = modifier
	camera.look_from(Vector3(0.0, modifier.height_at(0.0, 0.0), 0.0), 900.0)
	tools.camera = camera
	tools.modifier = modifier
	tools.roads = roads
	tools.buildings = buildings
	hud.bind(tools)
	hud.on_save = func() -> void:
		var err: Error = SaveLoadManager.save(SaveLoadManager.DEFAULT_PATH, map_config.resource_path, roads, buildings, modifier)
		hud.show_status("Saved to %s (%d terrain edits)" % [ProjectSettings.globalize_path(SaveLoadManager.DEFAULT_PATH), modifier.edits.size()] if err == OK else "Save failed: " + error_string(err))
	hud.on_load = func() -> void:
		var err: Error = SaveLoadManager.load_into(SaveLoadManager.DEFAULT_PATH, map_config.resource_path, roads, buildings, modifier)
		hud.show_status("Loaded" if err == OK else "Load failed: " + error_string(err))
