const PI = radians(180.);
const RADIUS = 6378137.0;
const CIRCUMFERENCE = 2.0 * PI * RADIUS;

struct Position {
    hi: vec3<f32>,
    lo: vec3<f32>,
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

struct PickOutput {
    @location(0) position: vec4<f32>,
    @location(1) id: u32,
}

struct RenderOutput {
    @location(0) color: vec4<f32>,
    @location(1) outline: vec4<f32>,
}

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

fn enu_basis(position: Position) -> mat3x3<f32> {
    let up = normalize(position.hi);
    let east_raw = vec3<f32>(-up.y, up.x, 0.0);
    let east = select(normalize(east_raw), vec3<f32>(0.0, 1.0, 0.0), dot(east_raw, east_raw) < 1e-12);
    let north = cross(up, east);
    return mat3x3<f32>(east, north, up);
}

fn transform(position: Position, center: Position) -> vec3<f32> {
    let d = (position.hi - center.hi) + (position.lo - center.lo);
    return transpose(enu_basis(center)) * d;
}

fn unpremultiply(color: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(select(vec3<f32>(0.0), color.rgb / color.a, color.a > 0.0), color.a);
}

fn pack_pick(local: vec3<f32>, id: u32) -> PickOutput {
    return PickOutput(vec4<f32>(enu_basis(view.center) * local, 0.0), id);
}

fn pick_output(local: vec3<f32>, id: u32) -> PickOutput {
    if id == 0u { discard; }
    return pack_pick(local, id);
}
