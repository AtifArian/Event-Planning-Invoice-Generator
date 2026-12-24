// Replays everything recorded from the old Electron app against the Rust engine. Every answer must match.
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cases = path.resolve(here, "../../rust/app-cases");
execFileSync("cargo", ["build", "--quiet", "--example", "parity", "--manifest-path", path.resolve(here, "../../src-tauri/Cargo.toml")], { stdio: "inherit" });
const engine = `src-tauri/target/debug/examples/parity${process.platform === "win32" ? ".exe" : ""}`;
const lines = (file) => readFileSync(path.join(cases, file), "utf8").replaceAll("\r\n", "\n").trimEnd().split("\n");

const names = readdirSync(cases).filter((file) => file.endsWith(".stdin")).map((file) => file.slice(0, -6));
async function matches(name, report) {
  const child = spawn(process.execPath, [path.join(here, "run.mjs"), engine], { stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.end(readFileSync(path.join(cases, `${name}.stdin`)));
  let output = "";
  for await (const chunk of child.stdout) output += chunk;
  const [got, want] = [output.trimEnd().split("\n"), lines(`${name}.stdout`)];
  const at = want.findIndex((line, i) => line !== got[i]);
  if (at < 0 && got.length === want.length) return true;
  if (report) console.error(`${name}, step ${at + 1}\n  original: ${want[at]}\n  rust:     ${got[at]}`);
  return false;
}
const results = await Promise.all(
  names.map(async (name) => {
    // Lists are sorted by a time in whole seconds, so a run that crosses a second can differ from the recording.
    // A real difference fails every time.
    for (let tries = 1; tries < 4; tries++) if (await matches(name, tries === 3)) return true;
    return false;
  })
);
const passed = results.filter(Boolean).length;
console.log(`${passed} of ${names.length} recorded scenarios match the original`);
if (!names.length || passed < names.length) process.exit(1);
