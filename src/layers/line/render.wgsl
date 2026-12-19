struct VertexIn {
    position: Position,
    flags: u32,
    line_index: u32,
    distance: f32,
};

struct Line {
    color: vec4<f32>,
    width: f32,
    min_width_pixels: f32,
    max_width_pixels: f32,
    pick_id: u32,
    outline: vec4<f32>,
    texture: i32,
    texture_size: vec2<f32>,
    image_size: f32,
    image_offset: f32,
};

@group(1) @binding(0) var<storage, read> vertices: array<VertexIn>;
@group(1) @binding(1) var<storage, read> lines: array<Line>;
@group(1) @binding(2) var textures: texture_2d_array<f32>;
@group(1) @binding(3) var image_sampler: sampler;

struct VertexOut {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) @interpolate(flat) texture: i32,
    @location(3) @interpolate(flat) texture_size: vec2<f32>,
    @location(4) local: vec3<f32>,
    @location(5) @interpolate(flat) id: u32,
    @location(6) outline: vec4<f32>,
};

fn pixels_per_unit(local: vec3<f32>) -> f32 {
    let f = length(vec3(view.projection[0][1], view.projection[1][1], view.projection[2][1]));
    let clip_pos = view.projection * vec4(local, 1.0);
    return f * view.screen_size.y * 0.5 / max(abs(clip_pos.w), 1e-6);
}

fn screen_direction(clip_current: vec4<f32>, local_delta: vec3<f32>) -> vec2<f32> {
    let local_length = length(local_delta);
    if local_length <= 0.0 { return vec2<f32>(0.0); }
    let clip_delta = view.projection * vec4(local_delta / local_length, 0.0);
    let w = select(clip_current.w, 1e-6, abs(clip_current.w) < 1e-6);
    let screen_delta = (clip_delta.xy - (clip_current.xy / w) * clip_delta.w) * view.screen_size;
    let screen_length = length(screen_delta);
    if screen_length > 1e-6 { return screen_delta / screen_length; }
    return vec2<f32>(0.0);
}

fn join_offset(incoming: vec2<f32>, outgoing: vec2<f32>, corner_x: f32, side: f32) -> vec2<f32> {
    let has_incoming = length(incoming) > 0.0;
    let has_outgoing = length(outgoing) > 0.0;
    if !has_incoming && !has_outgoing { return vec2<f32>(0.0); }
    if !has_incoming || !has_outgoing {
        let tangent = select(incoming, outgoing, has_outgoing);
        return vec2<f32>(-tangent.y, tangent.x) * side;
    }

    let incoming_normal = vec2<f32>(-incoming.y, incoming.x);
    let outgoing_normal = vec2<f32>(-outgoing.y, outgoing.x);
    if length(incoming + outgoing) <= 1e-6 {
        return select(incoming_normal, outgoing_normal, corner_x > 0.0) * side;
    }

    let direction = normalize(incoming + outgoing);
    let normal = vec2<f32>(-direction.y, direction.x);
    if side * dot(normal, incoming - outgoing) > 0.0 {
        return select(incoming_normal, outgoing_normal, corner_x > 0.0) * side;
    }

    return normal * side;
}

// Computes the 4 clip-space corners and view-space local position for vertex[idx].
// Corner layout: 0=(-1,-1), 1=(-1,+1), 2=(+1,-1), 3=(+1,+1)
struct Corners {
    clips: array<vec4<f32>, 4>,
    local: vec3<f32>,
};

fn compute_corners(idx: u32) -> Corners {
    let v = vertices[idx];
    let line = lines[v.line_index];
    let is_first = (v.flags & 1u) != 0u;
    let is_last = (v.flags & 2u) != 0u;

    let local_curr = transform(v.position, view.center, view.projection);
    let clip_curr = view.projection * vec4(local_curr, 1.0);

    var incoming = vec2<f32>(0.0);
    if !is_first {
        let local_prev = transform(vertices[idx - 1u].position, view.center, view.projection);
        incoming = screen_direction(clip_curr, local_curr - local_prev);
    }
    var outgoing = vec2<f32>(0.0);
    if !is_last {
        let local_next = transform(vertices[idx + 1u].position, view.center, view.projection);
        outgoing = screen_direction(clip_curr, local_next - local_curr);
    }

    var width_px = line.width * pixels_per_unit(local_curr);
    width_px = clamp(width_px, line.min_width_pixels, line.max_width_pixels);
    let half_px = width_px * 0.5;
    let half_screen = view.screen_size * 0.5;

    var corner_xs = array<f32, 4>(-1.0, -1.0, 1.0, 1.0);
    var sides = array<f32, 4>(-1.0, 1.0, -1.0, 1.0);

    var out: Corners;
    out.local = local_curr;
    for (var i = 0u; i < 4u; i++) {
        let offset = join_offset(incoming, outgoing, corner_xs[i], sides[i]);
        out.clips[i] = clip_curr + vec4(offset * half_px / half_screen * clip_curr.w, 0.0, 0.0);
    }
    return out;
}

@vertex
fn vertex(
    @builtin(instance_index) inst: u32,
    @builtin(vertex_index) vert: u32,
) -> VertexOut {
    // Vertices 0-5:  own quad,    corners [0,2,1, 1,2,3]
    // Vertices 6-11: bridge quad, [curr2,next0,curr3, curr3,next0,next1]
    //                Degenerate when isLast: [curr2,curr2,curr3, curr3,curr2,curr3]
    let is_last = (vertices[inst].flags & 2u) != 0u;
    let curr = compute_corners(inst);

    var own_seq = array<u32, 6>(0u, 2u, 1u, 1u, 2u, 3u);
    var degen_seq = array<u32, 6>(2u, 2u, 3u, 3u, 2u, 3u);
    var curr_seq = array<u32, 6>(2u, 0u, 3u, 3u, 0u, 0u);
    var next_seq = array<u32, 6>(0u, 0u, 0u, 0u, 0u, 1u);
    var from_next = array<bool, 6>(false, true, false, false, true, true);

    let line = lines[vertices[inst].line_index];
    var clip_pos = curr.clips[0];
    var local_pos = curr.local;
    var distance = vertices[inst].distance;
    var corner = 0u;

    if vert < 6u {
        corner = own_seq[vert];
        clip_pos = curr.clips[corner];
    } else {
        let bi = vert - 6u;
        if is_last {
            corner = degen_seq[bi];
            clip_pos = curr.clips[corner];
        } else if from_next[bi] {
            let next = compute_corners(inst + 1u);
            corner = next_seq[bi];
            clip_pos = next.clips[corner];
            local_pos = next.local;
            distance = vertices[inst + 1u].distance;
        } else {
            corner = curr_seq[bi];
            clip_pos = curr.clips[corner];
        }
    }

    let uv_u = select(distance / line.image_size, 0.0, line.image_size == 0.0) + line.image_offset;
    let uv_v = f32(corner & 1u);

    var out: VertexOut;
    out.position = clip_position(clip_pos);
    out.color = line.color;
    out.uv = vec2<f32>(uv_u, uv_v);
    out.texture = line.texture;
    out.texture_size = line.texture_size;
    out.local = local_pos;
    out.id = line.pick_id;
    out.outline = line.outline;
    return out;
}

fn sample_line_texture(in: VertexOut) -> vec4<f32> {
    let tex_size = vec2<f32>(textureDimensions(textures));
    let size = max(in.texture_size, vec2<f32>(1.0));
    let half_texel = 0.5 / size;
    let wrapped = clamp(vec2<f32>(fract(in.uv.x), in.uv.y), half_texel, 1.0 - half_texel) * (size / tex_size);
    let uv = vec2<f32>(select(wrapped.x, in.uv.x, size.x == tex_size.x), wrapped.y);
    let sampled = textureSample(textures, image_sampler, uv, max(in.texture, 0));
    return select(vec4<f32>(0.0), sampled, in.texture >= 0);
}

@fragment
fn render(in: VertexOut) -> RenderOutput {
    let texel = sample_line_texture(in);
    let color = in.color * texel;
    if color.a < 0.01 { discard; }
    return RenderOutput(color, vec4(in.outline.rgb, in.outline.a * texel.a));
}

@fragment
fn pick(in: VertexOut) -> PickOutput {
    let texel = sample_line_texture(in);
    if in.color.a * texel.a < 0.01 { discard; }
    return pick_output(in.local, in.id);
}
