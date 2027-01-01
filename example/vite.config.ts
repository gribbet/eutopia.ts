import { defineConfig } from "vite-plus";
import viteWesl from "wesl-plugin/vite";

export default defineConfig({
  root: ".",
  base: "./",
  plugins: [viteWesl({ weslToml: "../wesl.toml" })],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    fs: {
      allow: [".."],
    },
  },
});
