@group(1) @binding(0) var<storage, read> tiles: array<Tile>;
@group(1) @binding(1) var imagery_textures: texture_2d_array<f32>;
@group(1) @binding(2) var elevation_textures: texture_2d_array<f32>;
@group(1) @binding(3) var sample: sampler;

struct TerrainUniforms {
    color: vec4<f32>,
    saturation: f32,
    outline: vec4<f32>,
    pick_id: u32,
    resolution: f32,
};

@group(1) @binding(4) var<uniform> uniforms: TerrainUniforms;

override device_pixel_ratio: f32 = 1.0;

struct VertexIn {
    @builtin(instance_index) instance_index: u32,
    @location(0) uvw: vec3<u32>,
};

struct VertexOut {
    @builtin(position) position: vec4<f32>,
    @location(0) @interpolate(flat) instance_index: u32,
    @location(1) uv: vec2<f32>,
    @location(2) local: vec3<f32>,
};


@vertex
fn vertex(input: VertexIn) -> VertexOut {
    var output: VertexOut;
    let i = input.instance_index;
    let tile = tiles[i].tile;
    let index = tiles[i].elevation_texture;
    let uv = vec2<f32>(input.uvw.xy) / ONE;
    let tile_xy = tile.xy << vec2<u32>(31u - tile.z);
    let tile_size = f32(1u << (31u - tile.z));
    let offset = vec2<u32>(round(uv * tile_size));
    let xy = tile_xy + offset;
    let alt = morphed_elevation(tile, index, uv, xy, tile_size);
    let skirt = select(0.0, skirt_offset(Position(xy.x, xy.y, alt), tile_size), input.uvw.z > 0);
    let world = Position(xy.x, xy.y, alt + skirt);
    let local = transform(world, view.center, view.projection);
    output.position = clip_position(view.projection * vec4<f32>(local, 1.0));
    output.instance_index = input.instance_index;
    output.uv = uv;
    output.local = local;

    return output;
}


@fragment
fn render(input: VertexOut) -> RenderOutput {
    let uv_dx = dpdx(input.uv);
    let uv_dy = dpdy(input.uv);
    let i = input.instance_index;
    let tile = tiles[i].tile;
    let index = tiles[i].imagery_texture;
    if index.x == 0xffffffffu {
        return RenderOutput(vec4<f32>(0.0, 0.0, 0.0, 1.0), uniforms.outline);
    }
    let k = 1u << index.y;
    let uv = (vec2<f32>(tile.xy & vec2<u32>(k - 1u)) + input.uv) / f32(k);
    let scale = tile_split_threshold(imagery_textures) / f32(k);
    let dx = length(uv_dx * scale);
    let dy = length(uv_dy * scale);
    let lod = max(0.5 * (log2(dx) + log2(dy)), 0.0);
    let tinted = textureSampleLevel(imagery_textures, sample, uv, index.x, lod) * uniforms.color;
    let luminance = dot(tinted.rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let rgb = mix(vec3<f32>(luminance), tinted.rgb, max(uniforms.saturation, 0.0));
    let color = vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), tinted.a);
    return RenderOutput(color, vec4(uniforms.outline.rgb, uniforms.outline.a * color.a));
}

@fragment
fn pick(input: VertexOut) -> PickOutput {
    return pack_pick(input.local, uniforms.pick_id);
}

fn tile_morph(xy: vec2<u32>, tile_size: f32) -> f32 {
    let local = transform(Position(xy.x, xy.y, view.center.z), view.center, view.projection);
    let w = (view.projection * vec4<f32>(local, 1.0)).w;
    if w <= 0.0 {
        return 0.0;
    }
    let pixel_scale = max(round(view.screen_size.y * min(device_pixel_ratio, 2.0)), 1.0) * 0.5;
    let focal_px = length(vec3<f32>(view.projection[0].y, view.projection[1].y, view.projection[2].y)) * pixel_scale;
    let cos_lat = 1.0 / cosh((f32(xy.y) / ONE - 0.5) * (2.0 * PI));
    let tile_px = (tile_size / ONE) * CIRCUMFERENCE * cos_lat * focal_px / w;
    let distance_bias = sqrt(max(w / view.projection[3][3], 1.0));
    return smoothstep(0.0, 1.0, log2(tile_split_threshold(imagery_textures) * distance_bias / tile_px));
}

fn morphed_elevation(
    tile: vec3<u32>,
    index: vec2<u32>,
    uv: vec2<f32>,
    xy: vec2<u32>,
    tile_size: f32,
) -> f32 {
    if index.x == 0xffffffffu {
        return 0.0;
    }
    let alt = sample_elevation(elevation_textures, tile, uv, index);
    let grid = vec2<u32>(round(uv * uniforms.resolution));
    let odd = grid & vec2<u32>(1u);
    if all(odd == vec2<u32>(0u)) {
        return alt;
    }
    let morph = tile_morph(xy, tile_size);
    if morph <= 0.0 {
        return alt;
    }
    let coarse = (grid >> vec2<u32>(1u)) + (tile.xy & vec2<u32>(1u)) * (u32(uniforms.resolution) >> 1u);
    let flip = all(odd == vec2<u32>(1u)) && ((coarse.x + coarse.y) & 1u) != 0u;
    let step = vec2<f32>(odd) * vec2<f32>(1.0, select(1.0, -1.0, flip)) / uniforms.resolution;
    let alt_a = sample_elevation(elevation_textures, tile, uv - step, index);
    let alt_b = sample_elevation(elevation_textures, tile, uv + step, index);
    return mix(alt, 0.5 * (alt_a + alt_b), morph);
}

fn skirt_offset(surface_position: Position, tile_size: f32) -> f32 {
    let surface = transform(surface_position, view.center, view.projection);
    let rows = transpose(view.projection);
    let camera = -rows[3].xyz * rows[3].w;
    let up = surface + vec3<f32>(0.0, 0.0, RADIUS + view.center.z);
    return select(0.0, -0.1 * tile_size * CIRCUMFERENCE / ONE, dot(camera - surface, up) > 0.0);
}
