import { effect } from "eutopia.ts";
import type { Signal } from "eutopia.ts";

import type { Demo } from "./demos/model";

export const createSwitcher = (
  demos: readonly Demo[],
  active: Signal<Demo>,
  onSelect: (demo: Demo) => void,
) => {
  const nav = document.createElement("nav");
  nav.className = "switcher";

  const buttons = demos.map(demo => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = demo.name;
    button.addEventListener("click", () => onSelect(demo));
    nav.appendChild(button);
    return { demo, button };
  });

  effect(() => {
    const current = active();
    buttons.forEach(({ demo, button }) => {
      button.classList.toggle("active", demo === current);
    });
  });

  return nav;
};
