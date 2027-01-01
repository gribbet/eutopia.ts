import super::base::{
    PickOutput, Position, RenderOutput, clip_position, enu_basis, pick_output, pixels_per_unit,
    transform, unpremultiply, view,
};

struct Instance {
    position: Position,
    orientation: vec4<f32>,
    scale: f32,
    min_scale_pixels: f32,
    max_scale_pixels: f32,
    color: vec4<f32>,
    pick_id: u32,
    diffuse: vec4<f32>,
    outline: vec4<f32>,
};

@group(1) @binding(0) var<storage, read> instances: array<Instance>;
@group(1) @binding(1) var image: texture_2d<f32>;
@group(1) @binding(2) var image_sampler: sampler;

struct Vertex {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) normal: vec3<f32>,
    @location(3) local: vec3<f32>,
    @location(4) @interpolate(flat) id: u32,
    @location(5) diffuse: vec4<f32>,
    @location(6) outline: vec4<f32>,
};

fn rotate_quat(v: vec3<f32>, q: vec4<f32>) -> vec3<f32> {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

fn compute_local_basis(position: Position) -> mat3x3<f32> {
    let b = enu_basis(position);
    // X→North, Y→West (−East), Z→Up
    return transpose(enu_basis(view.center)) * mat3x3<f32>(b[1], -b[0], b[2]);
}

fn compute_scale(instance: Instance, pixels_per_unit: f32) -> f32 {
    var s = instance.scale;
    s = select(s, max(s, instance.min_scale_pixels / pixels_per_unit), instance.min_scale_pixels > 0.0);
    s = select(s, min(s, instance.max_scale_pixels / pixels_per_unit), instance.max_scale_pixels > 0.0);
    return s;
}

@vertex
fn vertex(
    @builtin(instance_index) instance_index: u32,
    @location(0) position: vec3<f32>,
    @location(1) color: vec4<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) normal: vec3<f32>,
) -> Vertex {
    let instance = instances[instance_index];

    let origin = transform(instance.position, view.center);
    let s = compute_scale(instance, pixels_per_unit(origin));

    let basis = compute_local_basis(instance.position);
    let local = origin + basis * rotate_quat(position * s, instance.orientation);

    var output: Vertex;
    output.position = clip_position(view.projection * vec4(local, 1.0));
    output.color = color * instance.color;
    output.uv = uv;
    output.normal = basis * rotate_quat(normal, instance.orientation);
    output.local = local;
    output.id = instance.pick_id;
    output.diffuse = instance.diffuse;
    output.outline = instance.outline;
    return output;
}

@fragment
fn render(input: Vertex) -> RenderOutput {
    if input.color.a < 0.01 {
        discard;
    }
    let intensity = max(0.0, dot(input.normal, vec3<f32>(0.0, 0.0, 1.0)));
    let texel = unpremultiply(textureSample(image, image_sampler, input.uv));
    let color = vec4<f32>(
        (input.color.rgb + input.diffuse.rgb * intensity) * texel.rgb,
        input.color.a * texel.a,
    );
    return RenderOutput(color, input.outline);
}

@fragment
fn pick(input: Vertex) -> PickOutput {
    if input.color.a < 0.01 {
        discard;
    }
    return pick_output(input.local, input.id);
}
