shader_type spatial;
render_mode blend_mix,depth_draw_opaque,cull_back,diffuse_burley,specular_schlick_ggx,skip_vertex_transform;

/* RealTerra terrain material for Terrain3D v1.0 (shader override).
 * vertex() and the private uniforms are Terrain3D's own (it needs them to draw the clipmap);
 * fragment() is replaced: slope bands (grass < 25 deg < scree < 45 deg < bedrock), triplanar
 * projection on steep ground, and a curvature wetness pass. Terrain3D v1.0.0 is MIT licensed.
 */

// Defined Constants
#define SKIP_PASS 0
#define VERTEX_PASS 1
#define FRAGMENT_PASS 2

// Private uniforms
uniform vec3 _camera_pos = vec3(0.f);
uniform float _mesh_size = 48.f;
uniform uint _background_mode = 1u; // NONE = 0, FLAT = 1, NOISE = 2
uniform uint _mouse_layer = 0x80000000u; // Layer 32
uniform float _vertex_spacing = 1.0;
uniform float _vertex_density = 1.0; // = 1/_vertex_spacing
uniform float _region_size = 1024.0;
uniform float _region_texel_size = 0.0009765625; // = 1/1024
uniform int _region_map_size = 32;
uniform int _region_map[1024];
uniform vec2 _region_locations[1024];
uniform float _texture_normal_depth_array[32];
uniform float _texture_ao_strength_array[32];
uniform float _texture_roughness_mod_array[32];
uniform float _texture_uv_scale_array[32];
uniform vec2 _texture_detile_array[32];
uniform vec4 _texture_color_array[32];
uniform highp sampler2DArray _height_maps : repeat_disable;
uniform highp usampler2DArray _control_maps : repeat_disable;
#define FILTER_LINEAR 
uniform highp sampler2DArray _color_maps : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform highp sampler2DArray _texture_array_albedo : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform highp sampler2DArray _texture_array_normal : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform highp sampler2D noise_texture : source_color, filter_linear_mipmap_anisotropic, repeat_enable;


// Public uniforms
uniform bool height_blending = true;
uniform bool world_space_normal_blend = true;
uniform float blend_sharpness : hint_range(0, 1) = 0.87;

uniform bool enable_projection = true;
uniform float projection_threshold : hint_range(0.0, 0.99, 0.01) = 0.8;
uniform float projection_angular_division : hint_range(1.0, 16.0, 0.001) = 2.0;

uniform float mipmap_bias : hint_range(0.5, 1.5, 0.01) = 1.0;
uniform float depth_blur : hint_range(0.0, 35.0, 0.1) = 0.0;
uniform float bias_distance : hint_range(0.0, 16384.0, 0.1) = 512.0;

uniform bool enable_macro_variation = true;
uniform vec3 macro_variation1 : source_color = vec3(1.);
uniform vec3 macro_variation2 : source_color = vec3(1.);
uniform float macro_variation_slope : hint_range(0., 1.)  = 0.333;

// Generic noise at 3 scales, which can be used for anything 
uniform float noise1_scale : hint_range(0.001, 1.) = 0.04; // Used for macro variation 1. Scaled up 10x
uniform float noise1_angle : hint_range(0, 6.283) = 0.;
uniform vec2 noise1_offset = vec2(0.5);
uniform float noise2_scale : hint_range(0.001, 1.) = 0.076;	// Used for macro variation 2. Scaled up 10x
uniform float noise3_scale : hint_range(0.001, 1.) = 0.225; // Used for texture blending edge

// Varyings & Types

struct Material {
	vec4 alb_ht;
	vec4 nrm_rg;
	int base;
	int over;
	float blend;
	float nrm_depth;
	float ao_str;
};


varying float v_vertex_xz_dist;
varying vec3 v_vertex;

////////////////////////
// Vertex
////////////////////////

// Takes in world space XZ (UV) coordinates & search depth (only applicable for background mode none)
// Returns ivec3 with:
// XY: (0 to _region_size - 1) coordinates within a region
// Z: layer index used for texturearrays, -1 if not in a region
ivec3 get_index_coord(const vec2 uv, const int search) {
	vec2 r_uv = round(uv);
	vec2 o_uv = mod(r_uv,_region_size);
	ivec2 pos;
	int bounds, layer_index = -1;
	for (int i = -1; i < clamp(search, SKIP_PASS, FRAGMENT_PASS); i++) {
		if ((layer_index == -1 && _background_mode == 0u ) || i < 0) {
			r_uv -= i == -1 ? vec2(0.0) : vec2(float(o_uv.x <= o_uv.y), float(o_uv.y <= o_uv.x));
			pos = ivec2(floor((r_uv) * _region_texel_size)) + (_region_map_size / 2);
			bounds = int(uint(pos.x | pos.y) < uint(_region_map_size));
			layer_index = (_region_map[ pos.y * _region_map_size + pos.x ] * bounds - 1);
		}
	}
	return ivec3(ivec2(mod(r_uv,_region_size)), layer_index);
}

// Takes in descaled (world_space / region_size) world to region space XZ (UV2) coordinates, returns vec3 with:
// XY: (0. to 1.) coordinates within a region
// Z: layer index used for texturearrays, -1 if not in a region
vec3 get_index_uv(const vec2 uv2) {
	ivec2 pos = ivec2(floor(uv2)) + (_region_map_size / 2);
	int bounds = int(uint(pos.x | pos.y) < uint(_region_map_size));
	int layer_index = _region_map[ pos.y * _region_map_size + pos.x ] * bounds - 1;
	return vec3(uv2 - _region_locations[layer_index], float(layer_index));
}

void vertex() {
	// Get vertex of flat plane in world coordinates and set world UV
	v_vertex = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;

	// Camera distance to vertex on flat plane
	v_vertex_xz_dist = length(v_vertex.xz - _camera_pos.xz);

	// Geomorph vertex, set end and start for linear height interpolate
	float scale = MODEL_MATRIX[0][0];
	float vertex_lerp = smoothstep(0.55, 0.95, (v_vertex_xz_dist / scale - _mesh_size - 4.0) / (_mesh_size - 2.0));
	vec2 v_fract = fract(VERTEX.xz * 0.5) * 2.0;
	// For LOD0 morph from a regular grid to an alternating grid to align with LOD1+
	vec2 shift = (scale < _vertex_spacing + 1e-6) ? // LOD0 or not
		// Shift from regular to symetric
		mix(v_fract, vec2(v_fract.x, -v_fract.y),
			round(fract(round(mod(v_vertex.z * _vertex_density, 4.0)) *
			round(mod(v_vertex.x * _vertex_density, 4.0)) * 0.25))
			) :
		// Symetric shift
		v_fract * round((fract(v_vertex.xz * 0.25 / scale) - 0.5) * 4.0);
	vec2 start_pos = v_vertex.xz * _vertex_density;
	vec2 end_pos = (v_vertex.xz - shift * scale) * _vertex_density;
	v_vertex.xz -= shift * scale * vertex_lerp;

	// UV coordinates in world space. Values are 0 to _region_size within regions
	UV = v_vertex.xz * _vertex_density;

	// UV coordinates in region space + texel offset. Values are 0 to 1 within regions
	UV2 = fma(UV, vec2(_region_texel_size), vec2(0.5 * _region_texel_size));

	// Discard vertices for Holes. 1 lookup
	ivec3 v_region = get_index_coord(start_pos, VERTEX_PASS);
	uint control = texelFetch(_control_maps, v_region, 0).r;
	bool hole = bool(control >>2u & 0x1u);

	// Show holes to all cameras except mouse camera (on exactly 1 layer)
	if ( !(CAMERA_VISIBLE_LAYERS == _mouse_layer) && 
			(hole || (_background_mode == 0u && v_region.z == -1))) {
		v_vertex.x = 0. / 0.;
	} else {		
		// Set final vertex height & calculate vertex normals. 3 lookups
		ivec3 coord_a = get_index_coord(start_pos, VERTEX_PASS);
		ivec3 coord_b = get_index_coord(end_pos, VERTEX_PASS);
		float h = mix(texelFetch(_height_maps, coord_a, 0).r,texelFetch(_height_maps, coord_b, 0).r,vertex_lerp);
		v_vertex.y = h;
	}

	// Convert model space to view space w/ skip_vertex_transform render mode
	VERTEX = (VIEW_MATRIX * vec4(v_vertex, 1.0)).xyz;
	NORMAL = normalize((MODELVIEW_MATRIX * vec4(NORMAL, 0.0)).xyz);
	BINORMAL = normalize((MODELVIEW_MATRIX * vec4(BINORMAL, 0.0)).xyz);
	TANGENT = normalize((MODELVIEW_MATRIX * vec4(TANGENT, 0.0)).xyz);
}


////////////////////////
// RealTerra: slope-banded, triplanar, wetness-darkened PBR (replaces Terrain3D's fragment)
////////////////////////

// Slope bands in degrees: grass/topsoil below, scree/gravel between, bedrock above.
uniform float grass_max_deg : hint_range(0.0, 90.0) = 25.0;
uniform float rock_min_deg : hint_range(0.0, 90.0) = 45.0;
uniform float band_blend_deg : hint_range(0.1, 15.0) = 4.0;
// Above this slope the textures are projected triplanar instead of top-down (no stretching).
uniform float triplanar_from_deg : hint_range(0.0, 90.0) = 20.0;
uniform float triplanar_sharpness : hint_range(1.0, 16.0) = 6.0;

// CC0 PBR textures (e.g. ambientCG). Left empty, each band shows its tint with procedural grain.
uniform sampler2D grass_albedo : source_color, hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D scree_albedo : source_color, hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D rock_albedo : source_color, hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D grass_roughness : hint_default_white, filter_linear_mipmap, repeat_enable;
uniform sampler2D scree_roughness : hint_default_white, filter_linear_mipmap, repeat_enable;
uniform sampler2D rock_roughness : hint_default_white, filter_linear_mipmap, repeat_enable;
uniform vec3 grass_tint : source_color = vec3(0.36, 0.48, 0.22);
uniform vec3 scree_tint : source_color = vec3(0.55, 0.48, 0.38);
uniform vec3 rock_tint : source_color = vec3(0.45, 0.43, 0.41);
uniform float grass_tile_m = 4.0;
uniform float scree_tile_m = 3.0;
uniform float rock_tile_m = 8.0;
uniform float grass_rough = 0.92;
uniform float scree_rough = 0.85;
uniform float rock_rough = 0.75;

// Wetness: concave ground (valleys, river beds) darkens and turns glossier.
uniform float wetness_radius_m = 6.0;
uniform float wetness_strength : hint_range(0.0, 1.0) = 0.6;
uniform float wetness_curvature = 0.6; // metres of hollow (below the surrounding mean) for full wetness

float terrain_height(vec2 uv) {
	ivec3 c = get_index_coord(uv, FRAGMENT_PASS);
	return c.z >= 0 ? texelFetch(_height_maps, c, 0).r : 0.0;
}

float terrain_height_bilinear(vec2 uv) {
	vec2 i = floor(uv);
	vec2 f = uv - i;
	float h00 = terrain_height(i);
	float h10 = terrain_height(i + vec2(1.0, 0.0));
	float h01 = terrain_height(i + vec2(0.0, 1.0));
	float h11 = terrain_height(i + vec2(1.0, 1.0));
	return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

float grain(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
	float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
	float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
	float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
	return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Albedo (rgb) and roughness (a) of one texture, top-down on gentle ground and triplanar on steep.
vec4 sample_band(sampler2D albedo, sampler2D rough, vec3 tint, float tile, float rough_mod, vec3 p, vec3 n, bool triplanar) {
	vec3 w = triplanar ? pow(abs(n), vec3(triplanar_sharpness)) : vec3(0.0, 1.0, 0.0);
	w /= (w.x + w.y + w.z);
	vec4 o = vec4(0.0);
	if (w.y > 0.001) o += w.y * vec4(texture(albedo, p.xz / tile).rgb, texture(rough, p.xz / tile).r);
	if (w.x > 0.001) o += w.x * vec4(texture(albedo, p.zy / tile).rgb, texture(rough, p.zy / tile).r);
	if (w.z > 0.001) o += w.z * vec4(texture(albedo, p.xy / tile).rgb, texture(rough, p.xy / tile).r);
	float g = 0.82 + 0.36 * grain(p.xz * 0.35) * grain(p.xz * 2.1 + 7.0);
	return vec4(o.rgb * tint * g, o.a * rough_mod);
}

void fragment() {
	vec2 uv = UV; // world XZ in vertex units
	float s = 1.0;
	float hl = terrain_height_bilinear(uv - vec2(s, 0.0));
	float hr = terrain_height_bilinear(uv + vec2(s, 0.0));
	float hd = terrain_height_bilinear(uv - vec2(0.0, s));
	float hu = terrain_height_bilinear(uv + vec2(0.0, s));
	vec3 w_normal = normalize(vec3(hl - hr, 2.0 * s * _vertex_spacing, hd - hu));
	vec3 w_tangent = normalize(cross(w_normal, vec3(0.0, 0.0, 1.0)));
	vec3 w_binormal = normalize(cross(w_normal, w_tangent));
	NORMAL = mat3(VIEW_MATRIX) * w_normal;
	TANGENT = mat3(VIEW_MATRIX) * w_tangent;
	BINORMAL = mat3(VIEW_MATRIX) * w_binormal;

	float slope = degrees(acos(clamp(w_normal.y, 0.0, 1.0)));
	float rock_w = smoothstep(rock_min_deg - band_blend_deg, rock_min_deg + band_blend_deg, slope);
	float grass_w = 1.0 - smoothstep(grass_max_deg - band_blend_deg, grass_max_deg + band_blend_deg, slope);
	float scree_w = clamp(1.0 - rock_w - grass_w, 0.0, 1.0);
	bool tri = slope > triplanar_from_deg;
	vec3 p = v_vertex;

	vec4 col = vec4(0.0);
	if (grass_w > 0.001) col += grass_w * sample_band(grass_albedo, grass_roughness, grass_tint, grass_tile_m, grass_rough, p, w_normal, tri);
	if (scree_w > 0.001) col += scree_w * sample_band(scree_albedo, scree_roughness, scree_tint, scree_tile_m, scree_rough, p, w_normal, tri);
	if (rock_w > 0.001) col += rock_w * sample_band(rock_albedo, rock_roughness, rock_tint, rock_tile_m, rock_rough, p, w_normal, tri);

	// Curvature: how far this point sits below the mean of a ring around it.
	float r = wetness_radius_m / _vertex_spacing;
	float h = terrain_height_bilinear(uv);
	float ring = 0.25 * (terrain_height(uv + vec2(r, 0.0)) + terrain_height(uv - vec2(r, 0.0))
		+ terrain_height(uv + vec2(0.0, r)) + terrain_height(uv - vec2(0.0, r)));
	float wet = smoothstep(0.0, wetness_curvature, ring - h) * wetness_strength;

	ALBEDO = col.rgb * (1.0 - 0.5 * wet);
	ROUGHNESS = mix(col.a, 0.25, wet);
	SPECULAR = 0.5;
}
