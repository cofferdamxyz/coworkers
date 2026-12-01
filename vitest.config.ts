import { defineConfig } from "vitest/config"

// Unit tests cover pure modules, so they run in Node without the Cloudflare
// plugin (and without booting the Worker) that vite.config.ts adds.
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // Cofferdam: src/mcp/oauth.test.ts runs the real OAuth library with
    // cloudflare:workers mocked, which only an inlined dependency sees.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
})
