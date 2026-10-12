// Builds the app against the local Supabase mock (never the real project).
// Process env takes precedence over .env.local, so the real keys are unused.
// Run `npm run build` afterwards to restore a normal production build.

import { spawnSync } from "node:child_process";
import { MOCK_ENV } from "./harness.mjs";

const result = spawnSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], {
  env: { ...process.env, ...MOCK_ENV },
  stdio: "inherit",
});
process.exit(result.status ?? 1);
