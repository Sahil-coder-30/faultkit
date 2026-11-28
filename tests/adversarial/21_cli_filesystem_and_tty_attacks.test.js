/**
 * @file tests/adversarial/21_cli_filesystem_and_tty_attacks.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 21: CLI FILESYSTEM, MARKER, ARG PARSING & TTY ATTACKS
 * ─────────────────────────────────────────────────────────────────────────────
 * Attacks bin/faultkit.js and bin/faultguard.js:
 *   1. appendFileSafely markers: END before BEGIN, BEGIN without END, CRLF updates, user text preservation
 *   2. Filesystem hazards: directory at target, regular file blocking mkdir, read-only dir
 *   3. Broken symlink traversal attack at target path
 *   4. Argument parsing: --target=UPPER, --target=, --target -f, multiple --target flags
 *   5. faultguard legacy CLI alias across info, help, init --dry-run, unknown commands
 *   6. Fake TTY (stdin.isTTY = true without setRawMode) crash check
 */

"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CLI_PATH = path.resolve(__dirname, "../../bin/faultkit.js");
const LEGACY_CLI_PATH = path.resolve(__dirname, "../../bin/faultguard.js");

let passed = 0;
let failed = 0;
const failures = [];

function assert(condition, testName, context = "") {
  if (condition) {
    console.log(`  ✅  ${testName}`);
    passed++;
  } else {
    console.error(`  ❌  FAILED: ${testName}${context ? `\n      Context: ${context}` : ""}`);
    failed++;
    failures.push({ testName, context });
  }
}

function runCli(args, cwd, script = CLI_PATH) {
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
  });
  return {
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

async function run() {
  console.log("\n🔥 [ADVERSARIAL SUITE 21] CLI Filesystem, Markers, Args & TTY Attacks");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. Shared Instructions Marker Corruption & CRLF Handling ───────────────
  console.log("\n📋 [1] CLAUDE.md / Copilot Marker Corruption & CRLF Updates");
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-markers-"));
    try {
      const claudeMd = path.join(tmp, "CLAUDE.md");

      // 1a. END marker before BEGIN marker without closing END
      fs.writeFileSync(claudeMd, "User header\n<!-- END FAULTKIT INSTRUCTIONS -->\n<!-- BEGIN FAULTKIT INSTRUCTIONS -->\nstale", "utf8");
      const rEndBeforeBegin = runCli(["init", "--target", "claude-md", "--force"], tmp);
      assert(rEndBeforeBegin.status === 0 && rEndBeforeBegin.stdout.includes("[Skipped]"), "END before BEGIN without closing END is safely skipped");
      assert(fs.readFileSync(claudeMd, "utf8").startsWith("User header"), "User content untouched on malformed markers");

      // 1b. CRLF outdated block updated cleanly with --force, preserving prefix & suffix
      fs.writeFileSync(
        claudeMd,
        "# My Project\r\n\r\n<!-- BEGIN FAULTKIT INSTRUCTIONS -->\r\nOLD CONTENT\r\n<!-- END FAULTKIT INSTRUCTIONS -->\r\n\r\n## Custom Footer\r\n",
        "utf8"
      );
      const rNoForce = runCli(["init", "--target", "claude-md"], tmp);
      assert(rNoForce.status === 0 && rNoForce.stdout.includes("[Outdated]"), "Outdated block reported without --force");
      assert(fs.readFileSync(claudeMd, "utf8").includes("OLD CONTENT"), "Outdated block not modified without --force");

      const rForce = runCli(["init", "--target", "claude-md", "--force"], tmp);
      assert(rForce.status === 0 && rForce.stdout.includes("[Updated]"), "Outdated block updated with --force");
      const updated = fs.readFileSync(claudeMd, "utf8");
      assert(updated.includes("# My Project") && updated.includes("## Custom Footer"), "User prefix and footer preserved after update");
      assert(!updated.includes("OLD CONTENT") && updated.includes("ValidationError"), "Updated block has current skill content");

      // 1c. Existing CLAUDE.md without markers requires --force to append
      fs.writeFileSync(claudeMd, "# Existing Notes\nDo not delete.", "utf8");
      const rPlainSkip = runCli(["init", "--target", "claude-md"], tmp);
      assert(rPlainSkip.stdout.includes("[Skipped]"), "Existing CLAUDE.md without markers skipped without --force");
      const rPlainAppend = runCli(["init", "--target", "claude-md", "--force"], tmp);
      assert(rPlainAppend.stdout.includes("[Appended]"), "Existing CLAUDE.md appended with --force");
      const appended = fs.readFileSync(claudeMd, "utf8");
      assert(appended.startsWith("# Existing Notes\nDo not delete.") && appended.includes("<!-- BEGIN FAULTKIT INSTRUCTIONS -->"), "Appended cleanly after existing notes");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ── 2. Filesystem Hazards & Broken Symlink Escape ──────────────────────────
  console.log("\n📋 [2] Filesystem Hazards & Broken Symlink Attacks");
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-fs-"));
    try {
      // 2a. Directory exists at target file path
      const dirAsTarget = path.join(tmp, ".agents", "skills", "faultkit", "SKILL.md");
      fs.mkdirSync(dirAsTarget, { recursive: true });
      const rDir = runCli(["init", "--target", "agents"], tmp);
      assert(rDir.status === 1 && rDir.stderr.includes("not a file"), "Directory at SKILL.md target returns exit code 1 cleanly");

      // 2b. Regular file blocking parent mkdirSync
      const blocked = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-block-"));
      try {
        fs.writeFileSync(path.join(blocked, ".agents"), "blocking file", "utf8");
        const rBlocked = runCli(["init", "--target", "agents"], blocked);
        assert(rBlocked.status === 1 && rBlocked.stderr.includes("init failed"), "File blocking .agents directory fails cleanly with exit code 1");
      } finally {
        fs.rmSync(blocked, { recursive: true, force: true });
      }

      // 2c. Broken symlink pointing outside workspace
      const symDir = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-sym-"));
      const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-outside-"));
      try {
        const outsideTarget = path.join(outsideDir, "escaped.md");
        const linkDir = path.join(symDir, ".agents", "skills", "faultkit");
        fs.mkdirSync(linkDir, { recursive: true });
        fs.symlinkSync(outsideTarget, path.join(linkDir, "SKILL.md"));

        const rSym = runCli(["init", "--target", "agents", "--force"], symDir);
        const escapedCreated = fs.existsSync(outsideTarget);
        assert(
          !escapedCreated,
          "CLI MUST NOT write through a dangling symlink outside the workspace",
          `outsideTarget created: ${escapedCreated}, exit: ${rSym.status}`
        );

        // 2c-bis. Symlink attack on shared instructions targets (CLAUDE.md & .github/copilot-instructions.md)
        const outsideClaude = path.join(outsideDir, "secret-claude.txt");
        fs.writeFileSync(outsideClaude, "DO_NOT_TOUCH", "utf8");
        fs.symlinkSync(outsideClaude, path.join(symDir, "CLAUDE.md"));
        const rClaudeSym = runCli(["init", "--target", "claude-md", "--force"], symDir);
        assert(
          rClaudeSym.status === 1 && fs.readFileSync(outsideClaude, "utf8") === "DO_NOT_TOUCH",
          "appendFileSafely MUST NOT overwrite outside file via CLAUDE.md symlink even with --force",
          `status=${rClaudeSym.status}`
        );

        fs.symlinkSync(outsideDir, path.join(symDir, ".github"));
        const rCopilotDirSym = runCli(["init", "--target", "copilot", "--force"], symDir);
        assert(
          rCopilotDirSym.status === 1 && !fs.existsSync(path.join(outsideDir, "copilot-instructions.md")),
          "appendFileSafely MUST NOT traverse symlinked .github directory",
          `status=${rCopilotDirSym.status}`
        );
      } finally {
        fs.rmSync(symDir, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }

      // 2d. Read-only directory (skip if running as root)
      if (typeof process.getuid !== "function" || process.getuid() !== 0) {
        const roDir = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-ro-"));
        try {
          fs.chmodSync(roDir, 0o555);
          const rRo = runCli(["init", "--target", "agents"], roDir);
          assert(rRo.status === 1, "Read-only working directory exits cleanly with code 1");
        } finally {
          fs.chmodSync(roDir, 0o755);
          fs.rmSync(roDir, { recursive: true, force: true });
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ── 3. Argument Parsing & Legacy faultguard Alias ──────────────────────────
  console.log("\n📋 [3] Argument Parsing & Legacy faultguard Alias");
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-args-"));
    try {
      assert(runCli(["init", "--target="], tmp).status === 1, "--target= empty exits 1");
      assert(runCli(["init", "--target", "-f"], tmp).status === 1, "--target followed by flag exits 1");
      assert(runCli(["init", "--bogus-flag"], tmp).status === 1, "Unknown init flag exits 1");
      assert(runCli(["init", "--target=CLAUDE", "--dry-run"], tmp).status === 0, "--target=CLAUDE case-insensitive succeeds");

      // Multiple --target flags MUST NOT silently drop the earlier target!
      const multiDir = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-multi-"));
      try {
        const rMulti = runCli(["init", "--target", "claude", "--target", "cursor"], multiDir);
        const hasClaude = fs.existsSync(path.join(multiDir, ".claude", "skills", "faultkit", "SKILL.md"));
        const hasCursor = fs.existsSync(path.join(multiDir, ".cursor", "rules", "faultkit.mdc"));
        assert(
          (rMulti.status === 0 && hasClaude && hasCursor) || rMulti.status !== 0,
          "Multiple --target flags MUST either install all targets or reject duplicates (never silently drop first target)",
          `status=${rMulti.status}, hasClaude=${hasClaude}, hasCursor=${hasCursor}`
        );
      } finally {
        fs.rmSync(multiDir, { recursive: true, force: true });
      }

      // Legacy faultguard alias parity
      assert(runCli(["info"], tmp, LEGACY_CLI_PATH).status === 0, "faultguard info exits 0");
      assert(runCli(["help"], tmp, LEGACY_CLI_PATH).status === 0, "faultguard help exits 0");
      assert(runCli(["init", "--dry-run"], tmp, LEGACY_CLI_PATH).status === 0, "faultguard init --dry-run exits 0");
      assert(runCli(["unknown-cmd"], tmp, LEGACY_CLI_PATH).status === 1, "faultguard unknown command exits 1");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ── 4. Interactive Fake TTY Without setRawMode ─────────────────────────────
  console.log("\n📋 [4] Fake TTY Environment Without stdin.setRawMode");
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fk-cli-tty-"));
    try {
      const probe = `
        const { runInit } = require(${JSON.stringify(CLI_PATH)});
        Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
        Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
        process.stdin.setRawMode = undefined;
        Promise.resolve(runInit([])).then(
          (code) => process.exit(typeof code === "number" ? code : 0),
          (err) => { console.error(err); process.exit(99); }
        );
      `;
      const res = spawnSync(process.execPath, ["-e", probe], {
        cwd: tmp,
        encoding: "utf8",
        timeout: 3000,
      });
      const exitCode = res.status === null ? 1 : res.status;
      const stderr = res.stderr || "";
      assert(
        exitCode !== 99 && !stderr.includes("setRawMode is not a function"),
        "TTY mode without stdin.setRawMode MUST NOT crash with unhandled TypeError",
        `exitCode=${exitCode}, stderr=${stderr.trim().split("\n")[0]}`
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 21 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };
