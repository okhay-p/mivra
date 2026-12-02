import { defaultClientConditions, defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

// Set by scripts/test-slot.mjs when several test runs share the machine; otherwise Vitest's default.
const maxWorkers = process.env.MIVRA_TEST_WORKERS ? Number(process.env.MIVRA_TEST_WORKERS) : undefined;

// Resolve workspace packages (@mivra/protocol, @mivra/server/eval-runtime) to their TypeScript source, as tsx does.
export default defineConfig({
  resolve: { conditions: ["@mivra/source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["@mivra/source", ...defaultServerConditions] } },
  test: { include: ["test/**/*.test.ts"], maxWorkers, testTimeout: 60_000 },
});
