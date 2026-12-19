const PI = radians(180.);
const ONE = 2147483648.0;
const MAX_COORD = 0x7fffffffu;
const RADIUS = 6371000.0;
const CIRCUMFERENCE = 2.0 * PI * RADIUS;
const SPHERICAL_DISTANCE = 10000.0;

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

fn transform_flat(position: Position, center: Position) -> vec3<f32> {
    let di = bitcast<vec2<i32>>(vec2<u32>(position.x, position.y) - vec2<u32>(center.x, center.y));
    let d = vec2<f32>(di) / ONE;
    let lat = atan(sinh((f32(center.y) / ONE - 0.5) * (-2.0 * PI)));
    let cos_lat = cos(lat);
    let xy = d * CIRCUMFERENCE * cos_lat * vec2<f32>(1.0, -1.0);
    let alt = position.z - center.z;
    let drop = dot(xy, xy) / (2.0 * RADIUS);
    return vec3<f32>(xy.x, xy.y, alt - drop);
}


fn transform_spherical(position: Position, center: Position) -> vec3<f32> {
    let di = bitcast<vec2<i32>>(vec2<u32>(position.x, position.y) - vec2<u32>(center.x, center.y));
    let d_lon = f32(di.x) / ONE * (2.0 * PI);

    var lat = atan(sinh((vec2<f32>(f32(position.y), f32(center.y)) / ONE - 0.5) * (-2.0 * PI)));
    lat = select(lat, vec2<f32>(PI / 2.0, lat.y), position.y == 0);
    lat = select(lat, vec2<f32>(-PI / 2.0, lat.y), position.y == 1u << 31);

    let cos_lat = cos(lat);
    let sin_lat = sin(lat);

    let r = RADIUS + position.z;
    let cos_d_lon = cos(d_lon);

    let x = r * cos_lat.x * sin(d_lon);
    let y = r * (cos_lat.y * sin_lat.x - sin_lat.y * cos_lat.x * cos_d_lon);
    let z = r * (sin_lat.y * sin_lat.x + cos_lat.y * cos_lat.x * cos_d_lon) - RADIUS - center.z;

    return vec3<f32>(x, y, z);
}

fn transform(position: Position, center: Position, projection: mat4x4<f32>) -> vec3<f32> {
    if view.distance >= SPHERICAL_DISTANCE {
        return transform_spherical(position, center);
    }
    return transform_flat(position, center);
}

fn position_from_flat_local(local: vec3<f32>, center: Position) -> Position {
    let lat = atan(sinh((f32(center.y) / ONE - 0.5) * (-2.0 * PI)));
    let cos_lat = max(1e-6, cos(lat));

    let mercator_delta = local.xy / (CIRCUMFERENCE * cos_lat * vec2<f32>(1.0, -1.0));
    let delta_i = vec2<i32>(round(mercator_delta * ONE));
    let x = (center.x + bitcast<u32>(delta_i.x)) & MAX_COORD;
    let y_raw = center.y + bitcast<u32>(delta_i.y);
    let y = select(
        min(y_raw, MAX_COORD),
        select(y_raw, 0u, y_raw > MAX_COORD),
        delta_i.y < 0,
    );

    let drop = dot(local.xy, local.xy) / (2.0 * RADIUS);
    let z = local.z + center.z + drop;

    return Position(x, y, z);
}

fn position_from_spherical_local(local: vec3<f32>, center: Position) -> Position {
    var center_lat = atan(sinh((f32(center.y) / ONE - 0.5) * (-2.0 * PI)));
    center_lat = select(center_lat, PI / 2.0, center.y == 0u);
    center_lat = select(center_lat, -PI / 2.0, center.y == 1u << 31);

    let sin_center_lat = sin(center_lat);
    let cos_center_lat = cos(center_lat);
    let radial = vec3<f32>(local.x, local.y, local.z + RADIUS + center.z);
    let radius = length(radial);
    let sin_lat = clamp(
        (sin_center_lat * radial.z + cos_center_lat * radial.y) / max(radius, 1e-6),
        -1.0,
        1.0,
    );
    let lat = asin(sin_lat);
    let d_lon = atan2(
        radial.x,
        cos_center_lat * radial.z - sin_center_lat * radial.y,
    );

    let delta_x = i32(round(d_lon / (2.0 * PI) * ONE));
    let x = (center.x + bitcast<u32>(delta_x)) & MAX_COORD;
    let mercator_y = (0.5 - log(tan(PI / 4.0 + lat / 2.0)) / (2.0 * PI)) * ONE;
    let y = min(u32(round(clamp(mercator_y, 0.0, ONE))), MAX_COORD);

    return Position(x, y, radius - RADIUS);
}

fn position_from_local(local: vec3<f32>, center: Position) -> Position {
    if view.distance >= SPHERICAL_DISTANCE {
        return position_from_spherical_local(local, center);
    }
    return position_from_flat_local(local, center);
}



struct Tile {
    tile: vec3<u32>,
    imagery_texture: vec2<u32>,
    elevation_texture: vec2<u32>,
}

fn tile_split_threshold(imagery_textures: texture_2d_array<f32>) -> f32 {
    let size = textureDimensions(imagery_textures);
    return f32(max(256u, max(size.x, size.y))) * sqrt(2.0) * 1.5;
}

fn sample_elevation(elevation_textures: texture_2d_array<f32>, tile: vec3<u32>, uv: vec2<f32>, index: vec2<u32>) -> f32 {
    if index.x == 0xffffffffu {
        return 0.0;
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

fn pack_pick(local: vec3<f32>, id: u32) -> PickOutput {
    let p = position_from_local(local, view.center);
    return PickOutput(vec2<u32>(p.x & MAX_COORD, min(p.y, MAX_COORD)), p.z, id);
}

fn pick_output(local: vec3<f32>, id: u32) -> PickOutput {
    if id == 0u { discard; }
    return pack_pick(local, id);
}
