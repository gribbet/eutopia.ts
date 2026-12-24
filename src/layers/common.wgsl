const PI = radians(180.);
const ONE = 2147483648.0;
const MAX_COORD = 0x7fffffffu;
const RADIUS = 6378137.0;
const CIRCUMFERENCE = 2.0 * PI * RADIUS;

struct Position {
    x: u32, // Mercator [0, 2^31)
    y: u32, // Mercator [0, 2^31)
    z: f32, // Altitude in meters
};

struct View {
    center: Position,
    projection: mat4x4<f32>,
    screen_size: vec2<f32>,
    distance: f32,
};

struct Viewport {
    offset: vec2<f32>,
    scale: vec2<f32>,
};

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> viewport: Viewport;

fn clip_position(clip: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(
        (clip.xy - viewport.offset * clip.w) * viewport.scale,
        clip.zw,
    );
}

fn pixels_per_unit(local: vec3<f32>) -> f32 {
    let focal = length(vec3(view.projection[0][1], view.projection[1][1], view.projection[2][1]));
    let clip = view.projection * vec4(local, 1.0);
    return focal * view.screen_size.y * 0.5 / max(abs(clip.w), 1e-6);
}

fn transform(position: Position, center: Position) -> vec3<f32> {
    let dx = bitcast<i32>((position.x - center.x) << 1u) >> 1u;
    let dy = bitcast<i32>(position.y - center.y);
    let d = vec2<f32>(f32(dx), f32(dy)) / ONE * vec2<f32>(2.0 * PI, -2.0 * PI);

    let m0 = mercator_rad(center.y);
    let lat0 = atan(sinh(m0));
    var d_lat = 2.0 * atan_accurate(sinh_accurate(d.y * 0.5) / cosh(m0 + d.y * 0.5));
    d_lat = select(d_lat, PI * 0.5 - lat0, position.y == 0u);
    d_lat = select(d_lat, -PI * 0.5 - lat0, position.y == (1u << 31u));

    let hlat = d_lat * 0.5;
    let hlon = d.x * 0.5;
    let sin_hlat = sin_accurate(hlat);
    let sin_hlon = sin_accurate(hlon);
    let cos_lat1 = cos(lat0 + d_lat);
    let haversine_lon = 2.0 * cos_lat1 * sin_hlon * sin_hlon;
    let r = RADIUS + position.z;

    return vec3<f32>(
        r * cos_lat1 * (2.0 * sin_hlon * cos(hlon)),
        r * (2.0 * sin_hlat * cos(hlat) + sin(lat0) * haversine_lon),
        (position.z - center.z) - r * (2.0 * sin_hlat * sin_hlat + cos(lat0) * haversine_lon),
    );
}

fn position_from_local(local: vec3<f32>, center: Position) -> Position {
    let lat0 = atan(sinh(mercator_rad(center.y)));
    let sin_lat0 = sin(lat0);
    let cos_lat0 = cos(lat0);

    let r0 = RADIUS + center.z;
    let rz = r0 + local.z;
    let radius = length(vec3<f32>(local.x, local.y, rz));

    let u = cos_lat0 * rz - sin_lat0 * local.y;
    let horiz = length(vec2<f32>(local.x, u));
    let sin_lat_r = sin_lat0 * rz + cos_lat0 * local.y;
    let sin_d_lat_r = select(
        sin_lat_r * cos_lat0 - horiz * sin_lat0,
        local.y - sin_lat0 * local.x * local.x / max(horiz + u, 1e-6),
        u >= 0.0,
    );
    let d_lat = atan2(sin_d_lat_r, sin_lat_r * sin_lat0 + horiz * cos_lat0);

    let delta_x = i32(round(atan2(local.x, u) / (2.0 * PI) * ONE));
    let x = (center.x + bitcast<u32>(delta_x)) & MAX_COORD;

    let v = clamp(sin_accurate(d_lat * 0.5) / max(cos(lat0 + d_lat * 0.5), 1e-6), -0.9999999, 0.9999999);
    let delta_y = i32(round(-atanh_accurate(v) / PI * ONE));
    let y_raw = center.y + bitcast<u32>(delta_y);
    let y = select(min(y_raw, MAX_COORD), select(y_raw, 0u, y_raw > MAX_COORD), delta_y < 0);

    let alt = center.z + (dot(local.xy, local.xy) + local.z * (2.0 * r0 + local.z)) / max(radius + r0, 1e-6);
    return Position(x, y, alt);
}

struct Tile {
    tile: vec3<u32>,
    imagery_texture: vec2<u32>,
    elevation_texture: vec2<u32>,
}

fn tile_split_threshold(imagery_textures: texture_2d_array<f32>) -> f32 {
    let size = textureDimensions(imagery_textures);
    return f32(max(256u, max(size.x, size.y))) * sqrt(2.0) * 1.25;
}

fn tile_pixel_size(y: f32, tile_size: f32, local: vec3<f32>, camera: vec3<f32>, focal_px: f32) -> f32 {
    let dist = length(camera - local);
    if dist <= 0.0 {
        return 1e9;
    }
    let cos_lat = 1.0 / cosh((y / ONE - 0.5) * (2.0 * PI));
    return (tile_size / ONE) * CIRCUMFERENCE * cos_lat * (focal_px / dist);
}

fn sample_elevation(elevation_textures: texture_2d_array<f32>, tile: vec3<u32>, uv: vec2<f32>, index: vec2<u32>) -> f32 {
    if index.x == 0xffffffffu {
        return view.center.z;
    }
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

fn decode_elevation(e: vec4<f32>) -> f32 {
    let rgb = round(e.rgb * 255.0);
    return (rgb.r * 65536.0 + rgb.g * 256.0 + rgb.b) / 10.0 - 10000.0;
}

struct PickOutput {
    @location(0) xy: vec2<u32>,
    @location(1) z: f32,
    @location(2) id: u32,
}

struct RenderOutput {
    @location(0) color: vec4<f32>,
    @location(1) outline: vec4<f32>,
}

fn unpremultiply(color: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(select(vec3<f32>(0.0), color.rgb / color.a, color.a > 0.0), color.a);
}

fn pack_pick(local: vec3<f32>, id: u32) -> PickOutput {
    let p = position_from_local(local, view.center);
    return PickOutput(vec2<u32>(p.x & MAX_COORD, min(p.y, MAX_COORD)), p.z, id);
}

fn pick_output(local: vec3<f32>, id: u32) -> PickOutput {
    if id == 0u { discard; }
    return pack_pick(local, id);
}

fn mercator_rad(y: u32) -> f32 {
    return (0.5 - f32(y) / ONE) * (2.0 * PI);
}

// Small-angle Taylor fallbacks avoid GPU transcendental quantization near zero.
fn sin_accurate(x: f32) -> f32 {
    if abs(x) < 0.01 { return x * (1.0 - x * x / 6.0); }
    return sin(x);
}

fn atan_accurate(x: f32) -> f32 {
    if abs(x) < 0.01 { return x * (1.0 - x * x / 3.0); }
    return atan(x);
}

fn sinh_accurate(x: f32) -> f32 {
    if abs(x) < 0.01 { return x * (1.0 + x * x / 6.0); }
    return sinh(x);
}

fn atanh_accurate(x: f32) -> f32 {
    if abs(x) < 0.01 { return x * (1.0 + x * x / 3.0); }
    return atanh(x);
}
