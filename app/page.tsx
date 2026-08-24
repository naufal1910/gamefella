import { Launcher } from "./launcher";
import { browserFixture } from "./browser-fixtures";

export default async function HomePage({
  searchParams,
}: {
  readonly searchParams: Promise<{ fixture?: string }>;
}) {
  const requestedFixture = (await searchParams).fixture;
  const fixture = browserFixture(requestedFixture);
  const loading =
    process.env.NODE_ENV !== "production" && requestedFixture === "loading";
  return (
    <main className="flex min-h-[100dvh] w-full items-start justify-center overflow-x-hidden px-3 py-4 sm:items-center sm:px-6 sm:py-10">
      <Launcher
        fixture={fixture}
        initialSessionStatus={loading ? { kind: "loading" } : undefined}
      />
    </main>
  );
}
