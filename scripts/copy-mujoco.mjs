import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkgDir = join(root, "node_modules", "@mujoco", "mujoco");
const destDir = join(root, "public", "mujoco");

if (!existsSync(join(pkgDir, "mujoco.wasm"))) {
  console.error("[copy-mujoco] wasm not found, run npm install first");
  process.exit(1);
}

mkdirSync(destDir, { recursive: true });

for (const file of ["mujoco.wasm", "mujoco.js"]) {
  const src = join(pkgDir, file);
  const dest = join(destDir, file);
  if (!existsSync(dest) || statSync(dest).size !== statSync(src).size) {
    copyFileSync(src, dest);
    console.log(`[copy-mujoco] copied ${file} to public/mujoco`);
  }
}
