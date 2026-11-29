import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: "postgres://ecomfy:ecomfy@localhost:5432/calls_test",
    },
    globalSetup: ["./tests/global-setup.ts"],
    fileParallelism: false,
  },
});