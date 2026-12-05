import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

// The UI runs on :3000 and forwards /api to the Hono server on :5000, so the browser only ever talks to one origin
// (no CORS). 127.0.0.1 rather than localhost: on macOS the AirPlay Receiver also listens on port 5000.
// xfwd: add X-Forwarded-For with the browser's address, so the API's per-IP sign-in throttle sees the real
// client rather than this proxy (the API trusts that header only from loopback; see src/api/clientIp.ts).
const api = { target: process.env.API_URL ?? "http://127.0.0.1:5000", xfwd: true };

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 3000, strictPort: true, proxy: { "/api": api } },
  preview: { port: 3000, strictPort: true, proxy: { "/api": api } },
});
