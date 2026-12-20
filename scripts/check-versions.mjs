import { readFileSync } from "node:fs";

const root = JSON.parse(readFileSync("package.json", "utf8"));
const extension = JSON.parse(readFileSync("extension/package.json", "utf8"));

if (root.version !== extension.version) {
  console.error(
    `版本不一致：package.json (${root.version}) 与 extension/package.json (${extension.version})`,
  );
  process.exit(1);
}

const ref = process.env.GITHUB_REF_NAME;
if (ref?.startsWith("v") && ref.slice(1) !== extension.version) {
  console.error(`tag ${ref} 与版本号 ${extension.version} 不一致`);
  process.exit(1);
}

console.log(`版本一致：${extension.version}`);
