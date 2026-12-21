import {
  $,
  atmosphere,
  createControl,
  createDevice,
  createViewTransition,
  createWorld,
  defer,
  now,
  root,
  signal,
  terrain as terrainLayer,
} from "eutopia.ts";
import type { View } from "eutopia.ts";

import { elevationUrl, imageryUrl } from "./configuration";
import { createGlobeDemo } from "./demos/globe";
import type { Demo } from "./demos/model";
import { createPrecisionDemo } from "./demos/precision";
import { createTerrainDemo } from "./demos/terrain";
import { createSwitcher } from "./switcher";

const device = await createDevice();

export const createApp = () =>
  root(dispose => {
    const element = document.createElement("canvas");
    document.body.appendChild(element);

    const time = $(() => new Date(performance.timeOrigin + now() * 10000));

    const globe = createGlobeDemo(time);
    const terrain = createTerrainDemo();
    const precision = createPrecisionDemo();
    const demos: readonly Demo[] = [globe, terrain, precision];

    const [active, setActive] = signal<Demo>(globe);
    const [targetView, setTargetView] = signal<View>(globe.view);
    const view = createViewTransition(targetView);

    const selectDemo = (demo: Demo) => {
      setActive(demo);
      setTargetView(demo.view);
    };

    const layers = [
      terrainLayer({
        imageryUrl,
        elevationUrl,
        onClick: globe.onTerrainClick,
      }),
      atmosphere({ time }),
      ...demos.flatMap(_ => _.layers),
    ];

    const world = createWorld({
      device,
      element,
      view,
      layers,
    });

    createControl({
      element,
      world,
      view: targetView,
      setView: setTargetView,
    });

    const switcher = createSwitcher(demos, active, selectDemo);
    document.body.appendChild(switcher);

    defer(() => {
      switcher.remove();
      element.remove();
    });

    return {
      dispose,
    };
  });

createApp();
