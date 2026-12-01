import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

// In development the library server (apps/server) runs on its own port; the proxy keeps
// the browser on one origin, as in production where the server also serves this app.
const server = process.env.MOODFORGE_SERVER ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [preact()],
  server: {
    port: 5173,
    proxy: { "/api": server, "/files": server },
  },
});
