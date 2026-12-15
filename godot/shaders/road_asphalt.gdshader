shader_type spatial;
// Road deck: asphalt with grain, a dashed centre line and solid edge lines. UV.x runs across the
// carriageway (0 at the left gutter, 1 at the right), UV.y along it in metres, so markings tile
// seamlessly whatever the segment length. UV2.x is the carriageway width in metres (0 on
// junction pads: plain asphalt); roads are merged per chunk, so it travels with the vertices.

varying float road_width;
uniform sampler2D asphalt_albedo : source_color, hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform vec3 asphalt_tint : source_color = vec3(0.17, 0.17, 0.18);
uniform vec3 marking_colour : source_color = vec3(0.9, 0.9, 0.86);
uniform float texture_tile_m = 4.0;
uniform float line_width_m = 0.12;
uniform float dash_m = 3.0;
uniform float gap_m = 6.0;
uniform float edge_inset_m = 0.35;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void vertex() {
	road_width = UV2.x;
}

void fragment() {
	float across = UV.x * road_width; // metres from the left gutter
	float along = UV.y;
	vec3 base = texture(asphalt_albedo, vec2(across, along) / texture_tile_m).rgb * asphalt_tint;
	base *= 0.9 + 0.2 * hash(floor(vec2(across, along) * 8.0));

	float aa = fwidth(across) + 1e-4;
	float centre = 1.0 - smoothstep(line_width_m * 0.5, line_width_m * 0.5 + aa, abs(across - road_width * 0.5));
	centre *= step(mod(along, dash_m + gap_m), dash_m) * step(5.5, road_width); // single-lane roads: no centre line
	float edges = 1.0 - smoothstep(line_width_m * 0.5, line_width_m * 0.5 + aa,
		min(abs(across - edge_inset_m), abs(across - (road_width - edge_inset_m))));
	float m = max(centre, edges);

	ALBEDO = mix(base, marking_colour, m);
	ROUGHNESS = mix(0.88, 0.6, m);
}
