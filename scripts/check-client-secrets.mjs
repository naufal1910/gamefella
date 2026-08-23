import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";

const inspectBuiltBundle = process.argv.includes("--built");
const trackedFiles = execFileSync("git", ["ls-files", "-z"], {
  encoding: "utf8",
})
  .split("\0")
  .filter((file) => file && file !== "scripts/check-client-secrets.mjs");
const builtFiles = inspectBuiltBundle
  ? globSync(
      [
        ".next/static/**/*.{js,css,map,json}",
        ".next/server/app/**/*.{html,rsc,js,json}",
        ".next/server/pages/**/*.{html,js,json}",
      ],
      { cwd: process.cwd(), nodir: true },
    )
  : [];
const files = [...new Set([...trackedFiles, ...builtFiles])];
const credentialFormats = [
  /\bsb_secret_[A-Za-z0-9_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];
const forbiddenCredentialName =
  /NEXT_PUBLIC_[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE|SERVICE_ROLE)/i;
const credentialAssignment =
  /\b(?:password|passwd|auth[_-]?token|access[_-]?token|refresh[_-]?token|api[_-]?key|secret(?:[_-]?key)?|database[_-]?(?:url|password)|jwt)\b\s*[:=]\s*["']?([^"'\s,;}]+)/gi;
const publicBoundaryAssignment =
  /\b(?:NEXT_PUBLIC_SUPABASE_URL|NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)\b\s*[:=]/;

const looksLikeSecretValue = (value) => {
  if (
    /^(?:env\(|process\.env\.|import\.meta\.env\.)/.test(value) ||
    /(?:replace|example|placeholder|changeme|your[-_])/i.test(value)
  ) {
    return false;
  }
  return value.length >= 20 && /[A-Za-z]/.test(value) && /[0-9]/.test(value);
};

const violations = [];
for (const file of files) {
  let contents;
  try {
    contents = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (contents.includes("\0")) {
    continue;
  }

  let violated =
    forbiddenCredentialName.test(contents) ||
    credentialFormats.some((pattern) => pattern.test(contents));
  credentialAssignment.lastIndex = 0;
  for (const match of contents.matchAll(credentialAssignment)) {
    const lineStart = contents.lastIndexOf("\n", match.index) + 1;
    const lineEnd = contents.indexOf("\n", match.index);
    const line = contents.slice(
      lineStart,
      lineEnd === -1 ? contents.length : lineEnd,
    );
    if (!publicBoundaryAssignment.test(line) && looksLikeSecretValue(match[1])) {
      violated = true;
      break;
    }
  }
  if (violated) {
    violations.push(file);
  }
}

if (violations.length > 0) {
  console.error(
    `Potential client-secret material found in: ${violations.join(", ")}`,
  );
  process.exit(1);
}

const scope = inspectBuiltBundle
  ? "tracked files and generated browser output"
  : "tracked files";
console.log(`Client-secret scan passed (${files.length} ${scope} scanned).`);
