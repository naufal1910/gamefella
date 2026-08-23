import { readFileSync } from "node:fs";
import { globSync } from "node:fs";

const files = globSync("{src,tests}/**/*.{ts,tsx,js,jsx}", {
  cwd: process.cwd(),
});
const forbidden =
  /(?:service_role|SERVICE_ROLE|SUPABASE_SERVICE_ROLE_KEY|NEXT_PUBLIC_SUPABASE_SERVICE_ROLE|secret[_-]?key)/i;
const violations = [];

for (const file of files) {
  const contents = readFileSync(file, "utf8");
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

console.log(
  `Client-secret scan passed (${files.length} source/test files scanned).`,
);
