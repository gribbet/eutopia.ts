import { defineConfig } from "vite-plus";

export default defineConfig({
  root: ".",
  base: "./",
  plugins: [
    {
      name: "wgsl",
      transform(code, id) {
        if (id.endsWith(".wgsl"))
          return `export default ${JSON.stringify(code)};`;
      },
    },
  ],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    fs: {
      allow: [".."],
    },
  },
});
