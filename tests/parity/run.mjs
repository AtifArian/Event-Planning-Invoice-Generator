// usage: node run.mjs <original|path-to-rust-engine>   (commands as JSON lines on stdin)
// "original" needs ORIGINAL_REPO: a checkout of commit 5e49303 (the Electron app) after `npm ci`.
// Sends the same commands to either engine and prints normalized answers.
// "handoff:<engine>" starts on the original and swaps engines at every restart, on the same database.
// "$1" in a command is the 1st id seen, "$snapshot" the last export.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const handoff = process.argv[2].startsWith("handoff:");
const rust = process.argv[2].replace("handoff:", "");
let target = handoff ? "original" : rust;
const dir = mkdtempSync(path.join(tmpdir(), "parity-"));
let input = "";
for await (const chunk of process.stdin) input += chunk;

const start = () => {
  const [cmd, args, env] =
    target === "original"
      ? [createRequire(path.join(process.env.ORIGINAL_REPO, "package.json"))("electron"), [path.join(here, "original.cjs"), dir], { ELECTRON_RUN_AS_NODE: "1" }]
      : [path.resolve(here, "../..", target), [dir], {}];
  const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return { child, lines };
};

const ids = [];
const numbers = [];
const index = (list, value) => (list.includes(value) ? list.indexOf(value) : list.push(value) - 1) + 1;
const recent = (text) => Math.abs(Date.now() - Date.parse(text)) < 36e5;
const normalize = (text) =>
  text
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g, (id) => `<id${index(ids, id)}>`)
    .replace(/\b(WED|BDAY)-(\d{8})-[0-9A-Z]{1,4}\b/g, (all, prefix) => `${prefix}-<number${index(numbers, all)}>`)
    .replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/g, (t) => (recent(`${t.replace(" ", "T")}Z`) ? "<now>" : t))
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (t) => (recent(t) ? "<now-iso>" : t))
    // The original dated payments in UTC; Rust uses the local date, so either counts as today.
    .replaceAll(`"${new Date().toISOString().slice(0, 10)}"`, '"<today>"')
    .replaceAll(`"${new Date().toLocaleDateString("en-CA")}"`, '"<today>"');

// Accounts are new in the Rust app; everything the original had must still be identical.
const NEW = ["account_id", "advance_account_id", "accounts", "transactions"];
const known = (key, value) => (NEW.includes(key) ? undefined : value);

let engine = start();
let snapshot = null;
try {
  for (const line of input.split("\n").filter((l) => l.trim())) {
    const command = JSON.parse(line, (_k, v) =>
      v === "$snapshot" ? snapshot : typeof v === "string" && /^\$\d+$/.test(v) ? ids[v.slice(1) - 1] : v
    );
    if (command.ch === "restart") {
      engine.child.stdin.end();
      await new Promise((resolve) => engine.child.once("close", resolve));
      if (handoff) target = target === "original" ? rust : "original";
      engine = start();
      console.log("restarted");
      continue;
    }
    engine.child.stdin.write(`${JSON.stringify(command)}\n`);
    const { value, done } = await engine.lines.next();
    if (done) throw new Error(`engine stopped at: ${line}`);
    const result = JSON.parse(value);
    if (command.ch === "export:json" && result.ok) snapshot = result.data;
    console.log(`${command.ch} ${normalize(JSON.stringify(result, known))}`);
  }
} finally {
  engine.child.stdin.end();
  await new Promise((resolve) => (engine.child.exitCode === null ? engine.child.once("close", resolve) : resolve()));
  rmSync(dir, { recursive: true, force: true });
}
