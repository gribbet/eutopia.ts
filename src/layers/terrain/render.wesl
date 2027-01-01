import super::super::base::{
    CIRCUMFERENCE, PickOutput, RADIUS, RenderOutput, clip_position, pack_pick, unpremultiply, view,
};
import super::base::{
    EMPTY, MercatorPosition, Tile, camera_local, decode_elevation, focal_pixels, tile_pixel_size,
    tile_split_threshold, transform_mercator,
};

const ONE = 2147483648.0;

override device_pixel_ratio: f32 = 1.0;

struct TerrainUniforms {
    color: vec4<f32>,
    saturation: f32,
    outline: vec4<f32>,
    pick_id: u32,
    resolution: f32,
};

@group(1) @binding(0) var<storage, read> tiles: array<Tile>;
@group(1) @binding(1) var imagery_textures: texture_2d_array<f32>;
@group(1) @binding(2) var elevation_textures: texture_2d_array<f32>;
@group(1) @binding(3) var sample: sampler;
@group(1) @binding(4) var<uniform> uniforms: TerrainUniforms;
@group(1) @binding(5) var<uniform> center_mercator: MercatorPosition;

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
    let base = transform_mercator(MercatorPosition(xy, center_mercator.altitude), center_mercator);
    let normal = base / (RADIUS + center_mercator.altitude) + vec3<f32>(0.0, 0.0, 1.0);
    let alt = morphed_elevation(tile, index, uv, xy, tile_size, base, normal);
    let surface = base + normal * (alt - center_mercator.altitude);
    let local = surface + normal * select(0.0, skirt_offset(surface, normal, tile_size), input.uvw.z > 0u);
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
    if index.x == EMPTY {
        return RenderOutput(vec4<f32>(0.0, 0.0, 0.0, 1.0), uniforms.outline);
    }
    let k = 1u << index.y;
    let uv = (vec2<f32>(tile.xy & vec2<u32>(k - 1u)) + input.uv) / f32(k);
    let scale = tile_split_threshold(imagery_textures) / f32(k);
    let dx = length(uv_dx * scale);
    let dy = length(uv_dy * scale);
    let lod = max(0.5 * (log2(dx) + log2(dy)), 0.0);
    let tinted = unpremultiply(textureSampleLevel(imagery_textures, sample, uv, index.x, lod)) * uniforms.color;
    let luminance = dot(tinted.rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let rgb = mix(vec3<f32>(luminance), tinted.rgb, max(uniforms.saturation, 0.0));
    let color = vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), tinted.a);
    return RenderOutput(color, vec4(uniforms.outline.rgb, uniforms.outline.a * color.a));
}

@fragment
fn pick(input: VertexOut) -> PickOutput {
    return pack_pick(input.local, uniforms.pick_id);
}

fn tile_morph(xy: vec2<u32>, tile_size: f32, local: vec3<f32>) -> f32 {
    let rows = transpose(view.projection);
    let camera = camera_local(rows);
    let focal_px = focal_pixels(rows, device_pixel_ratio);
    let tile_px = tile_pixel_size(f32(xy.y) / ONE, tile_size / ONE, local, camera, focal_px);
    let t = log2(tile_split_threshold(imagery_textures) / tile_px);
    return clamp((t - 0.25) / 0.45, 0.0, 1.0);
}

fn morphed_elevation(
    tile: vec3<u32>,
    index: vec2<u32>,
    uv: vec2<f32>,
    xy: vec2<u32>,
    tile_size: f32,
    base: vec3<f32>,
    normal: vec3<f32>,
) -> f32 {
    if index.x == EMPTY {
        return center_mercator.altitude;
    }
    let alt = sample_elevation(tile, uv, index);
    let grid = vec2<u32>(round(uv * uniforms.resolution));
    let odd = grid & vec2<u32>(1u);
    if all(odd == vec2<u32>(0u)) {
        return alt;
    }
    let morph = tile_morph(xy, tile_size, base + normal * (alt - center_mercator.altitude));
    if morph <= 0.0 {
        return alt;
    }
    let coarse = (grid >> vec2<u32>(1u)) + (tile.xy & vec2<u32>(1u)) * (u32(uniforms.resolution) >> 1u);
    let flip = all(odd == vec2<u32>(1u)) && ((coarse.x + coarse.y) & 1u) != 0u;
    let step = vec2<f32>(odd) * vec2<f32>(1.0, select(1.0, -1.0, flip)) / uniforms.resolution;
    let alt_a = sample_elevation(tile, uv - step, index);
    let alt_b = sample_elevation(tile, uv + step, index);
    return mix(alt, 0.5 * (alt_a + alt_b), morph);
}

fn sample_elevation(tile: vec3<u32>, uv: vec2<f32>, index: vec2<u32>) -> f32 {
    let k = 1u << index.y;
    let size = textureDimensions(elevation_textures);
    let scale = vec2<f32>(size) / f32(k);
    let coord = vec2<f32>(tile.xy % k) * scale + uv * scale - 0.5;
    let base = vec2<i32>(floor(coord));
    let f = coord - vec2<f32>(base);
    let max_ij = vec2<i32>(size) - 1;
    let ij0 = clamp(base, vec2<i32>(0), max_ij);
    let ij1 = clamp(base + 1, vec2<i32>(0), max_ij);

    let e00 = decode_elevation(textureLoad(elevation_textures, vec2<i32>(ij0.x, ij0.y), index.x, 0));
    let e10 = decode_elevation(textureLoad(elevation_textures, vec2<i32>(ij1.x, ij0.y), index.x, 0));
    let e01 = decode_elevation(textureLoad(elevation_textures, vec2<i32>(ij0.x, ij1.y), index.x, 0));
    let e11 = decode_elevation(textureLoad(elevation_textures, vec2<i32>(ij1.x, ij1.y), index.x, 0));

    return mix(mix(e00, e10, f.x), mix(e01, e11, f.x), f.y);
}

fn skirt_offset(surface: vec3<f32>, normal: vec3<f32>, tile_size: f32) -> f32 {
    let camera = camera_local(transpose(view.projection));
    return select(0.0, -0.1 * tile_size * CIRCUMFERENCE / ONE, dot(camera - surface, normal) > 0.0);
}
