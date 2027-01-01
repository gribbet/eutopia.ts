import { defineConfig } from "@gribbet/vite-config";
import viteWesl from "wesl-plugin/vite";

export default defineConfig({
  pack: {
    entry: ["src/index.ts"],
    format: "esm",
    platform: "browser",
    target: "esnext",
    dts: true,
    sourcemap: true,
    fixedExtension: false,
    plugins: [viteWesl()],
  },
});
