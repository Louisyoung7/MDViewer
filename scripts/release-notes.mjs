import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const changelogPath = resolve(root, "extension/CHANGELOG.md");

const usage = "用法：node scripts/release-notes.mjs [<x.y.z>] [--out <文件>]";

let version = null;
let out = null;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--out" || arg === "-o") {
    out = args[++i];
    if (!out) {
      console.error(usage);
      process.exit(1);
    }
  } else if (!arg.startsWith("-") && !version) {
    version = arg;
  } else {
    console.error(usage);
    process.exit(1);
  }
}

if (!version) {
  version = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
}
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? "")) {
  console.error(`版本号不合法：${version}`);
  process.exit(1);
}

const lines = readFileSync(changelogPath, "utf8").split(/\r?\n/);
const heading = new RegExp(`^##\\s+${version.replace(/\./g, "\\.")}\\s*$`);
const start = lines.findIndex((line) => heading.test(line.trim()));
if (start === -1) {
  console.error(`CHANGELOG 中未找到 ${version} 的段落（期望标题：## ${version}）`);
  process.exit(1);
}

let end = lines.length;
for (let i = start + 1; i < lines.length; i++) {
  if (/^#{1,2}\s+/.test(lines[i])) {
    end = i;
    break;
  }
}

const section = lines
  .slice(start + 1, end)
  .join("\n")
  .trim();
if (!section) {
  console.error(`CHANGELOG 中 ${version} 的段落为空`);
  process.exit(1);
}

const notes = `${section}\n`;
if (out) {
  writeFileSync(resolve(out), notes);
  console.log(`已提取 ${version} 发布说明：${out}（${section.split("\n").length} 行）`);
} else {
  process.stdout.write(notes);
}
