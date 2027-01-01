import super::super::base::{RADIUS, view};
import super::base::{
    EMPTY, MercatorPosition, Tile, camera_local, decode_elevation, focal_pixels, tile_pixel_size,
    tile_split_threshold, transform_mercator,
};

const WORKGROUP_SIZE = 64u;
const QUEUE_SIZE = 1000u;

override device_pixel_ratio: f32 = 1.0;

struct MapEntry {
    key: vec3<u32>,
    value: u32,
}

@group(1) @binding(0) var<storage, read_write> tiles: array<Tile>;
@group(1) @binding(1) var<storage, read_write> count: atomic<u32>;
@group(1) @binding(2) var<storage, read> imagery_map: array<MapEntry>;
@group(1) @binding(3) var<storage, read> elevation_map: array<MapEntry>;
@group(1) @binding(4) var elevation_textures: texture_2d_array<f32>;
@group(1) @binding(5) var imagery_textures: texture_2d_array<f32>;
@group(1) @binding(6) var<uniform> center_mercator: MercatorPosition;

var<workgroup> queues: array<array<vec2<u32>, QUEUE_SIZE>, 2>;
var<workgroup> level_count: u32;
var<workgroup> next_level_count: atomic<u32>;

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_id) local_id: vec3<u32>) {
    let lid = local_id.x;
    let sphere_offset = vec3<f32>(0.0, 0.0, RADIUS + center_mercator.altitude);
    let rows = transpose(view.projection);
    let planes = frustum_planes(rows);
    let threshold = tile_split_threshold(imagery_textures);
    let focal_px = focal_pixels(rows, device_pixel_ratio);
    let camera_pos = camera_local(rows);
    let camera = camera_pos + sphere_offset;
    let camera_distance = length(camera);

    if lid == 0u {
        atomicStore(&next_level_count, 0u);
        atomicStore(&count, 0u);
        if index_lookup(vec3<u32>(0u), &imagery_map) != EMPTY {
            queues[0][0] = pack_tile(vec3<u32>(0u));
            level_count = 1u;
        } else {
            emit_tile(vec3<u32>(0u), lookup(vec3<u32>(0u), &elevation_map));
            level_count = 0u;
        }
    }

    var q = 0u;
    loop {
        let n = workgroupUniformLoad(&level_count);
        if n == 0u {
            break;
        }
        let next_q = 1u - q;

        for (var i = lid; i < n; i += WORKGROUP_SIZE) {
            let tile = unpack_tile(queues[q][i]);
            if tile.z < 2u && enqueue_children(tile, next_q) {
                continue;
            }

            let elev = lookup(tile, &elevation_map);
            let bounds = tile_bounds(tile, elev);
            if !is_visible(tile, bounds, sphere_offset, camera, camera_distance, planes) {
                continue;
            }

            if tile.z < 22u && should_subdivide(tile, bounds.center, camera_pos, focal_px, threshold) && enqueue_children(tile, next_q) {
                continue;
            }

            emit_tile(tile, elev);
        }

        workgroupBarrier();
        if lid == 0u {
            level_count = min(atomicLoad(&next_level_count), QUEUE_SIZE);
            atomicStore(&next_level_count, 0u);
        }
        q = next_q;
    }

    storageBarrier();
    if lid == 0u {
        atomicStore(&count, min(atomicLoad(&count), arrayLength(&tiles)));
    }
}

struct TileBounds {
    corners: array<vec3<f32>, 4>,
    center: vec3<f32>,
    radius: f32,
    z_min: f32,
    z_max: f32,
}

fn tile_bounds(tile: vec3<u32>, elev: vec2<u32>) -> TileBounds {
    var corners: array<vec3<f32>, 4>;
    for (var i = 0u; i < 4u; i++) {
        corners[i] = sample_point(tile, vec2<f32>(f32(i & 1u), f32(i >> 1u)), elev);
    }
    let center = sample_point(tile, vec2<f32>(0.5), elev);
    let radius = max4(vec4<f32>(
        length(corners[0] - center),
        length(corners[1] - center),
        length(corners[2] - center),
        length(corners[3] - center),
    ));
    let zs = vec4<f32>(corners[0].z, corners[1].z, corners[2].z, corners[3].z);
    let curvature = (radius * radius) / (2.0 * RADIUS);
    return TileBounds(
        corners,
        center,
        radius,
        min(min4(zs), center.z),
        max(max4(zs), center.z) + curvature,
    );
}

fn is_visible(
    tile: vec3<u32>,
    bounds: TileBounds,
    sphere_offset: vec3<f32>,
    camera: vec3<f32>,
    camera_distance: f32,
    planes: array<vec4<f32>, 6>,
) -> bool {
    if tile.z < 6u {
        let behind_horizon = dot(bounds.center + sphere_offset, camera) + bounds.radius * camera_distance < RADIUS * RADIUS;
        return !behind_horizon && sphere_intersects_frustum(bounds.center, bounds.radius, planes);
    }
    return prism_intersects_frustum(bounds.corners, bounds.z_min, bounds.z_max, planes);
}

fn should_subdivide(
    tile: vec3<u32>,
    center: vec3<f32>,
    camera_local: vec3<f32>,
    focal_px: f32,
    threshold: f32,
) -> bool {
    let tile_size = exp2(-f32(tile.z));
    let mid_y = (f32(tile.y) + 0.5) * tile_size;
    return tile_pixel_size(mid_y, tile_size, center, camera_local, focal_px) > threshold;
}

fn sample_point(tile: vec3<u32>, uv: vec2<f32>, elev: vec2<u32>) -> vec3<f32> {
    let shift = 31u - tile.z;
    let xy = (tile.xy << vec2<u32>(shift)) + vec2<u32>(uv * f32(1u << shift));
    return transform_mercator(MercatorPosition(xy, sample_alt(tile, uv, elev)), center_mercator);
}

fn sample_alt(tile: vec3<u32>, uv: vec2<f32>, elev: vec2<u32>) -> f32 {
    if elev.x == EMPTY {
        return center_mercator.altitude;
    }
    let k = 1u << elev.y;
    let size = textureDimensions(elevation_textures);
    let scale = vec2<f32>(size) / f32(k);
    let coord = (vec2<f32>(tile.xy % k) + uv) * scale - 0.5;
    let ij = clamp(vec2<i32>(round(coord)), vec2<i32>(0), vec2<i32>(size) - 1);
    return decode_elevation(textureLoad(elevation_textures, ij, elev.x, 0));
}

fn enqueue_children(tile: vec3<u32>, q: u32) -> bool {
    let out = atomicAdd(&next_level_count, 4u);
    if out + 4u > QUEUE_SIZE {
        return false;
    }
    let base = tile.xy * 2u;
    let z = tile.z + 1u;
    for (var i = 0u; i < 4u; i++) {
        queues[q][out + i] = pack_tile(vec3<u32>(base + vec2<u32>(i & 1u, i >> 1u), z));
    }
    return true;
}

fn emit_tile(tile: vec3<u32>, elev: vec2<u32>) {
    let slot = atomicAdd(&count, 1u);
    if slot >= arrayLength(&tiles) {
        return;
    }
    tiles[slot] = Tile(tile, lookup(tile, &imagery_map), elev);
}

fn pack_tile(tile: vec3<u32>) -> vec2<u32> {
    return vec2<u32>(tile.x | (tile.z << 24u), tile.y);
}

fn unpack_tile(packed: vec2<u32>) -> vec3<u32> {
    return vec3<u32>(packed.x & 0xffffffu, packed.y, packed.x >> 24u);
}

fn index_lookup(needle: vec3<u32>, map: ptr<storage, array<MapEntry>, read>) -> u32 {
    let size = arrayLength(map);
    let mask = size - 1u;
    var h = ((needle.x * 73856093u) ^ (needle.y * 19349663u) ^ (needle.z * 83492791u)) & mask;
    for (var i = 0u; i < size; i++) {
        let entry = (*map)[h];
        if entry.key.z == EMPTY {
            return EMPTY;
        }
        if all(entry.key == needle) {
            return entry.value;
        }
        h = (h + 1u) & mask;
    }
    return EMPTY;
}

fn lookup(tile: vec3<u32>, map: ptr<storage, array<MapEntry>, read>) -> vec2<u32> {
    for (var d = 0u; d <= tile.z; d++) {
        let index = index_lookup(vec3<u32>(tile.xy >> vec2<u32>(d), tile.z - d), map);
        if index != EMPTY {
            return vec2<u32>(index, d);
        }
    }
    return vec2<u32>(EMPTY, 0u);
}

fn normalize_plane(p: vec4<f32>) -> vec4<f32> {
    return p / length(p.xyz);
}

fn frustum_planes(rows: mat4x4<f32>) -> array<vec4<f32>, 6> {
    const view_margin = 1.05;
    return array<vec4<f32>, 6>(
        normalize_plane(rows[3] * view_margin + rows[0]),
        normalize_plane(rows[3] * view_margin - rows[0]),
        normalize_plane(rows[3] * view_margin + rows[1]),
        normalize_plane(rows[3] * view_margin - rows[1]),
        normalize_plane(rows[2]),
        normalize_plane(rows[3] - rows[2]),
    );
}

fn sphere_intersects_frustum(center: vec3<f32>, radius: f32, planes: array<vec4<f32>, 6>) -> bool {
    for (var i = 0u; i < 6u; i++) {
        let p = planes[i];
        if dot(p.xyz, center) + p.w < -radius {
            return false;
        }
    }
    return true;
}

fn prism_intersects_frustum(corners: array<vec3<f32>, 4>, z_min: f32, z_max: f32, planes: array<vec4<f32>, 6>) -> bool {
    let z_mid = (z_min + z_max) * 0.5;
    let half_z = (z_max - z_min) * 0.5;
    for (var i = 0u; i < 6u; i++) {
        let p = planes[i];
        let limit = -(p.z * z_mid + p.w + abs(p.z) * half_z);
        let d = vec4<f32>(
            dot(p.xy, corners[0].xy),
            dot(p.xy, corners[1].xy),
            dot(p.xy, corners[2].xy),
            dot(p.xy, corners[3].xy),
        );
        if all(d < vec4<f32>(limit)) {
            return false;
        }
    }
    return true;
}

fn min4(v: vec4<f32>) -> f32 {
    return min(min(v.x, v.y), min(v.z, v.w));
}

fn max4(v: vec4<f32>) -> f32 {
    return max(max(v.x, v.y), max(v.z, v.w));
}
