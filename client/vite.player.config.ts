import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

// 3D Studio's standalone player: what a downloaded build (.zip) and the walkthrough video run. The backend puts it
// together with a design (backend/lib/studio3d/build.ts), so it is written next to the backend's other runtimes.
export default defineConfig({
  plugins: [react()],
  // relative addresses: a build works in any folder of any host
  base: "./",
  publicDir: false,
  resolve: { alias: { "@backend": path.resolve(__dirname, "../backend"), "@": path.resolve(__dirname, "src") } },
  worker: { format: "es" },
  build: {
    outDir: path.resolve(__dirname, "../backend/runtime-dist/studio3d-player"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: path.resolve(__dirname, "player.html") },
  },
});
