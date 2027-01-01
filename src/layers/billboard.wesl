import super::base::{
    PickOutput, Position, RenderOutput, clip_position, pick_output, pixels_per_unit, transform,
    unpremultiply, view,
};

struct Billboard {
    position: Position,
    size: f32,
    color: vec4<f32>,
    texture: i32,
    width: u32,
    height: u32,
    min_scale: f32,
    max_scale: f32,
    pick_id: u32,
    offset: vec2<f32>,
    outline: vec4<f32>,
};

@group(1) @binding(0) var<storage, read> billboards: array<Billboard>;
@group(1) @binding(1) var textures: texture_2d_array<f32>;
@group(1) @binding(2) var sample: sampler;

struct Vertex {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) @interpolate(flat) texture: i32,
    @location(3) local: vec3<f32>,
    @location(4) @interpolate(flat) id: u32,
    @location(5) outline: vec4<f32>,
};

@vertex
fn vertex(
    @builtin(instance_index) instance_index: u32,
    @builtin(vertex_index) vertex_index: u32
) -> Vertex {
    let billboard = billboards[instance_index];

    let local = transform(billboard.position, view.center);

    let corners = array(
        vec2(-1.0, 1.0),
        vec2(1.0, 1.0),
        vec2(-1.0, -1.0),
        vec2(1.0, -1.0)
    );

    let width = f32(billboard.width);
    let height = f32(billboard.height);
    let uv_scale = vec2<f32>(width, height) / vec2<f32>(textureDimensions(textures));
    let uv = (corners[vertex_index] * 0.5 + 0.5) * uv_scale;

    let aspect = width / max(1.0, height);
    let screen_aspect = view.screen_size.x / view.screen_size.y;

    let clip = view.projection * vec4(local, 1.0);
    let pixel_height = billboard.size * pixels_per_unit(local);
    let scale = clamp(pixel_height / max(1.0, height), billboard.min_scale, billboard.max_scale);
    let corner_offset = corners[vertex_index] * vec2(aspect / screen_aspect, -1.0) * scale * height / view.screen_size.y;
    let pixel_offset = billboard.offset * scale * vec2(2.0, -2.0) / view.screen_size;
    let position = clip_position(clip + vec4((corner_offset + pixel_offset) * clip.w, 0.0, 0.0));


    var output: Vertex;
    output.position = position;
    output.color = billboard.color;
    output.uv = uv;
    output.texture = billboard.texture;
    output.local = local;
    output.id = billboard.pick_id;
    output.outline = billboard.outline;
    return output;
}

@fragment
fn render(input: Vertex) -> RenderOutput {
    if input.texture < 0 {
        discard;
    }
    let texel = unpremultiply(textureSampleBias(textures, sample, input.uv, input.texture, -0.25));
    let color = texel * input.color;
    if color.a < 0.25 {
        discard;
    }
    return RenderOutput(color, vec4(input.outline.rgb, input.outline.a * texel.a));
}

@fragment
fn pick(input: Vertex) -> PickOutput {
    if input.texture < 0 {
        discard;
    }
    let color = textureSampleBias(textures, sample, input.uv, input.texture, -1.0);
    if color.a * input.color.a < 0.01 {
        discard;
    }
    return pick_output(input.local, input.id);
}
