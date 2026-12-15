class_name HUD
extends Control
## Tool bar, leveler options, save/load, and a status line with slope warnings and frame rate.

var tools: ToolManager
var on_save: Callable
var on_load: Callable

var _mode_buttons: Array[Button] = []
var _status: Label
var _fps: Label


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	set_anchors_preset(Control.PRESET_FULL_RECT)
	var bar: HBoxContainer = HBoxContainer.new()
	bar.position = Vector2(12, 12)
	bar.add_theme_constant_override("separation", 6)
	add_child(bar)
	var group: ButtonGroup = ButtonGroup.new()
	for i: int in 4:
		var b: Button = Button.new()
		b.text = ["0 Inspect", "1 Road", "2 Bulldoze", "3 Level"][i]
		b.toggle_mode = true
		b.button_group = group
		b.focus_mode = Control.FOCUS_NONE
		b.pressed.connect(func() -> void: tools.set_mode(i as ToolManager.Mode))
		bar.add_child(b)
		_mode_buttons.append(b)
	bar.add_child(VSeparator.new())
	for pair: Array in [["Raise (R)", TerrainBrush.Mode.RAISE], ["Lower (L)", TerrainBrush.Mode.LOWER], ["Flatten (F)", TerrainBrush.Mode.FLATTEN]]:
		var b: Button = Button.new()
		b.text = pair[0]
		b.focus_mode = Control.FOCUS_NONE
		var m: TerrainBrush.Mode = pair[1]
		b.pressed.connect(func() -> void:
			tools.brush_mode = m
			tools.set_mode(ToolManager.Mode.LEVEL))
		bar.add_child(b)
	bar.add_child(VSeparator.new())
	for pair: Array in [["Save", "save"], ["Load", "load"]]:
		var b: Button = Button.new()
		b.text = pair[0]
		b.focus_mode = Control.FOCUS_NONE
		var which: String = pair[1]
		b.pressed.connect(func() -> void: (on_save if which == "save" else on_load).call())
		bar.add_child(b)

	var panel: PanelContainer = PanelContainer.new()
	panel.set_anchors_preset(Control.PRESET_BOTTOM_WIDE)
	panel.offset_top = -34
	panel.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(panel)
	var row: HBoxContainer = HBoxContainer.new()
	panel.add_child(row)
	_status = Label.new()
	_status.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_status.clip_text = true
	row.add_child(_status)
	_fps = Label.new()
	row.add_child(_fps)


func bind(t: ToolManager) -> void:
	tools = t
	tools.mode_changed.connect(func(m: ToolManager.Mode) -> void: _mode_buttons[m].button_pressed = true)
	tools.status_changed.connect(show_status)
	_mode_buttons[tools.mode].button_pressed = true


func show_status(text: String) -> void:
	_status.text = text


func _process(_delta: float) -> void:
	_fps.text = "%d fps" % Engine.get_frames_per_second()
