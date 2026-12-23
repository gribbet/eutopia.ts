export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];

export type ImageSource = string | ImageBitmapSource;

export type View = {
  center: Vec3;
  distance: number;
  orientation: Vec3;
  fieldOfView: number;
};
