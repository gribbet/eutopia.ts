import { $, signal, untrack } from "signaloits";
import type { Signal } from "signaloits";

import {
  lerp,
  lerpOrientation,
  lerpPosition,
  lerpVec3,
  lerpVec4,
  lngLatDistance,
  quatDistance,
  slerp,
  vec3Distance,
  vec4Distance,
  wrapRadDelta,
} from "./math";
import type { Vec3, Vec4, View } from "./model";

const epsilon = 1e-5;
const positionEpsilon = 1e-3; // meters

export const [now, setNow] = signal(performance.now());

export const atFrame = <T>(source: Signal<T>) =>
  $(() => {
    now();
    return untrack(source);
  });

// Per-frame stateful transition. `step` is invoked each animation frame with
// the elapsed `time` (seconds), the current value, and the latest target
// value, and returns the next current value.
export const transition =
  <T>(step: (_: { time: number; current: T; target: T }) => T) =>
  (target: Signal<T>): Signal<T> => {
    let current: T | undefined;
    let last: number | undefined;
    const state = { time: 0, current: undefined as T, target: undefined as T };
    return $(() => {
      const next = last === undefined ? target() : untrack(target);
      if (current === undefined || Object.is(current, next)) {
        current = target();
        last = undefined;
        return current;
      }
      const t = now();
      const time = (t - (last ?? t)) / 1000;
      last = t;
      if (time > 1) {
        current = target();
        last = undefined;
        return current;
      }
      state.time = time;
      state.current = current;
      state.target = next;
      current = step(state);
      return current;
    });
  };

export const expQ = (time: number) => 1 - Math.exp((-time * 1000) / 100);

export const vec4Transition = transition<Vec4>(({ time, current, target }) => {
  if (current === target || vec4Distance(current, target) < epsilon)
    return target;
  return lerpVec4(current, target, expQ(time));
});

export const vec3Transition = transition<Vec3>(({ time, current, target }) => {
  if (current === target || vec3Distance(current, target) < epsilon)
    return target;
  return lerpVec3(current, target, expQ(time));
});

export const positionTransition = transition<Vec3>(
  ({ time, current, target }) => {
    if (current === target) return target;
    const distance = lngLatDistance(current, target);
    if (distance > 1000 || distance < positionEpsilon) return target;
    return lerpPosition(current, target, expQ(time));
  },
);

export const numberTransition = transition<number>(
  ({ time, current, target }) => {
    if (Math.abs(current - target) < epsilon) return target;
    return lerp(current, target, expQ(time));
  },
);

export const quaternionTransition = transition<Vec4>(
  ({ time, current, target }) => {
    if (current === target || quatDistance(current, target) < epsilon)
      return target;
    return slerp(current, target, expQ(time));
  },
);

export const createViewTransition = transition<View>(
  ({ time, current, target }) => {
    if (current === target) return target;

    const centerDistance = lngLatDistance(current.center, target.center);
    const [currentYaw, currentPitch, currentRoll] = current.orientation;
    const [targetYaw, targetPitch, targetRoll] = target.orientation;

    if (
      centerDistance < Math.max(positionEpsilon, target.distance * epsilon) &&
      Math.abs(Math.log(current.distance / target.distance)) < epsilon &&
      Math.abs(wrapRadDelta(currentYaw - targetYaw)) < epsilon &&
      Math.abs(wrapRadDelta(currentPitch - targetPitch)) < epsilon &&
      Math.abs(wrapRadDelta(currentRoll - targetRoll)) < epsilon &&
      Math.abs(current.fieldOfView - target.fieldOfView) < epsilon
    )
      return target;

    const q = expQ(time);
    const viewDistance =
      Math.max(current.distance, target.distance) /
      Math.max(Math.cos(currentPitch), 0.05);
    const flying = centerDistance > Math.max(1000, viewDistance);
    const targetDistance = flying
      ? centerDistance
      : Math.max(target.distance, Math.min(current.distance, centerDistance));
    const distance = Math.exp(
      lerp(Math.log(current.distance), Math.log(targetDistance), q),
    );
    const delta = targetDistance - current.distance;
    const zoomFactor =
      Math.abs(delta) < current.distance * epsilon
        ? q
        : (distance - current.distance) / delta;
    const factor = flying
      ? q * (current.distance / centerDistance) ** 2
      : zoomFactor;
    const targetOrientation: Vec3 = flying
      ? [targetYaw, 0, targetRoll]
      : target.orientation;

    return {
      center: lerpPosition(current.center, target.center, factor),
      distance,
      orientation: lerpOrientation(current.orientation, targetOrientation, q),
      fieldOfView: lerp(current.fieldOfView, target.fieldOfView, q),
    };
  },
);
