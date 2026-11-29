import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: "postgres://ecomfy:ecomfy@localhost:5432/calls_test",
      RING_TIMEOUT_SECONDS: "1",
      QUEUE_TIMEOUT_SECONDS: "1",
    },
    globalSetup: ["./tests/global-setup.ts"],
    fileParallelism: false,
  },
});