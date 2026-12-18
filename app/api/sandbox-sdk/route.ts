import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sandboxGuide } from "@/lib/sim/sandboxGuide";
import { zipSync } from "fflate";

const files = ["telehub_server.py", "scene.py", "policies.py", "sonic.py", "sonic_planner.py",
  "deploy.yaml", "demo.xml", "vla.yaml", "wbc.yaml", "requirements.txt", "README.md"];

export async function GET() {
  const entries = await Promise.all(files.map(async name => [
    name, await readFile(join(process.cwd(), "sdk/local_sandbox", name)),
  ] as const));
  return new Response(new Uint8Array(zipSync({ ...Object.fromEntries(entries), "contract.md": new TextEncoder().encode(sandboxGuide) })), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="telehub-sandbox-v1.zip"',
    },
  });
}
