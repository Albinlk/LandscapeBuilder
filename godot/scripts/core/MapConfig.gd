class_name MapConfig
extends Resource
## One dataset: a DEM on the local metric grid plus its vector extract, centred on the datum.

@export_file("*.png", "*.exr") var dem_path: String = ""
@export_file("*.geojson", "*.json") var vector_path: String = ""
@export var center_lat: float = 0.0
@export var center_lon: float = 0.0
## Elevation range the 16-bit PNG was stretched over (ignored for Float32 EXR, already metres).
@export var min_elevation: float = 0.0
@export var max_elevation: float = 100.0
## Metres between DEM pixels. Terrain3D's vertex_spacing is set to this.
@export var pixel_spacing: float = 1.0
