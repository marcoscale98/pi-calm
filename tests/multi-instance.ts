/**
 * Regression check: several copies of the extension in one Pi process.
 *
 * Pi can run the extension factory more than once in the same process
 * (reload, session replacement, in-process agents). Each run loads its own
 * copy of the modules, while the transcript patches live once per process.
 * Whatever `/calm` toggles must be what the patched transcript obeys.
 *
 * Run: node --experimental-strip-types tests/multi-instance.ts
 */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const scratch = mkdtempSync(join(root, "tests", ".instances-"));
const preferencePath = join(mkdtempSync(join(tmpdir(), "pi-calm-")), "calm");
process.env.PI_CALM_PREFERENCE_PATH = preferencePath;
writeFileSync(preferencePath, "on\n");

type Handler = (...args: never[]) => unknown;

function loose(): any {
  const target = () => undefined;
  return new Proxy(target, {
    get: (_t, key) => (key === "getToolsExpanded" ? () => false : loose()),
    apply: () => undefined,
  });
}

async function loadInstance(name: string) {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(root, "extensions", "calm"), dir, { recursive: true });
  const module = await import(pathToFileURL(join(dir, "index.ts")).href);

  const handlers = new Map<string, Handler>();
  const commands = new Map<string, { handler: Handler }>();
  const pi = new Proxy(
    {
      on: (event: string, handler: Handler) => handlers.set(event, handler),
      registerCommand: (id: string, def: { handler: Handler }) =>
        commands.set(id, def),
      events: { emit: () => undefined },
    },
    { get: (target: any, key) => target[key] ?? loose() },
  );
  module.default(pi);
  const ctx = { hasUI: false, ui: loose() };
  await handlers.get("session_start")?.(...([{}, ctx] as never[]));
  return {
    command: (args: string) =>
      commands.get("calm")!.handler(...([args, ctx] as never[])),
  };
}

function toolRowIsVisible(): boolean {
  const patch = (globalThis as any)[
    Symbol.for("pi-calm:tool-execution-layout:pi-0.81.1")
  ];
  return patch.isToolCallVisible("bash", {});
}

try {
  // The user's session, then a second copy of the extension in the same
  // process (the shape of an in-process agent or a reload).
  const user = await loadInstance("user-session");
  await loadInstance("other-copy");
  assert.equal(toolRowIsVisible(), false, "Calm on hides tool rows");

  await user.command("off");
  assert.equal(
    toolRowIsVisible(),
    true,
    "/calm off must show tool rows, whichever copy ran last",
  );

  await user.command("on");
  assert.equal(toolRowIsVisible(), false, "/calm on hides them again");
  console.log("multi-instance: ok");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
