#!/usr/bin/env node
// Renders a View styled by `border`, by each physical edge shorthand and by `border-color` with a light-dark() colour, in
// the light and the dark scheme, beside `border-top-color` with the same light-dark(), and prints the rules the compiler writes for each.
// Exits 1 while a shorthand keeps its light colour in the dark scheme or its dark style gains a key its light style lacks;
// 0 once every shorthand sets its dark colour on the key its light colour is on, and nothing else; 2 when a step before
// the check fails, runs past its deadline, or a case fails another way (a light colour missing, `border-top-color` wrong).
// Usage: ./reproduce.mjs or node reproduce.mjs (REPRODUCE_STEP_MINUTES sets each step's deadline, 15 minutes unless it names another)
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const suite = "src/__tests__/native/repro-physical-border-light-dark.test.tsx";
const recordFile = path.resolve(".reproduce-record.json");
const stepMinutes = Number(process.env.REPRODUCE_STEP_MINUTES ?? "15");
const windows = process.platform === "win32";
const light = "#2266ee";
const dark = "#66aaff";
// The key each declaration's colour lands on in the light scheme, as React Native names it
const colourKey = {
  "border": "borderColor",
  "border-top": "borderTopColor",
  "border-right": "borderRightColor",
  "border-bottom": "borderBottomColor",
  "border-left": "borderLeftColor",
  // light-dark() on the top and bottom edges, red on the left and right
  "border-color": "borderTopColor",
  "border-top-color": "borderTopColor",
};
const control = "border-top-color";

process.on("exit", () => rmSync(recordFile, { force: true }));

function verdict(code, line) {
  console.log(line);
  process.exit(code);
}

function plainText(text) {
  return text
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split(process.cwd())
    .join(".");
}

function firstLine(text) {
  return (
    plainText(text)
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? "no message"
  );
}

// A colour as six-digit lower-case hex where it is written as hex, else as written
function hex(value) {
  if (typeof value !== "string") return value;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  return (
    short
      ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
      : value
  ).toLowerCase();
}

// Ends the process tree a step started: its process group on macOS and Linux, its tree on Windows.
function endTree(child) {
  try {
    if (windows)
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 60_000,
      });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // The tree has already ended.
  }
}

// Runs a command with its output collected, ending its whole tree once the step's deadline passes.
function run(label, command, args, env = process.env) {
  return new Promise((resolve) => {
    // On Windows the shell finds yarn.cmd and taskkill ends the tree; elsewhere the step leads a process group of its own.
    const options = {
      env,
      detached: !windows,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    };
    const child = windows
      ? spawn([command, ...args].join(" "), { ...options, shell: true })
      : spawn(command, args, options);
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
      if (timedOut)
        verdict(
          2,
          `ERROR: ${label} did not end within ${stepMinutes} minutes, so its process tree was ended`,
        );
      resolve({ code, output });
    });
  });
}

function tail(output) {
  return plainText(output).trimEnd().split("\n").slice(-20).join("\n");
}

const yarnVersion = await run("yarn --version", "yarn", ["--version"]);
if (yarnVersion.code !== 0)
  verdict(2, `ERROR: yarn does not run: ${firstLine(yarnVersion.output)}`);
let revision;
try {
  revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
    timeout: 60_000,
  }).trim();
} catch {
  verdict(2, "ERROR: this is not a git checkout");
}
let version;
try {
  version = JSON.parse(readFileSync("package.json", "utf8")).version;
} catch {
  verdict(2, "ERROR: package.json does not read");
}
console.log(
  `System: ${os.type()} ${os.release()} ${os.arch()}, Node ${process.version}, Yarn ${yarnVersion.output.trim()}, react-native-css ${version} at ${revision}`,
);

const install = await run("yarn install --immutable", "yarn", [
  "install",
  "--immutable",
]);
if (install.code !== 0) {
  console.log(tail(install.output));
  verdict(2, "ERROR: yarn install --immutable failed, so no case ran");
}
console.log("yarn install --immutable: done");

rmSync(recordFile, { force: true });
const test = await run(`yarn test ${suite}`, "yarn", ["test", suite], {
  ...process.env,
  REPRODUCE_RECORD: recordFile,
});
let record;
try {
  record = JSON.parse(readFileSync(recordFile, "utf8"));
} catch {
  record = null;
}
if (
  test.code !== 0 ||
  !Array.isArray(record) ||
  record.length !== Object.keys(colourKey).length
) {
  console.log(tail(test.output));
  verdict(
    2,
    `ERROR: yarn test ${suite} exited ${test.code} and recorded ${Array.isArray(record) ? record.length : "no"} cases`,
  );
}
console.log(`yarn test ${suite}: exit 0, ${record.length} cases`);

const failing = [];
const otherwise = [];
for (const {
  declaration,
  rules,
  light: lightStyle,
  dark: darkStyle,
} of record) {
  const property = declaration.slice(0, declaration.indexOf(":"));
  const key = colourKey[property];
  console.log("");
  console.log(`.card { color-scheme: light dark; ${declaration}; }`);
  console.log("  compiled rules:");
  for (const rule of rules) console.log(`    ${JSON.stringify(rule)}`);
  console.log(`  rendered, light scheme: ${JSON.stringify(lightStyle)}`);
  console.log(`  rendered, dark scheme:  ${JSON.stringify(darkStyle)}`);
  const lightKeys = Object.keys(lightStyle ?? {});
  const added = Object.keys(darkStyle ?? {}).filter(
    (name) => !lightKeys.includes(name),
  );
  const darkColour = hex(darkStyle?.[key]);
  if (hex(lightStyle?.[key]) !== light) {
    otherwise.push(
      `${property} renders ${key} ${JSON.stringify(lightStyle?.[key])} in the light scheme`,
    );
  } else if (darkColour !== dark || added.length > 0) {
    const what = [`${key} ${JSON.stringify(darkStyle?.[key])}`];
    if (added.length > 0) what.push(`adds ${added.join(", ")}`);
    console.log(
      `  dark scheme: ${what.join(", ")}, where ${key} "${dark}" alone is expected`,
    );
    if (property === control) otherwise.push(`${property}: ${what.join(", ")}`);
    else failing.push({ property, key, darkColour, added });
  } else {
    console.log(
      `  dark scheme: ${key} ${JSON.stringify(darkStyle[key])}, as expected`,
    );
  }
}
console.log("");

if (otherwise.length > 0)
  verdict(2, `ERROR: a case fails another way: ${otherwise.join("; ")}`);
if (failing.length > 0) {
  const names = failing.map((item) => item.property).join(", ");
  const allKept = failing.every((item) => item.darkColour === light);
  const kept = allKept
    ? `keep ${light} on their colour key`
    : `set their colour key to ${failing.map((item) => `${item.key} ${JSON.stringify(item.darkColour ?? null)}`).join(", ")}`;
  const keys = [...new Set(failing.flatMap((item) => item.added))].join(", ");
  const added = !keys
    ? ""
    : allKept
      ? `, and their dark colour lands on ${keys} instead`
      : `, and add ${keys}`;
  verdict(
    1,
    `DEFECT: in the dark scheme ${failing.length} of ${Object.keys(colourKey).length - 1} shorthands (${names}) ${kept}${added}, while ${control}: light-dark() switches ${colourKey[control]} to ${dark}`,
  );
}
verdict(
  0,
  `FIXED: in the dark scheme border, the four physical edge shorthands and border-color set ${dark} on the key their light colour is on, and add no key`,
);
