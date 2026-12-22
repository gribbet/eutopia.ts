import type { Mutable, Vec2, Vec3, Vec4, View } from "./model";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const tau = Math.PI * 2;

const earthRadius = 6378137; // meters (WGS-84 semi-major axis)

export const degreesToRadians = (degrees: number) => (degrees * Math.PI) / 180;
export const radiansToDegrees = (radians: number) => (radians * 180) / Math.PI;

const maxLat = radiansToDegrees(Math.atan(Math.sinh(Math.PI)));

export const clampLat = (lat: number) =>
  Math.max(-maxLat, Math.min(maxLat, lat));

// ---------------------------------------------------------------------------
// Vector math
// ---------------------------------------------------------------------------

export const vec3Distance = (
  [ax, ay, az]: Vec3,
  [bx, by, bz]: Vec3,
): number => {
  const dx = ax - bx;
  const dy = ay - by;
  const dz = az - bz;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};

export const vec4Distance = (
  [ax, ay, az, aw]: Vec4,
  [bx, by, bz, bw]: Vec4,
): number => {
  const dx = ax - bx;
  const dy = ay - by;
  const dz = az - bz;
  const dw = aw - bw;
  return Math.sqrt(dx * dx + dy * dy + dz * dz + dw * dw);
};

export const vec3Add = (
  [a0, a1, a2]: Vec3,
  [b0, b1, b2]: readonly [number, number, number],
): Vec3 => [a0 + b0, a1 + b1, a2 + b2];

export const vec3Sub = (
  [a0, a1, a2]: Vec3,
  [b0, b1, b2]: readonly [number, number, number],
): Vec3 => [a0 - b0, a1 - b1, a2 - b2];

export const vec3Scale = ([v0, v1, v2]: Vec3, scale: number): Vec3 => [
  v0 * scale,
  v1 * scale,
  v2 * scale,
];

// ---------------------------------------------------------------------------
// Geographic / coordinate conversions
// ---------------------------------------------------------------------------

// Integer Mercator coordinates use a [0, 2^31) range on each axis.

export const lonLatFromMercator = (mx: number, my: number): Vec2 => {
  const lon = (mx / 2 ** 31) * 360 - 180;
  const lat = radiansToDegrees(
    Math.atan(Math.sinh((0.5 - my / 2 ** 31) * tau)),
  );
  return [lon, lat];
};

export const mercatorFromLonLat = (
  lon: number,
  lat: number,
  out: Mutable<Vec2> = [0, 0],
): Vec2 => {
  const latRad = degreesToRadians(lat);
  const mx = (lon + 180) / 360;
  const my = 0.5 - Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / tau;
  out[0] = Math.round(mx * 2 ** 31) & 0x7fffffff;
  out[1] = Math.min(0x7fffffff, Math.max(0, Math.round(my * 2 ** 31)));
  return out;
};

// Convert a [lon, lat, alt] position to a local East-North-Up displacement
// (meters) relative to a center position.
export const enuFromPosition = (center: Vec3, position: Vec3): Vec3 => {
  const [centerLon, centerLat, centerAlt] = center;
  const [lon, lat, alt] = position;

  const r = earthRadius + centerAlt;
  const centerLatRad = degreesToRadians(centerLat);

  const dLonRad = degreesToRadians(wrapDegDelta(lon - centerLon));
  const dLatRad = degreesToRadians(lat - centerLat);

  const x = dLonRad * r * Math.cos(centerLatRad);
  const y = dLatRad * r;
  const z = alt - centerAlt;

  return [x, y, z];
};

// Apply an ENU displacement (meters) to a [lon, lat, alt] center position.
export const move = (
  center: Vec3,
  enu: readonly [number, number, number],
): Vec3 => {
  const [lon, lat, alt] = center;
  const [x, y, z] = enu;

  const r = earthRadius + alt;
  const latRad = degreesToRadians(lat);

  const lonDelta = radiansToDegrees(x / (r * Math.cos(latRad)));
  const latDelta = radiansToDegrees(y / r);

  return [lon + lonDelta, lat + latDelta, alt + z];
};

// Approximate great-circle distance (meters) between two [lng, lat, alt] points.
export const lngLatDistance = (
  [aLng, aLat, aAlt]: Vec3,
  [bLng, bLat, bAlt]: Vec3,
) => {
  const lat = degreesToRadians((aLat + bLat) / 2);
  const dLng = wrapDegDelta(bLng - aLng);
  const dx = degreesToRadians(dLng) * earthRadius * Math.cos(lat);
  const dy = degreesToRadians(bLat - aLat) * earthRadius;
  const dz = bAlt - aAlt;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};

// ---------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------

// Wrap `d` to [-180, 180] (shortest-path longitude delta in degrees).
export const wrapDegDelta = (d: number): number => {
  d = ((d % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
};

// Wrap `d` to [-π, π] (shortest-path angle delta in radians).
export const wrapRadDelta = (d: number): number => {
  d = ((d % tau) + tau) % tau;
  if (d > Math.PI) d -= tau;
  return d;
};

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const lerpVec3 = (
  [a0, a1, a2]: Vec3,
  [b0, b1, b2]: Vec3,
  t: number,
): Vec3 => [lerp(a0, b0, t), lerp(a1, b1, t), lerp(a2, b2, t)];

export const lerpVec4 = (
  [a0, a1, a2, a3]: Vec4,
  [b0, b1, b2, b3]: Vec4,
  t: number,
): Vec4 => [lerp(a0, b0, t), lerp(a1, b1, t), lerp(a2, b2, t), lerp(a3, b3, t)];

// Interpolate longitude along the shortest path (wraps ±180°).
export const lerpLng = (a: number, b: number, t: number) =>
  wrapDegDelta(a + wrapDegDelta(b - a) * t);

export const lerpPosition = (
  [aLng, aLat, aAlt]: Vec3,
  [bLng, bLat, bAlt]: Vec3,
  t: number,
): Vec3 => [lerpLng(aLng, bLng, t), lerp(aLat, bLat, t), lerp(aAlt, bAlt, t)];

// Interpolate an angle along the shortest arc (wraps at 2π).
export const lerpAngle = (a: number, b: number, t: number) =>
  a + wrapRadDelta(b - a) * t;

// Interpolate [yaw, pitch, roll] orientation. Yaw and roll use shortest-arc
// wrapping; pitch lerps directly (clamped in (-π/2, π/2)).
export const lerpOrientation = (
  [a0, a1, a2]: Vec3,
  [b0, b1, b2]: Vec3,
  t: number,
): Vec3 => [lerpAngle(a0, b0, t), lerp(a1, b1, t), lerpAngle(a2, b2, t)];

// ---------------------------------------------------------------------------
// Quaternions  [x, y, z, w]
// ---------------------------------------------------------------------------

export const quatDistance = (
  [x1, y1, z1, w1]: Vec4,
  [x2, y2, z2, w2]: Vec4,
): number => {
  const dot = x1 * x2 + y1 * y2 + z1 * z2 + w1 * w2;
  const sign = dot < 0 ? -1 : 1;
  const dx = x1 - sign * x2;
  const dy = y1 - sign * y2;
  const dz = z1 - sign * z2;
  const dw = w1 - sign * w2;
  return Math.sqrt(dx * dx + dy * dy + dz * dz + dw * dw);
};

// Spherical linear interpolation between two quaternions.
export const slerp = (from: Vec4, to: Vec4, t: number): Vec4 => {
  const [x1, y1, z1, w1] = from;
  let [x2, y2, z2, w2] = to;

  let dot = x1 * x2 + y1 * y2 + z1 * z2 + w1 * w2;

  if (dot < 0) {
    x2 = -x2;
    y2 = -y2;
    z2 = -z2;
    w2 = -w2;
    dot = -dot;
  }

  if (dot > 0.9995)
    return [
      x1 + (x2 - x1) * t,
      y1 + (y2 - y1) * t,
      z1 + (z2 - z1) * t,
      w1 + (w2 - w1) * t,
    ];

  const theta0 = Math.acos(dot);
  const theta = theta0 * t;
  const sinTheta0 = Math.sin(theta0);
  const sinTheta = Math.sin(theta);
  const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
  const s1 = sinTheta / sinTheta0;

  return [
    x1 * s0 + x2 * s1,
    y1 * s0 + y2 * s1,
    z1 * s0 + z2 * s1,
    w1 * s0 + w2 * s1,
  ];
};

export const yawPitchRollToQuat = ([yaw, pitch, roll]: Vec3): Vec4 => {
  const cy = Math.cos(yaw * 0.5),
    sy = Math.sin(yaw * 0.5);
  const cp = Math.cos(pitch * 0.5),
    sp = Math.sin(pitch * 0.5);
  const cr = Math.cos(roll * 0.5),
    sr = Math.sin(roll * 0.5);
  return [
    cy * cp * sr - sy * sp * cr, // x
    -cy * sp * cr - sy * cp * sr, // y
    cy * sp * sr - sy * cp * cr, // z
    cy * cp * cr + sy * sp * sr, // w
  ];
};

// ---------------------------------------------------------------------------
// Picking
// ---------------------------------------------------------------------------

// Given a screen pixel (px, py), intersect the camera ray with the horizontal
// plane at the given altitude (meters) and return the world position.
// Returns undefined if the ray is parallel to or pointing away from the plane.
export const pickFlat = (
  px: number,
  py: number,
  altitude: number,
  view: View,
  size: readonly [number, number],
): Vec3 | undefined => {
  const { center, distance, orientation, fieldOfView } = view;
  const [yaw, pitch, roll] = orientation;
  const [width, height] = size;
  if (width === 0 || height === 0) return undefined;
  const [, , centerAlt] = center;

  const fov = degreesToRadians(fieldOfView);
  const fieldScale = Math.tan(Math.PI / 8) / Math.tan(fov / 2);
  const d = distance * fieldScale;

  const sinRoll = Math.sin(roll);
  const cosRoll = Math.cos(roll);
  const sinPitch = Math.sin(pitch);
  const cosPitch = Math.cos(pitch);
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);

  // Camera ENU position = Rz(yaw) * Rx(-pitch) * Ry(-roll) * [0, 0, d]
  const c1x = -sinRoll * d;
  const c1y = sinPitch * cosRoll * d;
  const c1z = cosPitch * cosRoll * d;
  const camX = cosYaw * c1x - sinYaw * c1y;
  const camY = sinYaw * c1x + cosYaw * c1y;
  const camZ = c1z;

  // Ray direction from pixel in view space, then rotate to ENU
  const nx = (2 * px) / width - 1;
  const ny = 1 - (2 * py) / height;
  const aspect = width / height;
  const tanHalfFov = Math.tan(fov / 2);
  const rvx = nx * aspect * tanHalfFov;
  const rvy = ny * tanHalfFov;
  const rvz = -1;

  // Apply Ry(-roll)
  const r1x = cosRoll * rvx - sinRoll * rvz;
  const r1y = rvy;
  const r1z = sinRoll * rvx + cosRoll * rvz;

  // Apply Rx(-pitch)
  const r2x = r1x;
  const r2y = cosPitch * r1y + sinPitch * r1z;
  const r2z = -sinPitch * r1y + cosPitch * r1z;

  // Apply Rz(yaw)
  const rdx = cosYaw * r2x - sinYaw * r2y;
  const rdy = sinYaw * r2x + cosYaw * r2y;
  const rdz = r2z;

  if (Math.abs(rdz) < 1e-10) return undefined;
  const t = (altitude - centerAlt - camZ) / rdz;
  if (t < 0) return undefined;

  return move(center, [camX + t * rdx, camY + t * rdy, altitude - centerAlt]);
};

export const zoomAt = (view: View, target: Vec3, factor: number): View => {
  const { center, distance, orientation, fieldOfView } = view;
  const [lon, lat, alt] = lerpPosition(center, target, 1 - factor);
  return {
    center: [lon, clampLat(lat), alt],
    distance: distance * factor,
    orientation,
    fieldOfView,
  };
};
