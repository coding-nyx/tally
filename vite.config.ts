import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS deployment settings alongside the TS vite config
import { deploymentSettings } from "./scripts/deployment-settings.mjs";

export default defineConfig(({ command, isPreview }) => ({
  base: deploymentSettings().base,
  server: { host: "127.0.0.1", port: 8080, strictPort: true },
  preview: { host: "127.0.0.1", port: 8081, strictPort: true },
  resolve: { tsconfigPaths: true },
  ssr: { noExternal: ["recharts"] },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview ? [nitro({ preset: deploymentSettings().preset, baseURL: deploymentSettings().base })] : []),
    viteReact(),
  ],
}));
