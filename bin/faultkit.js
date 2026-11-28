#!/usr/bin/env node
/**
 * @file bin/faultkit.js
 * @description Safe, non-invasive CLI for FaultKit.
 * Provides `init` command to install AI-agent native skills and instructions
 * into consumer projects (Antigravity, Cursor, Copilot, Claude).
 */

"use strict";

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const PKG_ROOT = path.resolve(__dirname, "..");
const PKG_JSON = JSON.parse(
  fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")
);

const BUNDLED_SKILL_PATH = path.join(
  PKG_ROOT,
  "skills",
  "faultkit",
  "SKILL.md"
);

function printHelp() {
  console.log(`
FaultKit CLI v${PKG_JSON.version}
A framework-agnostic, OpenAPI-compliant custom error handling package.

USAGE:
  npx faultkit <command> [options]

COMMANDS:
  init          Install agent skills and rules into your workspace
  info          Display package architecture and OpenAPI schema summary
  version       Show installed FaultKit version
  help          Show this help message

OPTIONS FOR 'init':
  (no options)  In a terminal, shows a menu to pick your coding agents.
                In CI or a non-interactive shell, auto-detects instead.
  --target <claude|codex|antigravity|agents|cursor|copilot|claude-md|all>
                Skip the menu and configure these agents:
                - claude:      Claude Code skill (.claude/skills/faultkit/SKILL.md)
                - codex:       Codex skill (.agents/skills/faultkit/SKILL.md)
                - antigravity: Antigravity skill (.agents/skills/faultkit/SKILL.md)
                - agents:      Any Agent Skills standard agent (.agents/skills/faultkit/SKILL.md)
                - cursor:    Cursor AI rules (.cursor/rules/faultkit.mdc)
                - copilot:   GitHub Copilot instructions (.github/copilot-instructions.md)
                - claude-md: FaultKit block in CLAUDE.md (always loaded, instead of a skill)
                - all:         agents, claude, cursor and copilot
  -y, --yes     Skip the menu and auto-detect agents from the project layout
  -f, --force   Overwrite existing files without prompting
  --dry-run     Preview changes without creating or writing any files
  -h, --help    Show help for init command

EXAMPLES:
  $ npx faultkit init
  $ npx faultkit init --target claude
  $ npx faultkit init --target cursor
  $ npx faultkit init --target all --force
  $ npx faultkit info
`);
}

function printInfo() {
  console.log(`
FaultKit Architecture & Contract Summary (v${PKG_JSON.version})
─────────────────────────────────────────────────────────────
Package:      ${PKG_JSON.name}
Description:  ${PKG_JSON.description}
License:      ${PKG_JSON.license}
Engines:      Node ${PKG_JSON.engines ? PKG_JSON.engines.node : ">=18.0.0"}

Exported Subpaths:
  - "faultkit"          Core error classes, types, and Grafana/Loki Pino logger
  - "faultkit/express"  Express error middleware factory (isolated peer dependency)
  - "faultkit/logger"   Direct subpath to Pino logger and serialization utilities

Guaranteed OpenAPI Error Shape:
  {
    "success": false,
    "error": {
      "code": "STRING_ENUM",
      "message": "Human-readable message",
      "details": null | Record<string, unknown>,
      "requestId"?: "string"
    },
    "requestId"?: "string"
  }

Agent Skills:
  Install with: npx faultkit init
  - .agents/skills/faultkit/SKILL.md   (Agent Skills standard)
  - .claude/skills/faultkit/SKILL.md   (Claude Code, --target claude)
`);
}

function getBundledSkillContent() {
  if (fs.existsSync(BUNDLED_SKILL_PATH)) {
    return fs.readFileSync(BUNDLED_SKILL_PATH, "utf8");
  }
  // Fallback to .agents/skills if run from source repo
  const altPath = path.join(PKG_ROOT, ".agents", "skills", "faultkit", "SKILL.md");
  if (fs.existsSync(altPath)) {
    return fs.readFileSync(altPath, "utf8");
  }
  throw new Error(`Bundled skill template not found at ${BUNDLED_SKILL_PATH}`);
}

function generateCursorMdc(skillContent) {
  const body = skillContent.replace(/^---[\s\S]*?---\s*/, "");
  return `---
description: FaultKit Error Handling and Pino Logging Guidelines
globs: ["**/*.ts", "**/*.js"]
---

${body}`;
}

function generateCopilotSnippet(skillContent) {
  const body = skillContent.replace(/^---[\s\S]*?---\s*/, "").trim();
  return `<!-- BEGIN FAULTKIT INSTRUCTIONS -->\n# FaultKit Error Handling Guidelines\n\n${body}\n<!-- END FAULTKIT INSTRUCTIONS -->`;
}

function generateClaudeSnippet(skillContent) {
  const body = skillContent.replace(/^---[\s\S]*?---\s*/, "").trim();
  return `<!-- BEGIN FAULTKIT INSTRUCTIONS -->\n# FaultKit Guidelines\n\n${body}\n<!-- END FAULTKIT INSTRUCTIONS -->`;
}

/**
 * Verifies a CLI write/append target is not a symlink (including dangling symlinks)
 * and, if it already exists, is a regular file. Returns `false` after printing an error
 * if writing would be unsafe.
 */
function isSafeTargetPath(targetPath, relPath) {
  // Check relative parent segments inside cwd so symlinked directories (e.g. .github -> /etc) cannot escape.
  const relSegments = relPath && !relPath.startsWith("..") ? relPath.split(path.sep) : [path.basename(targetPath)];
  let cursor = process.cwd();
  for (let i = 0; i < relSegments.length; i++) {
    cursor = path.join(cursor, relSegments[i]);
    try {
      if (fs.lstatSync(cursor).isSymbolicLink()) {
        console.error(`  ❌ [Error]     ${relPath} traverses a symlink; remove it and retry`);
        return false;
      }
    } catch {
      /* segment does not exist yet */
      break;
    }
  }
  if (fs.existsSync(targetPath) && !fs.statSync(targetPath).isFile()) {
    console.error(`  ❌ [Error]     ${relPath} exists but is not a file; remove it and retry`);
    return false;
  }
  return true;
}

function writeFileSafely(targetPath, content, options) {
  const { force, dryRun } = options;
  const relPath = path.relative(process.cwd(), targetPath);

  if (!isSafeTargetPath(targetPath, relPath)) {
    return { status: "error", path: relPath };
  }

  if (fs.existsSync(targetPath)) {
    const existing = fs.readFileSync(targetPath, "utf8");
    if (existing === content) {
      console.log(`  🔹 [Identical] ${relPath} (already up to date)`);
      return { status: "identical", path: relPath };
    }
    if (!force) {
      console.log(`  ⚠️  [Skipped]   ${relPath} (file exists; use --force to overwrite)`);
      return { status: "skipped", path: relPath };
    }
  }

  if (dryRun) {
    console.log(`  🔍 [Dry-Run]   Would write ${relPath}`);
    return { status: "dry-run", path: relPath };
  }

  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(targetPath, content, "utf8");
  console.log(`  ✅ [Created]   ${relPath}`);
  return { status: "created", path: relPath };
}

const BEGIN_MARKER = "<!-- BEGIN FAULTKIT INSTRUCTIONS -->";
const END_MARKER = "<!-- END FAULTKIT INSTRUCTIONS -->";

/**
 * Adds the FaultKit block to a shared instructions file (CLAUDE.md, copilot-instructions.md)
 * without touching the user's own content. An existing block is replaced only with --force.
 */
function appendFileSafely(targetPath, snippet, options) {
  const { force, dryRun } = options;
  const relPath = path.relative(process.cwd(), targetPath);
  const block = snippet.trim();

  if (!isSafeTargetPath(targetPath, relPath)) {
    return { status: "error", path: relPath };
  }

  if (fs.existsSync(targetPath)) {
    const existing = fs.readFileSync(targetPath, "utf8");
    const start = existing.indexOf(BEGIN_MARKER);
    const end = start === -1 ? -1 : existing.indexOf(END_MARKER, start);

    if (start !== -1 && end !== -1) {
      const current = existing.slice(start, end + END_MARKER.length);
      if (current.replace(/\r\n/g, "\n") === block) {
        console.log(`  🔹 [Identical] ${relPath} (instructions already present)`);
        return { status: "identical", path: relPath };
      }
      if (!force) {
        console.log(`  ⚠️  [Outdated]  ${relPath} (FaultKit block is older; use --force to update it)`);
        return { status: "skipped", path: relPath };
      }
      if (dryRun) {
        console.log(`  🔍 [Dry-Run]   Would update the FaultKit block in ${relPath}`);
        return { status: "dry-run", path: relPath };
      }
      const updated = existing.slice(0, start) + block + existing.slice(end + END_MARKER.length);
      fs.writeFileSync(targetPath, updated, "utf8");
      console.log(`  ✅ [Updated]   ${relPath}`);
      return { status: "updated", path: relPath };
    }

    if (start !== -1) {
      console.log(`  ⚠️  [Skipped]   ${relPath} (found a FaultKit start marker without an end marker; fix it manually)`);
      return { status: "skipped", path: relPath };
    }
    if (!force) {
      console.log(`  ⚠️  [Skipped]   ${relPath} (already exists without marker; use --force to append)`);
      return { status: "skipped", path: relPath };
    }
    if (dryRun) {
      console.log(`  🔍 [Dry-Run]   Would append to ${relPath}`);
      return { status: "dry-run", path: relPath };
    }
    const separator = existing.length === 0 || existing.endsWith("\n") ? "\n" : "\n\n";
    fs.appendFileSync(targetPath, separator + block + "\n", "utf8");
    console.log(`  ✅ [Appended]  ${relPath}`);
    return { status: "appended", path: relPath };
  }

  if (dryRun) {
    console.log(`  🔍 [Dry-Run]   Would create ${relPath}`);
    return { status: "dry-run", path: relPath };
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, block + "\n", "utf8");
  console.log(`  ✅ [Created]   ${relPath}`);
  return { status: "created", path: relPath };
}

// Agents offered in the interactive menu. Codex and Antigravity both read .agents/skills.
const AGENT_CHOICES = [
  { id: "claude", label: "Claude Code", file: ".claude/skills/faultkit/SKILL.md", detect: [".claude", "CLAUDE.md"] },
  { id: "codex", label: "Codex", file: ".agents/skills/faultkit/SKILL.md", detect: [".codex", "AGENTS.md"] },
  { id: "antigravity", label: "Antigravity", file: ".agents/skills/faultkit/SKILL.md", detect: [".agent", "GEMINI.md"] },
];

const color = (code) => (text) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = color("2");
const cyan = color("36");
const green = color("32");

/**
 * Arrow-key multi-select menu with no dependencies.
 * Resolves to the picked choices, or null if the user cancels (Esc / Ctrl+C).
 */
function promptAgents(choices, cwd) {
  return new Promise((resolve) => {
    const input = process.stdin;
    const out = process.stdout;
    const selected = choices.map((c) => c.detect.some((f) => fs.existsSync(path.join(cwd, f))));
    let cursor = 0;
    let drawn = 0;

    const render = () => {
      if (drawn) out.write(`\x1b[${drawn}A\x1b[0J`);
      const rows = [
        `${cyan("?")} Which coding agents do you use?`,
        dim("  ↑/↓ move · space select · a all · enter confirm · esc cancel"),
        ...choices.map((c, i) => {
          const pointer = i === cursor ? cyan("❯") : " ";
          const box = selected[i] ? green("◉") : "◯";
          const label = i === cursor ? cyan(c.label.padEnd(12)) : c.label.padEnd(12);
          return `${pointer} ${box} ${label} ${dim(c.file)}`;
        }),
      ];
      out.write(rows.join("\n") + "\n");
      drawn = rows.length;
    };

    const finish = (result) => {
      input.removeListener("keypress", onKey);
      if (input.isTTY) input.setRawMode(false);
      input.pause();
      out.write(`\x1b[${drawn}A\x1b[0J\x1b[?25h`);
      if (result) out.write(`${green("✔")} Agents: ${result.map((c) => c.label).join(", ")}\n`);
      resolve(result);
    };

    const onKey = (str, key = {}) => {
      if ((key.ctrl && key.name === "c") || key.name === "escape") return finish(null);
      if (key.name === "up" || key.name === "k") cursor = (cursor + choices.length - 1) % choices.length;
      else if (key.name === "down" || key.name === "j" || key.name === "tab") cursor = (cursor + 1) % choices.length;
      else if (key.name === "space") selected[cursor] = !selected[cursor];
      else if (str === "a") selected.fill(!selected.every(Boolean));
      else if (key.name === "return") {
        const picked = choices.filter((_, i) => selected[i]);
        // Enter with nothing ticked means "the one under the cursor"
        return finish(picked.length ? picked : [choices[cursor]]);
      }
      render();
    };

    readline.emitKeypressEvents(input);
    input.setRawMode(true);
    input.resume();
    input.on("keypress", onKey);
    out.write("\x1b[?25l");
    render();
  });
}

function runInit(args) {
  const requested = [];
  let force = false;
  let dryRun = false;
  let yes = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--target=")) {
      requested.push(arg.slice("--target=".length).toLowerCase());
    } else if (arg === "--target") {
      if (!args[i + 1] || args[i + 1].startsWith("-")) {
        console.error("Error: --target requires a value.");
        return 1;
      }
      requested.push(args[++i].toLowerCase());
    } else if (arg === "-f" || arg === "--force") {
      force = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "-y" || arg === "--yes") {
      yes = true;
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      return 0;
    } else {
      console.error(`Error: Unknown option '${arg}' for 'init'. Run 'npx faultkit init --help' for usage.`);
      return 1;
    }
  }

  const validTargets = new Set(["auto", "all", "agents", "antigravity", "codex", "claude", "cursor", "copilot", "claude-md"]);
  for (const t of requested) {
    if (!validTargets.has(t)) {
      console.error(`Error: Invalid target '${t}'. Allowed values: claude, codex, antigravity, agents, cursor, copilot, claude-md, all, auto.`);
      return 1;
    }
  }
  if (requested.length === 0) requested.push("auto");

  const cwd = process.cwd();
  const options = { force, dryRun };
  const interactive =
    requested.length === 1 &&
    requested[0] === "auto" &&
    !yes &&
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    typeof process.stdin.setRawMode === "function";

  if (interactive) {
    return promptAgents(AGENT_CHOICES, cwd).then((picked) => {
      if (!picked) {
        console.log("Cancelled. No files were written.");
        return 130;
      }
      return installTargets(new Set(picked.map((c) => c.id)), cwd, options);
    });
  }

  const targets = new Set();
  for (const target of requested) addTargets(targets, target, cwd);
  return installTargets(targets, cwd, options);
}

/** Expands one --target value (including "all" and "auto") into concrete targets. */
function addTargets(targets, target, cwd) {
  if (target === "all") {
    targets.add("agents");
    targets.add("claude");
    targets.add("cursor");
    targets.add("copilot");
  } else if (target === "auto") {
    // Default: Always install the canonical Agent Skill standard
    targets.add("agents");
    // Detect Claude Code
    if (fs.existsSync(path.join(cwd, ".claude"))) {
      targets.add("claude");
    }
    // Detect Cursor
    if (fs.existsSync(path.join(cwd, ".cursor"))) {
      targets.add("cursor");
    }
    // Detect GitHub
    if (fs.existsSync(path.join(cwd, ".github"))) {
      targets.add("copilot");
    }
  } else {
    targets.add(target);
  }
}

function installTargets(targets, cwd, options) {
  console.log(`\n🛡️  Initializing FaultKit AI-Agent Integration...`);
  if (options.dryRun) console.log("   (Dry-Run Mode: No files will be modified)\n");
  else console.log("");

  const skillContent = getBundledSkillContent();
  const results = [];

  // Codex, Antigravity and the Agent Skills standard share one folder, so write it once
  if (targets.has("agents") || targets.has("antigravity") || targets.has("codex")) {
    const dest = path.join(cwd, ".agents", "skills", "faultkit", "SKILL.md");
    results.push(writeFileSafely(dest, skillContent, options));
  }

  if (targets.has("claude")) {
    // Claude Code loads skills from .claude/skills/<name>/SKILL.md on demand
    const dest = path.join(cwd, ".claude", "skills", "faultkit", "SKILL.md");
    results.push(writeFileSafely(dest, skillContent, options));
  }

  if (targets.has("cursor")) {
    const dest = path.join(cwd, ".cursor", "rules", "faultkit.mdc");
    results.push(writeFileSafely(dest, generateCursorMdc(skillContent), options));
  }

  if (targets.has("copilot")) {
    const dest = path.join(cwd, ".github", "copilot-instructions.md");
    results.push(
      appendFileSafely(
        dest,
        generateCopilotSnippet(skillContent),
        options
      )
    );
  }

  if (targets.has("claude-md")) {
    const dest = path.join(cwd, "CLAUDE.md");
    results.push(
      appendFileSafely(
        dest,
        generateClaudeSnippet(skillContent),
        options
      )
    );
  }

  const failed = results.filter((r) => r.status === "error").length;
  const skipped = results.filter((r) => r.status === "skipped").length;

  if (failed > 0) {
    console.error(`\n❌ FaultKit setup finished with ${failed} error(s).\n`);
    return 1;
  }
  console.log("\n✨ FaultKit agent integration setup complete!");
  if (skipped > 0) {
    console.log(`   ${skipped} file(s) were skipped. Re-run with --force to overwrite or update them.`);
  }
  console.log("   AI coding agents can now discover, inspect, and use FaultKit rules.\n");
  return 0;
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === "-h" || command === "--help" || command === "help") {
    printHelp();
    process.exit(0);
  }

  if (command === "-v" || command === "--version" || command === "version") {
    console.log(`v${PKG_JSON.version}`);
    process.exit(0);
  }

  if (command === "info") {
    printInfo();
    process.exit(0);
  }

  if (command === "init") {
    const fail = (err) => {
      const reason = err && err.message ? err.message : String(err);
      console.error(`Error: FaultKit init failed: ${reason}`);
      return 1;
    };
    let result;
    try {
      result = runInit(args.slice(1));
    } catch (err) {
      result = fail(err);
    }
    Promise.resolve(result).catch(fail).then((code) => process.exit(code));
    return;
  }

  console.error(`Unknown command: '${command}'\nRun 'npx faultkit --help' for usage.`);
  process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = {
  main,
  runInit,
  printHelp,
  printInfo,
};
