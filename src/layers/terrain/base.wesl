import super::super::base::{CIRCUMFERENCE, PI, RADIUS, view};

const EMPTY = 0xffffffffu;

struct Tile {
    tile: vec3<u32>,
    imagery_texture: vec2<u32>,
    elevation_texture: vec2<u32>,
}

struct MercatorPosition {
    xy: vec2<u32>,
    altitude: f32,
}

fn transform_mercator(position: MercatorPosition, center: MercatorPosition) -> vec3<f32> {
    let dx = bitcast<i32>((position.xy.x - center.xy.x) << 1u) >> 1u;
    let dy = bitcast<i32>(position.xy.y - center.xy.y);
    let d = vec2<f32>(f32(dx), f32(dy)) * exp2(-31.0) * vec2<f32>(2.0 * PI, -2.0 * PI);

    let m0 = mercator_rad(center.xy.y);
    let lat0 = atan(sinh(m0));
    var d_lat = 2.0 * atan_accurate(sinh_accurate(d.y * 0.5) / cosh(m0 + d.y * 0.5));
    d_lat = select(d_lat, PI * 0.5 - lat0, position.xy.y == 0u);
    d_lat = select(d_lat, -PI * 0.5 - lat0, position.xy.y == (1u << 31u));

    let hlat = d_lat * 0.5;
    let hlon = d.x * 0.5;
    let sin_hlat = sin_accurate(hlat);
    let sin_hlon = sin_accurate(hlon);
    let cos_lat1 = cos(lat0 + d_lat);
    let haversine_lon = 2.0 * cos_lat1 * sin_hlon * sin_hlon;
    let r = RADIUS + position.altitude;

    return vec3<f32>(
        r * cos_lat1 * (2.0 * sin_hlon * cos(hlon)),
        r * (2.0 * sin_hlat * cos(hlat) + sin(lat0) * haversine_lon),
        (position.altitude - center.altitude) - r * (2.0 * sin_hlat * sin_hlat + cos(lat0) * haversine_lon),
    );
}

fn camera_local(rows: mat4x4<f32>) -> vec3<f32> {
    return -rows[3].xyz * rows[3].w;
}

fn focal_pixels(rows: mat4x4<f32>, dpr: f32) -> f32 {
    let pixel_scale = max(round(view.screen_size.y * min(dpr, 2.0)), 1.0) * 0.5;
    return length(rows[1].xyz) * pixel_scale;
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
    let cos_lat = 1.0 / cosh((y - 0.5) * (2.0 * PI));
    return tile_size * CIRCUMFERENCE * cos_lat * (focal_px / dist);
}

fn decode_elevation(e: vec4<f32>) -> f32 {
    let rgb = round(e.rgb * 255.0);
    return (rgb.r * 65536.0 + rgb.g * 256.0 + rgb.b - 100000.0) / 10.0;
}

fn mercator_rad(y: u32) -> f32 {
    return (0.5 - f32(y) * exp2(-31.0)) * (2.0 * PI);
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
