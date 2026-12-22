@group(1) @binding(0) var<storage, read_write> tiles: array<Tile>;
@group(1) @binding(1) var<storage, read_write> count: atomic<u32>;
@group(1) @binding(2) var<storage, read> imagery_map: array<MapEntry>;
@group(1) @binding(3) var<storage, read> elevation_map: array<MapEntry>;
@group(1) @binding(4) var elevation_textures: texture_2d_array<f32>;
@group(1) @binding(5) var imagery_textures: texture_2d_array<f32>;

override device_pixel_ratio: f32 = 1.0;

const WORKGROUP_SIZE = 64u;
const QUEUE_SIZE = 1000u;

var<workgroup> queue_a: array<vec2<u32>, QUEUE_SIZE>;
var<workgroup> queue_b: array<vec2<u32>, QUEUE_SIZE>;
var<workgroup> level_count_wg: u32;
var<workgroup> next_count: atomic<u32>;

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_id) local_id: vec3<u32>) {
    let lid = local_id.x;
    let subdivide_pixel_threshold = tile_split_threshold(imagery_textures);
    let pixel_scale = max(round(view.screen_size * min(device_pixel_ratio, 2.0)), vec2<f32>(1.0)) * 0.5;
    let sphere_offset = vec3<f32>(0.0, 0.0, RADIUS + view.center.z);
    let rows = transpose(view.projection);
    let planes = frustum_planes(rows);
    let camera = -rows[3].xyz * rows[3].w + sphere_offset;
    let camera_distance = length(camera);

    if lid == 0u {
        atomicStore(&next_count, 0u);
        atomicStore(&count, 0u);
        if imagery_ready() {
            queue_a[0] = pack_tile(vec3<u32>(0u, 0u, 0u));
            level_count_wg = 1u;
        } else {
            emit_tile(vec3<u32>(0u, 0u, 0u));
            level_count_wg = 0u;
        }
    }

    var use_a = true;
    loop {
        let level_count = workgroupUniformLoad(&level_count_wg);
        if level_count == 0u {
            break;
        }

        for (var i = lid; i < level_count; i += WORKGROUP_SIZE) {
            let tile = unpack_tile(select(queue_b[i], queue_a[i], use_a));

            if tile.z < 2u && enqueue_children(tile, use_a) {
                continue;
            }

            let corners = tile_corners(tile);
            let bounds = tile_bounds(tile, corners);

            if tile.z < 6u {
                let behind_horizon = dot(bounds.center + sphere_offset, camera) + bounds.radius * camera_distance < RADIUS * RADIUS;
                if behind_horizon || sphere_outside_frustum(bounds.center, bounds.radius, planes) {
                    continue;
                }
            } else {
                let min_z = min(min(corners[0].z, corners[1].z), min(corners[2].z, corners[3].z));
                let max_z = max(max(corners[0].z, corners[1].z), max(corners[2].z, corners[3].z));
                let curvature = (bounds.radius * bounds.radius) / (2.0 * RADIUS);
                if quad_outside_frustum(corners, (max_z - min_z) + curvature, planes) {
                    continue;
                }
            }

            let c0 = view.projection * vec4<f32>(corners[0], 1.0);
            let c1 = view.projection * vec4<f32>(corners[1], 1.0);
            let c2 = view.projection * vec4<f32>(corners[2], 1.0);
            let c3 = view.projection * vec4<f32>(corners[3], 1.0);

            let cz = vec4<f32>(c0.z, c1.z, c2.z, c3.z);
            let cw = vec4<f32>(c0.w, c1.w, c2.w, c3.w);
            let crosses_camera = dot(rows[3], vec4<f32>(bounds.center, 1.0)) <= bounds.radius;

            var subdivide = crosses_camera || any(cw <= vec4<f32>(0.0)) || any(cz <= vec4<f32>(0.0));
            if !subdivide {
                let n0 = screen(c0);
                let n1 = screen(c1);
                let n2 = screen(c2);
                let n3 = screen(c3);

                let horizontal = max(
                    length((n1 - n0) * pixel_scale),
                    length((n3 - n2) * pixel_scale),
                );
                let vertical = max(
                    length((n2 - n0) * pixel_scale),
                    length((n3 - n1) * pixel_scale),
                );
                let min_w = min(min(cw.x, cw.y), min(cw.z, cw.w));
                let distance_bias = sqrt(max(min_w / rows[3].w, 1.0));
                subdivide = (horizontal + vertical) * 0.5 > subdivide_pixel_threshold * distance_bias;
            }

            if subdivide && tile.z <= 22u && enqueue_children(tile, use_a) {
                continue;
            }

            emit_tile(tile);
        }

        workgroupBarrier();
        if lid == 0u {
            level_count_wg = min(atomicLoad(&next_count), QUEUE_SIZE);
            atomicStore(&next_count, 0u);
        }
        use_a = !use_a;
    }

    if lid == 0u {
        atomicStore(&count, min(atomicLoad(&count), arrayLength(&tiles)));
    }
}

struct Bounds {
    center: vec3<f32>,
    radius: f32,
}

fn tile_corners(tile: vec3<u32>) -> array<vec3<f32>, 4> {
    let x = tile.x;
    let y = tile.y;
    let z = tile.z;
    return array<vec3<f32>, 4>(
        tile_local(tile),
        tile_local(vec3<u32>(x + 1u, y, z)),
        tile_local(vec3<u32>(x, y + 1u, z)),
        tile_local(vec3<u32>(x + 1u, y + 1u, z)),
    );
}

fn tile_bounds(tile: vec3<u32>, corners: array<vec3<f32>, 4>) -> Bounds {
    if tile.z < 6u {
        let center = tile_local(vec3<u32>(2u * tile.x + 1u, 2u * tile.y + 1u, tile.z + 1u));
        let radius = max(
            max(length(corners[0] - center), length(corners[1] - center)),
            max(length(corners[2] - center), length(corners[3] - center)),
        );
        return Bounds(center, radius);
    }
    let center = (corners[0] + corners[1] + corners[2] + corners[3]) * 0.25;
    let radius = max(length(corners[0] - corners[3]), length(corners[1] - corners[2])) * 0.5;
    return Bounds(center, radius);
}

fn imagery_ready() -> bool {
    return index_lookup(vec3<u32>(0u, 0u, 0u), &imagery_map) != 0xffffffffu;
}

fn enqueue_children(tile: vec3<u32>, use_a: bool) -> bool {
    let out = atomicAdd(&next_count, 4u);
    if out + 4u > QUEUE_SIZE {
        return false;
    }
    let x = 2u * tile.x;
    let y = 2u * tile.y;
    let z = tile.z + 1u;
    let c0 = pack_tile(vec3<u32>(x, y, z));
    let c1 = pack_tile(vec3<u32>(x + 1u, y, z));
    let c2 = pack_tile(vec3<u32>(x + 1u, y + 1u, z));
    let c3 = pack_tile(vec3<u32>(x, y + 1u, z));
    if use_a {
        queue_b[out] = c0;
        queue_b[out + 1u] = c1;
        queue_b[out + 2u] = c2;
        queue_b[out + 3u] = c3;
    } else {
        queue_a[out] = c0;
        queue_a[out + 1u] = c1;
        queue_a[out + 2u] = c2;
        queue_a[out + 3u] = c3;
    }
    return true;
}

fn emit_tile(tile: vec3<u32>) {
    let slot = atomicAdd(&count, 1u);
    if slot >= arrayLength(&tiles) {
        return;
    }
    let imagery_texture = lookup(tile, &imagery_map);
    let elevation_texture = lookup(tile, &elevation_map);
    tiles[slot] = Tile(tile, imagery_texture, elevation_texture);
}

fn pack_tile(tile: vec3<u32>) -> vec2<u32> {
    return vec2<u32>(tile.x | (tile.z << 24u), tile.y);
}

fn unpack_tile(packed: vec2<u32>) -> vec3<u32> {
    return vec3<u32>(packed.x & 0xffffffu, packed.y, packed.x >> 24u);
}

fn tile_elevation(tile: vec3<u32>) -> f32 {
    let index = lookup(tile, &elevation_map);
    return sample_elevation(elevation_textures, tile, vec2<f32>(), index);
}

fn tile_local(tile: vec3<u32>) -> vec3<f32> {
    let shift = 31u - tile.z;
    let position = Position(tile.x << shift, tile.y << shift, tile_elevation(tile));
    return transform(position, view.center, view.projection);
}

fn screen(v: vec4<f32>) -> vec2<f32> {
    return v.xy / v.w;
}

struct MapEntry {
    key: vec3<u32>,
    value: u32,
}

fn index_hash(v: vec3<u32>, size: u32) -> u32 {
    let p1 = 73856093u;
    let p2 = 19349663u;
    let p3 = 83492791u;
    return ((v.x * p1) ^ (v.y * p2) ^ (v.z * p3)) % size;
}

fn index_lookup(needle: vec3<u32>, map: ptr<storage, array<MapEntry>, read>) -> u32 {
    let size = arrayLength(map);
    var h = index_hash(needle, size);

    for (var i = 0u; i < size; i++) {
        let entry = (*map)[h];
        if entry.key.z == 0xffffffffu {
            return 0xffffffffu;
        }
        if all(entry.key == needle) {
            return entry.value;
        }
        h = (h + 1u) % size;
    }
    return 0xffffffffu;
}

fn downsample_tile(tile: vec3<u32>, n: u32) -> vec3<u32> {
    return vec3<u32>(tile.x >> n, tile.y >> n, select(0u, tile.z - n, tile.z >= n));
}

fn lookup(tile: vec3<u32>, map: ptr<storage, array<MapEntry>, read>) -> vec2<u32> {
    var current = tile;
    for (var downsample = 0u; downsample <= tile.z; downsample++) {
        let index = index_lookup(current, map);
        if index != 0xffffffffu {
            return vec2<u32>(index, downsample);
        }
        current = downsample_tile(current, 1u);
    }
    return vec2<u32>(0xffffffffu, 0u);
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

fn sphere_outside_frustum(center: vec3<f32>, radius: f32, planes: array<vec4<f32>, 6>) -> bool {
    for (var i = 0u; i < 6u; i++) {
        let p = planes[i];
        if dot(p.xyz, center) + p.w < -radius {
            return true;
        }
    }
    return false;
}

fn quad_outside_frustum(corners: array<vec3<f32>, 4>, relief: f32, planes: array<vec4<f32>, 6>) -> bool {
    for (var i = 0u; i < 6u; i++) {
        let p = planes[i];
        let limit = -p.w - abs(p.z) * relief;
        let d = vec4<f32>(
            dot(p.xyz, corners[0]),
            dot(p.xyz, corners[1]),
            dot(p.xyz, corners[2]),
            dot(p.xyz, corners[3]),
        );
        if all(d < vec4<f32>(limit)) {
            return true;
        }
    }
    return false;
}
