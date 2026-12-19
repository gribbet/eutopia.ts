import { defineConfig } from "@gribbet/vite-config";

export default defineConfig({
  pack: {
    entry: ["src/index.ts"],
    format: "esm",
    platform: "browser",
    target: "esnext",
    dts: true,
    sourcemap: true,
    fixedExtension: false,
    loader: {
      ".wgsl": "text",
    },
  },
});
