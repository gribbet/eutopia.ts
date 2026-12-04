import { defineConfig } from "vite-plus";

export default defineConfig({
  root: ".",
  base: "./",
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    fs: {
      allow: [".."],
    },
  },
});
