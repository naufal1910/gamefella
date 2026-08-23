import { globSync, readFileSync } from "node:fs";

const inspectBuiltBundle = process.argv.includes("--built");
const patterns = ["src/**/*.{ts,tsx,js,jsx}", "tests/**/*.{ts,tsx,js,jsx}"];
if (inspectBuiltBundle) {
  patterns.push(".next/static/**/*.{js,css,map}");
}

const files = globSync(patterns, {
  cwd: process.cwd(),
  nodir: true,
});
const forbidden =
  /(?:service_role|SERVICE_ROLE|SUPABASE_SERVICE_ROLE_KEY|NEXT_PUBLIC_SUPABASE_SERVICE_ROLE|secret[_-]?key)/i;
const violations = [];

for (const file of files) {
  let contents;
  try {
    contents = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (forbidden.test(contents)) {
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
  ? "source/test files and built client files"
  : "source/test files";
console.log(`Client-secret scan passed (${files.length} ${scope} scanned).`);
