import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
const api = "http://127.0.0.1:8787";
export default defineConfig({ plugins: [react()], server: { proxy: { "/api": api, "/webhooks": api, "/media": api, "/health": api } }, build: { sourcemap: false, target: "safari16.4" } });
