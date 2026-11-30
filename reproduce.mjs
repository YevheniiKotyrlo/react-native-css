// Runs one jest suite from each folder of src/__tests__ with the NODE_OPTIONS that the contributor docs name, then without
// it, and lists the lines of the Markdown files that name the flag or its warning.
// Exits 1 while a Markdown file names --experimental-vm-modules or its "ExperimentalWarning: VM Modules" warning and the
// suites fail to run under the flag with "Must use import to load ES Module" while they pass without it; 0 once no Markdown
// file names either, or the suites pass under the flag too; 2 when a step before the check fails, runs past its deadline, or
// a suite fails another way.
// Usage: node reproduce.mjs (REPRODUCE_STEP_MINUTES sets each step's deadline, 15 minutes unless it names another)
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import os from "node:os";

const flag = "--experimental-vm-modules";
const warning = "ExperimentalWarning: VM Modules";
const sign = "Must use import to load ES Module";
const stepMinutes = Number(process.env.REPRODUCE_STEP_MINUTES ?? "15");
const windows = process.platform === "win32";
const results = { flag: ".reproduce-flag.json", plain: ".reproduce-plain.json" };

process.on("exit", () => {
  for (const file of Object.values(results)) rmSync(file, { force: true });
});

function verdict(code, line) {
  console.log(line);
  process.exit(code);
}

function plainText(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, "").split(process.cwd()).join(".");
}

// The first line of a message past jest's "● …" heading
function firstLine(text) {
  const lines = plainText(text).split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => !line.startsWith("●")) ?? lines[0] ?? "no message";
}

// Runs git and returns what it printed, or null when it exits with another status than those listed in `accepted`.
function git(args, accepted = [0]) {
  try {
    return execFileSync("git", args, { encoding: "utf8", timeout: stepMinutes * 60_000 });
  } catch (error) {
    return accepted.includes(error.status) ? (error.stdout ?? "") : null;
  }
}

// Ends the process tree a step started: its process group on macOS and Linux, its tree on Windows.
function endTree(child) {
  try {
    if (windows) execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", timeout: 60_000 });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // The tree has already ended.
  }
}

// Runs a command with its output collected, ending its whole tree once the step's deadline passes.
function run(label, command, args, env = process.env) {
  return new Promise((resolve) => {
    // On Windows the shell finds yarn.cmd and taskkill ends the tree; elsewhere the step leads a process group of its own.
    const options = { env, detached: !windows, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };
    const child = windows ? spawn([command, ...args].join(" "), { ...options, shell: true }) : spawn(command, args, options);
    let output = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      endTree(child);
    }, stepMinutes * 60_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: `${output}${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) verdict(2, `ERROR: ${label} did not end within ${stepMinutes} minutes, so its process tree was ended`);
      resolve({ code, output });
    });
  });
}

function readResult(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function suiteName(path) {
  return path.split("\\").join("/").replace(/^.*\/src\/__tests__\//, "");
}

const yarnVersion = await run("yarn --version", "yarn", ["--version"]);
if (yarnVersion.code !== 0) verdict(2, `ERROR: yarn does not run: ${firstLine(yarnVersion.output)}`);
const revision = git(["rev-parse", "--short", "HEAD"]);
if (revision === null) verdict(2, "ERROR: this is not a git checkout");
console.log(
  `System: ${os.type()} ${os.release()} ${os.arch()}, Node ${process.version}, Yarn ${yarnVersion.output.trim()}, react-native-css ${revision.trim()}`,
);

let testScript;
try {
  testScript = JSON.parse(readFileSync("package.json", "utf8")).scripts.test;
} catch {
  verdict(2, "ERROR: package.json does not read");
}
console.log(`package.json "test": ${JSON.stringify(testScript)}`);

const named = git(["grep", "-n", "-I", "-F", "-e", flag, "-e", warning, "--", "*.md"], [0, 1]);
if (named === null) verdict(2, "ERROR: git grep failed");
const docLines = named.split("\n").filter(Boolean);
console.log(`Markdown lines naming ${flag} or "${warning}": ${docLines.length}`);
for (const line of docLines) console.log(`  ${line}`);

const install = await run("yarn install --immutable", "yarn", ["install", "--immutable"]);
if (install.code !== 0) {
  console.log(plainText(install.output).trimEnd().split("\n").slice(-15).join("\n"));
  verdict(2, "ERROR: yarn install --immutable failed, so no suite ran");
}
console.log("yarn install --immutable: done");

const listed = git(["ls-files", "src/__tests__"]);
if (listed === null) verdict(2, "ERROR: git cannot list src/__tests__");
const firstPerFolder = new Map();
for (const file of listed.split("\n").filter((path) => /\.test\.[cm]?[jt]sx?$/.test(path)).sort()) {
  const folder = file.split("/")[2];
  if (!firstPerFolder.has(folder)) firstPerFolder.set(folder, file);
}
const suites = [...firstPerFolder.values()];
if (suites.length === 0) verdict(2, "ERROR: src/__tests__ holds no test file");
console.log(`Suites, the first of each folder of src/__tests__: ${suites.length}`);
for (const suite of suites) console.log(`  ${suite}`);

const withoutOptions = { ...process.env };
delete withoutOptions.NODE_OPTIONS;
const runs = [
  { key: "flag", label: `NODE_OPTIONS="${flag}" yarn test`, env: { ...process.env, NODE_OPTIONS: flag } },
  { key: "plain", label: "yarn test", env: withoutOptions },
];
const read = {};
for (const { key, label, env } of runs) {
  rmSync(results[key], { force: true });
  const ran = await run(label, "yarn", ["test", ...suites, "--json", `--outputFile=${results[key]}`], env);
  const result = readResult(results[key]);
  if (result === null) {
    console.log(plainText(ran.output).trimEnd().split("\n").slice(-15).join("\n"));
    verdict(2, `ERROR: ${label} wrote no result (exit ${ran.code}), so its suites did not run`);
  }
  console.log(
    `${label}: exit ${ran.code}, ${result.numFailedTestSuites} of ${result.numTotalTestSuites} suites failed, ${result.numPassedTests} of ${result.numTotalTests} tests passed`,
  );
  const files = [...result.testResults].sort((a, b) => suiteName(a.name).localeCompare(suiteName(b.name)));
  for (const file of files) {
    const tests = file.assertionResults.length;
    const passed = file.assertionResults.filter((assertion) => assertion.status === "passed").length;
    const detail = file.status === "passed" ? `${passed} of ${tests} tests passed` : firstLine(file.message);
    console.log(`  ${file.status} ${suiteName(file.name)}: ${detail}`);
  }
  read[key] = result;
}

const plainFailed = read.plain.testResults.filter((file) => file.status !== "passed");
if (plainFailed.length > 0) {
  verdict(2, `ERROR: without NODE_OPTIONS, ${plainFailed.length} of ${suites.length} suites fail too: ${plainFailed.map((file) => suiteName(file.name)).join(", ")}`);
}
if (docLines.length === 0) verdict(0, `FIXED: no Markdown file names ${flag} or "${warning}"`);
const flagFailed = read.flag.testResults.filter((file) => file.status !== "passed");
if (flagFailed.length === 0) verdict(0, `FIXED: all ${suites.length} suites pass under NODE_OPTIONS="${flag}" as well`);
const otherwise = flagFailed.filter((file) => !plainText(file.message).includes(sign));
if (otherwise.length > 0) {
  verdict(2, `ERROR: under NODE_OPTIONS="${flag}", ${otherwise.length} suites fail another way: ${otherwise.map((file) => `${suiteName(file.name)}: ${firstLine(file.message)}`).join("; ")}`);
}
verdict(
  1,
  `DEFECT: ${docLines.length} Markdown lines name ${flag} or its warning, and under NODE_OPTIONS="${flag}" ${flagFailed.length} of ${suites.length} suites fail to run with "${sign}" while all ${suites.length} pass without it`,
);
