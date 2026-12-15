extends SceneTree
## Opens the main scene in a window, holds three camera views for 5 s each, and prints the frame
## rate, frame time and draw calls for each, with screenshots. Run from the godot/ folder:
##   godot --path . -s tools/bench.gd -- <screenshot folder>


func _initialize() -> void:
	var out_dir: String = OS.get_cmdline_user_args()[0] if not OS.get_cmdline_user_args().is_empty() else "user://bench"
	DirAccess.make_dir_recursive_absolute(out_dir)
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)  # measure real frame cost
	RenderingServer.viewport_set_measure_render_time(root.get_viewport_rid(), true)
	var main: Node = (load("res://scenes/main.tscn") as PackedScene).instantiate()
	root.add_child(main)
	for i: int in 30:
		await process_frame
	print("GPU: %s (%s)" % [RenderingServer.get_video_adapter_name(), RenderingServer.get_video_adapter_vendor()])
	var cam: RTSCamera3D = main.get_node("RTSCamera")
	var mod: TerrainModifier = main.get_node("Terrain/TerrainModifier")
	var views: Array[Array] = [["overview", Vector3(0, 0, 0), 1800.0], ["district", Vector3(-150, 0, 120), 450.0], ["street", Vector3(-60, 0, 40), 90.0]]
	for v: Array in views:
		var p: Vector3 = v[1]
		cam.look_from(Vector3(p.x, mod.height_at(p.x, p.z), p.z), v[2])
		for i: int in 60:
			await process_frame
		var frames: int = 0
		var worst: float = 0.0
		var t0: int = Time.get_ticks_usec()
		var last: int = t0
		while Time.get_ticks_usec() - t0 < 5_000_000:
			await process_frame
			var now: int = Time.get_ticks_usec()
			worst = maxf(worst, (now - last) / 1000.0)
			last = now
			frames += 1
		var secs: float = (Time.get_ticks_usec() - t0) / 1e6
		var gpu_ms: float = RenderingServer.viewport_get_measured_render_time_gpu(root.get_viewport_rid())
		print("%-9s %6.1f fps  GPU %5.2f ms  worst frame %5.1f ms  draw calls %d  primitives %d" % [v[0], frames / secs, gpu_ms, worst,
			RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME),
			RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME)])
		root.get_viewport().get_texture().get_image().save_png(out_dir.path_join("%s.png" % v[0]))
	quit()
