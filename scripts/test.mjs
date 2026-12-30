// Runs Vitest from the folder's exact on-disk path. On Windows, Vitest loads itself twice and
// fails when the drive letter is lower case ("c:\"), which is how some terminals open folders.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";

const real = realpathSync.native(join(import.meta.dirname, ".."));
const root = real.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const { status } = spawnSync(
  process.execPath,
  [join(root, "node_modules/vitest/vitest.mjs"), ...process.argv.slice(2)],
  { cwd: root, stdio: "inherit" },
);
process.exitCode = status ?? 1;
