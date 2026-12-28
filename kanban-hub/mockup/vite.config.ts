import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";

// Host/port are env-driven so another machine needs no source edit (F-009):
// PORT and ALLOWED_HOSTS (comma-separated) override the local defaults.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const port = Number(env.PORT) || 5177;
  const allowedHosts = env.ALLOWED_HOSTS
    ? env.ALLOWED_HOSTS.split(",")
        .map((host) => host.trim())
        .filter(Boolean)
    : ["porawits-macbook-pro", "porawits-macbook-pro.local"];
  return {
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            react: ["react", "react-dom", "react-router-dom"],
            query: ["@tanstack/react-query", "zustand"],
            dnd: ["@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities"],
            radix: [
              "@radix-ui/react-dialog",
              "@radix-ui/react-dropdown-menu",
              "@radix-ui/react-tabs",
              "@radix-ui/react-tooltip",
            ],
            motion: ["motion"],
            forms: ["react-hook-form", "zod", "@hookform/resolvers"],
          },
        },
      },
    },
    server: { host: true, port, allowedHosts },
    preview: { host: true, port, allowedHosts },
  };
});
