import super::super::base::{PickOutput, RADIUS, RenderOutput, pick_output};
import super::base::{camera_position, fullscreen_ray, linear_to_srgb, local_sun, sphere_interval};

struct VertexOut {
    @builtin(position) position: vec4<f32>,
    @location(0) ray: vec3<f32>,
    @location(1) @interpolate(flat) camera: vec3<f32>,
    @location(2) @interpolate(flat) sun: vec3<f32>,
    @location(3) @interpolate(flat) alpha: f32,
};

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> VertexOut {
    let corners = array<vec2<f32>, 3>(vec2<f32>(-1, -1), vec2<f32>(3, -1), vec2<f32>(-1, 3));
    let ndc = corners[index];
    let camera = camera_position();
    let altitude = length(camera) - RADIUS;
    var output: VertexOut;
    output.position = vec4<f32>(ndc, 0.999999, 1);
    output.ray = fullscreen_ray(ndc);
    output.camera = camera;
    output.sun = normalize(local_sun());
    output.alpha = 0.5 * smoothstep(20000.0, 80000.0, altitude);
    return output;
}

@fragment
fn render(input: VertexOut) -> RenderOutput {
    let ray = normalize(input.ray);
    let ground = sphere_interval(input.camera, ray, RADIUS);
    if ground.x <= 0.0 || ground.y < ground.x || input.alpha <= 0.0001 {
        return RenderOutput(vec4<f32>(0), vec4<f32>(0));
    }

    let surface = normalize(input.camera + ray * ground.x);
    let sunlit = smoothstep(-0.15, 0.15, dot(surface, input.sun));
    let color = mix(vec3<f32>(0.004, 0.008, 0.025), vec3<f32>(0.12, 0.22, 0.36), sunlit);

    return RenderOutput(vec4<f32>(linear_to_srgb(color), input.alpha), vec4<f32>(0));
}

@fragment
fn pick() -> PickOutput {
    return pick_output(vec3<f32>(0), 0u);
}
