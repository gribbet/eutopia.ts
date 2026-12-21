@group(1) @binding(0) var<storage, read_write> tiles: array<Tile>;
@group(1) @binding(1) var<storage, read_write> count: atomic<u32>;
@group(1) @binding(2) var<storage, read_write> elevation_cache: array<MapEntry>;
@group(1) @binding(3) var<storage, read> imagery_map: array<MapEntry>;
@group(1) @binding(4) var<storage, read> elevation_map: array<MapEntry>;
@group(1) @binding(5) var elevation_textures: texture_2d_array<f32>;
@group(1) @binding(6) var imagery_textures: texture_2d_array<f32>;

override device_pixel_ratio: f32 = 1.0;

fn tile_elevation(tile: vec3<u32>) -> f32 {
    let size = arrayLength(&elevation_cache);
    let h = index_hash(tile, size);
    let cached = elevation_cache[h];
    if all(cached.key == tile) {
        return bitcast<f32>(cached.value);
    }
    let index = lookup(tile, &elevation_map);
    if index.x == 0xffffffffu {
        return 0.0;
    }
    let elevation = sample_elevation(elevation_textures, tile, vec2<f32>(), index);
    if index.y == 0 {
        elevation_cache[h] = MapEntry(tile, bitcast<u32>(elevation));
    }
    return elevation;
}

fn tile_local(tile: vec3<u32>) -> vec3<f32> {
    let shift = 31u - tile.z;
    let position = Position(tile.x << shift, tile.y << shift, tile_elevation(tile));
    return transform(position, view.center, view.projection);
}

fn screen(v: vec4<f32>) -> vec2<f32> {
    return v.xy / v.w;
}

@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
    let subdivide_pixel_threshold = tile_split_threshold(imagery_textures);
    let pixel_scale = max(round(view.screen_size * min(device_pixel_ratio, 2.0)), vec2<f32>(1.0)) * 0.5;
    let spherical = view.distance >= SPHERICAL_DISTANCE;
    let sphere_offset = vec3<f32>(0.0, 0.0, RADIUS + view.center.z);
    let rows = transpose(view.projection);
    let planes = frustum_planes(rows);
    let camera = -rows[3].xyz * rows[3].w + sphere_offset;
    let camera_distance = length(camera);

    var stack: array<vec3<u32>, 256>;
    var index = 1u;
    var total = 0u;

    stack[0] = vec3<u32>(0, 0, 0);

    while index > 0u {
        index -= 1u;
        let tile = stack[index];
        let x = tile.x;
        let y = tile.y;
        let z = tile.z;

        let shift = 31u - z;
        let inside = (view.center.x >> shift) == x && (view.center.y >> shift) == y;

        let l1 = tile_local(tile);
        let l2 = tile_local(vec3<u32>(x + 1, y, z));
        let l3 = tile_local(vec3<u32>(x, y + 1, z));
        let l4 = tile_local(vec3<u32>(x + 1, y + 1, z));

        if !inside {
            if spherical && z < 6u {
                let center = tile_local(vec3<u32>(2u * x + 1u, 2u * y + 1u, z + 1u));
                let radius = max(
                    max(length(l1 - center), length(l2 - center)),
                    max(length(l3 - center), length(l4 - center)),
                );
                let behind_horizon = dot(center + sphere_offset, camera) + radius * camera_distance < RADIUS * RADIUS;
                if behind_horizon || sphere_outside_frustum(center, radius, planes) {
                    continue;
                }
            } else {
                let min_z = min(min(l1.z, l2.z), min(l3.z, l4.z));
                let max_z = max(max(l1.z, l2.z), max(l3.z, l4.z));
                if quad_outside_frustum(array<vec3<f32>, 4>(l1, l2, l3, l4), max_z - min_z, planes) {
                    continue;
                }
            }
        }

        let c1 = view.projection * vec4<f32>(l1, 1.0);
        let c2 = view.projection * vec4<f32>(l2, 1.0);
        let c3 = view.projection * vec4<f32>(l3, 1.0);
        let c4 = view.projection * vec4<f32>(l4, 1.0);

        let cz = vec4<f32>(c1.z, c2.z, c3.z, c4.z);
        let cw = vec4<f32>(c1.w, c2.w, c3.w, c4.w);

        var subdivide = false;
        if z < 2 || any(cw <= vec4(0.0)) || any(cz <= vec4(0.0)) {
            subdivide = true;
        } else {
            let n1 = screen(c1);
            let n2 = screen(c2);
            let n3 = screen(c3);
            let n4 = screen(c4);

            let horizontal = max(
                length((n2 - n1) * pixel_scale),
                length((n4 - n3) * pixel_scale),
            );
            let vertical = max(
                length((n3 - n1) * pixel_scale),
                length((n4 - n2) * pixel_scale),
            );
            subdivide = max(horizontal, vertical) > subdivide_pixel_threshold;
        }

        if subdivide && z <= 22u {
            stack[index] = vec3<u32>(2 * x, 2 * y, z + 1);
            index++;
            stack[index] = vec3<u32>(2 * x + 1, 2 * y, z + 1);
            index++;
            stack[index] = vec3<u32>(2 * x + 1, 2 * y + 1, z + 1);
            index++;
            stack[index] = vec3<u32>(2 * x, 2 * y + 1, z + 1);
            index++;
            continue;
        }

        if total >= arrayLength(&tiles) {
            continue;
        }

        let imagery_texture = lookup(tile, &imagery_map);
        let elevation_texture = lookup(tile, &elevation_map);
        tiles[total] = Tile(tile, imagery_texture, elevation_texture);
        total++;
    }

    atomicStore(&count, total);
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
