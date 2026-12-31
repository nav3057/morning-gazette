import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "./",
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      manifest: false,
      includeAssets: ["manifest.webmanifest", "icons/*", "demos/*.json"],
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        navigateFallbackDenylist: [
          /daily_pool\.json/,
          /local_pool\.json/,
          /sources_catalog\.json/,
          /morning-gazette-chrome-extension\.zip/,
          /\/demos\//,
          /sw\.js$/,
          /workbox-.*\.js$/,
        ],
        globPatterns: ["**/*.{js,css,html,svg,png,woff2,json,mjs}"],
        globIgnores: ["**/daily_pool.json", "**/local_pool.json"],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: /(?:daily|local)_pool\.json$/,
            handler: "NetworkFirst",
            options: {
              cacheName: "morning-gazette-daily-pool",
              networkTimeoutSeconds: 8,
              expiration: {
                maxEntries: 3,
                maxAgeSeconds: 60 * 60 * 48,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /sources_catalog\.json$/,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "morning-gazette-catalog",
              expiration: {
                maxEntries: 2,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
        ],
      },
    }),
  ],
  build: {
    target: "esnext",
    outDir: "dist",
    sourcemap: false,
  },
});
