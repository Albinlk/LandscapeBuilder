extends SceneTree
## Headless self-checks and timings. Run from the godot/ folder:
##   godot --headless --path . -s tools/run_tests.gd
## Exits with code 1 if any check fails.

var _failed: int = 0
var _passed: int = 0


func check(ok: bool, what: String) -> void:
	if ok:
		_passed += 1
	else:
		_failed += 1
		printerr("FAIL: ", what)


func _initialize() -> void:
	test_geo()
	test_png16()
	test_edits_and_brush()
	await test_collision_chunks()
	test_road_grading()
	test_buildings()
	test_save_load()
	await test_tools_in_main_scene()
	await test_sample_timings()
	print("%d passed, %d failed" % [_passed, _failed])
	quit(1 if _failed > 0 else 0)


func flat_modifier(n: int, h: float) -> TerrainModifier:
	var f: PackedFloat32Array = PackedFloat32Array()
	f.resize(n * n)
	f.fill(h)
	var mod: TerrainModifier = TerrainModifier.new()
	root.add_child(mod)
	mod.setup(Image.create_from_data(n, n, false, Image.FORMAT_RF, f.to_byte_array()), 1.0)
	return mod


func test_geo() -> void:
	var p: Vector2 = GeoUtils.latlon_to_local(3.0797, 101.5105, 3.0697, 101.5005)
	var expect_x: float = 0.01 * PI / 180.0 * 6378137.0 * cos(3.0697 * PI / 180.0)
	check(is_equal_approx(p.x, expect_x) and is_equal_approx(p.y, -0.01 * PI / 180.0 * 6378137.0), "GeoUtils X/Z formula")
	var back: PackedFloat64Array = GeoUtils.local_to_latlon(p, 3.0697, 101.5005)
	check(absf(back[0] - 3.0797) < 1e-7 and absf(back[1] - 101.5105) < 1e-7, "GeoUtils round trip (< 1 cm)")
	check(GeoUtils.pixel_to_height(0, 1.0, 90.0) == 1.0 and is_equal_approx(GeoUtils.pixel_to_height(65535, 1.0, 90.0), 90.0), "pixel_to_height range")


func test_png16() -> void:
	var img: Image = GisImporter.decode_png16(FileAccess.get_file_as_bytes("res://assets/heightmaps/perdana.png"), 8.0, 122.0)
	check(img != null and img.get_format() == Image.FORMAT_RF and img.get_size() == Vector2i(2049, 2049), "16-bit PNG decodes to 2049² RF")
	if img == null:
		return
	# Reference values read with Pillow: full 16-bit precision, not Godot's 8-bit load.
	for ref: Array in [[0, 0, 52867], [1024, 1024, 21174], [2048, 2048, 15267], [1500, 500, 33231]]:
		var want: float = GeoUtils.pixel_to_height(ref[2], 8.0, 122.0)
		check(absf(img.get_pixel(ref[0], ref[1]).r - want) < 1e-3, "PNG pixel %s matches 16-bit value" % [ref])


func test_edits_and_brush() -> void:
	var mod: TerrainModifier = flat_modifier(129, 10.0)
	var base_before: PackedFloat32Array = mod.base.duplicate()
	TerrainBrush.apply(mod, Vector3(0, 10, 0), 8.0, 1.0, TerrainBrush.Mode.RAISE, 1.0, 0.0)
	check(mod.height_at(0, 0) > 12.0 and mod.height_at(30, 30) == 10.0, "raise brush lifts the centre only")
	check(mod.edits.size() > 0 and mod.edits.size() < 300, "edits are sparse (%d cells)" % mod.edits.size())
	TerrainBrush.apply(mod, Vector3(0, 10, 0), 8.0, 1.0, TerrainBrush.Mode.FLATTEN, 10.0, 10.0)
	check(absf(mod.height_at(0, 0) - 10.0) < 0.05, "flatten returns to the picked height")
	TerrainBrush.apply(mod, Vector3(0, 10, 0), 8.0, 1.0, TerrainBrush.Mode.RAISE, 1.0, 0.0)
	TerrainBrush.revert(mod, Vector3(0, 10, 0), 20.0)
	check(mod.edits.size() == 0 and mod.height_at(0, 0) == 10.0, "bulldoze reverts to base and empties the buffer")
	check(mod.base == base_before, "base heights never change")
	mod.queue_free()


func test_collision_chunks() -> void:
	var mod: TerrainModifier = flat_modifier(257, 5.0)
	mod.publish()
	var shapes: Array[CollisionShape3D] = []
	for c: Node in mod.get_child(0).get_children():
		shapes.append(c)
	check(shapes.size() == 16, "257² map has 4×4 collision chunks")
	var before: Array[PackedFloat32Array] = []
	for s: CollisionShape3D in shapes:
		before.append((s.shape as HeightMapShape3D).map_data)
	mod.set_cell(Vector2i(10, 10), 25.0)
	mod.commit()
	var touched: int = 0
	for i: int in shapes.size():
		if (shapes[i].shape as HeightMapShape3D).map_data != before[i]:
			touched += 1
	check(touched == 1, "an edit rebuilds only its own collision chunk (%d rebuilt)" % touched)
	await physics_frame
	await physics_frame
	var space: PhysicsDirectSpaceState3D = root.get_world_3d().direct_space_state
	var hit: Dictionary = space.intersect_ray(PhysicsRayQueryParameters3D.create(
		mod.cell_pos(Vector2i(10, 10)) + Vector3.UP * 100.0, mod.cell_pos(Vector2i(10, 10)) - Vector3.UP * 100.0, TerrainModifier.TERRAIN_LAYER))
	check(not hit.is_empty() and absf(hit.position.y - 25.0) < 0.01, "raycast on the terrain mask hits the edited height")
	mod.queue_free()


func test_road_grading() -> void:
	# A road along a 1:1 hillside (45°+ cross slope): cuts must get retaining walls.
	var n: int = 201
	var f: PackedFloat32Array = PackedFloat32Array()
	f.resize(n * n)
	for z: int in n:
		for x: int in n:
			f[z * n + x] = 100.0 + (x - 100) * 1.3
	var mod: TerrainModifier = TerrainModifier.new()
	root.add_child(mod)
	mod.setup(Image.create_from_data(n, n, false, Image.FORMAT_RF, f.to_byte_array()), 1.0)
	var net: RoadNetworkManager = RoadNetworkManager.new()
	root.add_child(net)
	net.modifier = mod
	var road: RoadData = RoadData.new()
	road.points = PackedVector3Array([Vector3(0, 100, -80), Vector3(0, 100, 0), Vector3(0, 100, 80)])
	var seg: RoadSegment = net.add_road(road)
	var mid: int = seg.centre.size() / 2
	# Ground rises to +X; heading south (+Z), +X is on the left.
	var uphill: PackedFloat32Array = seg.wall_left if seg.side[mid].x < 0.0 else seg.wall_right
	var downhill: PackedFloat32Array = seg.wall_right if seg.side[mid].x < 0.0 else seg.wall_left
	check(seg.wall_count > 0 and not is_nan(uphill[mid]), "steep uphill side gets a retaining wall")
	check(is_nan(downhill[mid]), "downhill (fill) side gets no wall")
	check(absf(mod.height_at(12, 0) - (100.0 + 12.0 * 1.3)) < 0.01, "ground behind the wall stays natural")
	check(absf(mod.height_at(0, 0) - seg.centre[seg.centre.size() / 2].y) < 0.05, "road bed is graded to the deck height")
	check(absf(mod.height_at(4, 0) - seg.centre[seg.centre.size() / 2].y) < 0.05, "shoulder is at deck height")
	var far_side: float = mod.height_at(-20, 0)
	check(absf(far_side - (100.0 - 20.0 * 1.3)) < 0.01, "ground beyond the falloff is untouched")
	check(absf(mod.height_at(-8, 0) - lerpf(seg.centre[seg.centre.size() / 2].y, 100.0 - 8.0 * 1.3, smoothstep(0.0, 1.0, (8.0 - 5.3) / 6.0))) < 0.6,
		"fill side blends to natural ground with smoothstep")
	var aabb: AABB = seg.build_meshes()[0].get_aabb()
	check(aabb.position.y >= seg.centre[seg.centre.size() / 2].y - 0.4, "deck mesh sits on the graded ground")
	check(mod.base == f, "grading writes edits, not the base")
	# A second road landing on the first's middle splits it there: three ends make a junction.
	var road2: RoadData = RoadData.new()
	road2.points = PackedVector3Array([Vector3(-60, 100, 2), Vector3(-2, 100, 1)])
	net.add_road(road2)
	check(net.segments.size() == 3, "a road ending on another splits it (%d segments)" % net.segments.size())
	check(net.junction_count() == 1, "three meeting ends make one junction pad")
	net.queue_free()
	mod.queue_free()


func test_buildings() -> void:
	var mod: TerrainModifier = flat_modifier(65, 3.0)
	var b: BuildingData = BuildingData.new()
	b.footprint = PackedVector2Array([Vector2(0, 0), Vector2(10, 0), Vector2(10, 10), Vector2(0, 10)])
	b.height = 9.0
	var st: SurfaceTool = SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	check(BuildingManager.extrude(st, b, mod), "footprint extrudes")
	st.generate_normals()
	var arr: Array = st.commit_to_arrays()
	var verts: PackedVector3Array = arr[Mesh.ARRAY_VERTEX]
	var normals: PackedVector3Array = arr[Mesh.ARRAY_NORMAL]
	var outward: bool = true
	var roof_up: bool = false
	for i: int in range(0, verts.size(), 3):
		var mid: Vector3 = (verts[i] + verts[i + 1] + verts[i + 2]) / 3.0
		if absf(normals[i].y) < 0.5:
			outward = outward and normals[i].dot(Vector3(mid.x - 5.0, 0.0, mid.z - 5.0)) > 0.0
		elif mid.y > 10.0:
			roof_up = normals[i].y > 0.9
	check(outward, "building walls face outward")
	check(roof_up, "building roof faces up")
	check(is_equal_approx(verts[0].y, 3.0 - BuildingManager.FOUNDATION) or is_equal_approx(verts[1].y, 3.0 - BuildingManager.FOUNDATION), "building sits on the ground with a foundation")
	mod.queue_free()


func test_save_load() -> void:
	var mod: TerrainModifier = flat_modifier(129, 10.0)
	var net: RoadNetworkManager = RoadNetworkManager.new()
	root.add_child(net)
	net.modifier = mod
	var bm: BuildingManager = BuildingManager.new()
	root.add_child(bm)
	bm.modifier = mod
	var road: RoadData = RoadData.new()
	road.points = PackedVector3Array([Vector3(-40, 10, 0), Vector3(40, 10, 0)])
	net.add_road(road)
	TerrainBrush.apply(mod, Vector3(30, 10, 30), 6.0, 1.0, TerrainBrush.Mode.RAISE, 1.0, 0.0)
	var b: BuildingData = BuildingData.new()
	b.footprint = PackedVector2Array([Vector2(-30, -30), Vector2(-20, -30), Vector2(-20, -20), Vector2(-30, -20)])
	bm.load_buildings([b])
	var raised: float = mod.height_at(30, 30)
	var edits: int = mod.edits.size()
	var path: String = "user://test_save.res"
	check(SaveLoadManager.save(path, "test", net, bm, mod) == OK, "save writes a .res")
	var saved: SaveGame = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
	check(saved.terrain_edits.size() == edits and saved.roads.size() == 1 and saved.buildings.size() == 1, "save holds only control points, buildings and deltas")
	TerrainBrush.revert(mod, Vector3(0, 10, 0), 200.0)
	net.remove_in_circle(Vector3.ZERO, 100.0)
	bm.remove_in_circle(Vector3(-25, 0, -25), 10.0)
	check(SaveLoadManager.load_into(path, "test", net, bm, mod) == OK, "load reads the .res")
	check(is_equal_approx(mod.height_at(30, 30), raised) and mod.edits.size() == edits, "terrain edits restored")
	check(net.segments.size() == 1 and bm.buildings.size() == 1, "roads and buildings restored")
	check(SaveLoadManager.load_into(path, "other map", net, bm, mod) == ERR_INVALID_DATA, "a save for another map is refused")
	net.queue_free()
	bm.queue_free()
	mod.queue_free()


## Drives the real tools in the main scene (the included sample), as a player would, minus the mouse.
func test_tools_in_main_scene() -> void:
	var main: Node = (load("res://scenes/main.tscn") as PackedScene).instantiate()
	root.add_child(main)
	await process_frame
	var tools: ToolManager = main.get_node("Tools")
	var mod: TerrainModifier = main.get_node("Terrain/TerrainModifier")
	var roads: RoadNetworkManager = main.get_node("Roads")
	var base_png: PackedByteArray = FileAccess.get_file_as_bytes("res://assets/heightmaps/perdana.png")
	var n_roads: int = roads.segments.size()
	check(n_roads > 1000 and main.get_node("Buildings").buildings.size() > 800, "the sample imports roads and buildings")
	# Road tool: three clicks and Enter.
	tools.set_mode(ToolManager.Mode.ROAD)
	for p: Vector3 in [Vector3(500, 0, -600), Vector3(560, 0, -560), Vector3(640, 0, -560)]:
		tools._hit = Vector3(p.x, mod.height_at(p.x, p.z), p.z)
		tools._points.append(tools._hit)
	tools._hit = Vector3(700, mod.height_at(700, -600), -600)  # the pointer, past the last click
	tools._process(0.016)
	check(tools._preview != null, "road tool shows a preview")
	tools._commit_road()
	check(roads.segments.size() > n_roads, "Enter builds the road")
	check(mod.edits.size() > 0, "the road's grading lands in the edit buffer")
	# Leveller: a few frames of raise.
	tools.set_mode(ToolManager.Mode.LEVEL)
	var spot: Vector3 = Vector3(-700, 0, 700)
	var before: float = mod.height_at(spot.x, spot.z)
	tools._hit = Vector3(spot.x, before, spot.z)
	tools._stroking = true
	for i: int in 30:
		tools._process(1.0 / 60.0)
	tools._stroking = false
	check(mod.height_at(spot.x, spot.z) > before + 0.5, "Level tool raises the ground")
	# Bulldoze over the same spot and the new road.
	tools.set_mode(ToolManager.Mode.BULLDOZE)
	for p: Vector3 in [spot, Vector3(560, 0, -560)]:
		tools._hit = Vector3(p.x, mod.height_at(p.x, p.z), p.z)
		tools.radius = 40.0
		tools._stroking = true
		tools._process(1.0 / 60.0)
	tools._stroking = false
	check(is_equal_approx(mod.height_at(spot.x, spot.z), before), "Bulldoze restores the base height")
	check(roads.segments.size() <= n_roads, "Bulldoze removes the new road")
	check(FileAccess.get_file_as_bytes("res://assets/heightmaps/perdana.png") == base_png, "the heightmap on disk is untouched")
	main.queue_free()
	await process_frame


## Timings on the included Perdana sample (2049² at 1 m, 3,242 features).
func test_sample_timings() -> void:
	var cfg: MapConfig = load("res://assets/heightmaps/perdana.tres")
	var t: int = Time.get_ticks_usec()
	var png: Image = GisImporter.decode_png16(FileAccess.get_file_as_bytes(cfg.dem_path), cfg.min_elevation, cfg.max_elevation)
	var decode_ms: float = (Time.get_ticks_usec() - t) / 1000.0
	var terrain: Terrain3D = Terrain3D.new()
	terrain.set_camera(Camera3D.new())
	root.add_child(terrain)
	await process_frame
	var mod: TerrainModifier = TerrainModifier.new()
	mod.terrain = terrain
	root.add_child(mod)
	mod.setup(png, 1.0)
	t = Time.get_ticks_usec()
	mod.publish()
	var publish_ms: float = (Time.get_ticks_usec() - t) / 1000.0
	check(absf(terrain.data.get_height(Vector3(0, 0, 0)) - mod.height_at(0, 0)) < 0.01, "Terrain3D holds the DEM heights")
	# One brush frame at 15 m radius (the per-frame cost while sculpting).
	t = Time.get_ticks_usec()
	for i: int in 10:
		TerrainBrush.apply(mod, Vector3(100, 0, 100), 15.0, 0.6, TerrainBrush.Mode.RAISE, 1.0 / 60.0, 0.0)
	var brush_ms: float = (Time.get_ticks_usec() - t) / 10000.0
	check(absf(terrain.data.get_height(Vector3(100, 0, 100)) - mod.height_at(100, 100)) < 0.01, "Terrain3D follows edits")
	var net: RoadNetworkManager = RoadNetworkManager.new()
	root.add_child(net)
	net.modifier = mod
	var road: RoadData = RoadData.new()
	road.points = PackedVector3Array([Vector3(-300, 0, 400), Vector3(-100, 0, 300), Vector3(100, 0, 380)])
	t = Time.get_ticks_usec()
	net.add_road(road)
	var road_ms: float = (Time.get_ticks_usec() - t) / 1000.0
	print("Sample 2049²: PNG decode %.0f ms, Terrain3D import + collision %.0f ms, brush frame %.2f ms, 430 m road graded + meshed %.0f ms" % [
		decode_ms, publish_ms, brush_ms, road_ms])
	check(brush_ms < 16.0, "a 15 m brush frame fits in 16 ms (%.2f ms)" % brush_ms)
	net.queue_free()
	mod.queue_free()
	terrain.queue_free()
