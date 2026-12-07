import { defineConfig } from "vite";

// The players' page for online play (src/listen/main.ts) is a build of its own under /listen/: the server
// lets players reach /listen/* without the sign-in, so nothing of the GM's app may be part of it.
// Built after the app (npm run build), into dist/listen.
export default defineConfig({
  root: "listen",
  base: "/listen/",
  publicDir: false,
  build: { outDir: "../dist/listen", emptyOutDir: true },
  server: { port: 5174, proxy: { "/api": process.env.MOODFORGE_SERVER ?? "http://127.0.0.1:8787" } },
});
