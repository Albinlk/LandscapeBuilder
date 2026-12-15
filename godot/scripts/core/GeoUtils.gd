class_name GeoUtils
extends RefCounted
## WGS84 (lat, lon) <-> local metric grid around a reference point. 1 unit = 1 m, +X east,
## +Z south (Godot's -Z is north). Equirectangular: accurate to well under 1 m across a few km.

const EARTH_RADIUS: float = 6378137.0


static func latlon_to_local(lat: float, lon: float, center_lat: float, center_lon: float) -> Vector2:
	var x: float = (lon - center_lon) * (PI / 180.0) * EARTH_RADIUS * cos(center_lat * PI / 180.0)
	var z: float = -(lat - center_lat) * (PI / 180.0) * EARTH_RADIUS
	return Vector2(x, z)


## Returns [lat, lon] in 64-bit floats (a Vector2's 32 bits would lose about a metre of longitude).
static func local_to_latlon(local: Vector2, center_lat: float, center_lon: float) -> PackedFloat64Array:
	var lon: float = center_lon + local.x / (EARTH_RADIUS * cos(center_lat * PI / 180.0)) * 180.0 / PI
	var lat: float = center_lat - local.y / EARTH_RADIUS * 180.0 / PI
	return PackedFloat64Array([lat, lon])


## Y_world = MinElevation + (PixelValue / 65535) × (MaxElevation − MinElevation)
static func pixel_to_height(pixel: int, min_elevation: float, max_elevation: float) -> float:
	return min_elevation + (float(pixel) / 65535.0) * (max_elevation - min_elevation)
