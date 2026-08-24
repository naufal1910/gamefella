import type { SanitizedSnapshot } from "../../domain/snapshots.js";

export type SnapshotVersioned = {
  readonly room: Pick<SanitizedSnapshot["room"], "version">;
};

export type SnapshotVersionDecision =
  | { readonly kind: "apply"; readonly version: number }
  | { readonly kind: "ignore"; readonly version: number }
  | { readonly kind: "resync"; readonly version: number };

export type InvalidationVersion = number | null;

/**
 * Realtime is only a hint. A snapshot is accepted as UI state only when it is
 * not older than the newest authoritative snapshot already rendered.
 */
export const compareSnapshotVersions = (
  current: SnapshotVersioned | null,
  incoming: SnapshotVersioned,
): SnapshotVersionDecision => {
  const incomingVersion = incoming.room.version;
  const currentVersion = current?.room.version ?? null;

  if (currentVersion !== null && incomingVersion < currentVersion) {
    return { kind: "ignore", version: incomingVersion };
  }

  return { kind: "apply", version: incomingVersion };
};

/**
 * An invalidation never mutates state. It only tells the caller whether an
 * authoritative room.sync should be attempted. Unknown versions remain valid
 * hints because older clients and provider reconnects may omit the version.
 */
export const invalidationNeedsResync = (
  currentVersion: number | null,
  invalidationVersion: InvalidationVersion,
): boolean =>
  invalidationVersion === null ||
  currentVersion === null ||
  invalidationVersion > currentVersion;

export const invalidationHasVersionGap = (
  currentVersion: number | null,
  invalidationVersion: InvalidationVersion,
): boolean =>
  currentVersion !== null &&
  invalidationVersion !== null &&
  invalidationVersion > currentVersion + 1;

export const snapshotVersion = (
  snapshot: SnapshotVersioned | null,
): number | null => snapshot?.room.version ?? null;

/**
 * Small stateful guard used by a browser context. It is deliberately unaware
 * of gameplay fields: only the database-provided room version is compared.
 */
export class RoomSnapshotVersionGuard {
  private latestVersion: number | null = null;

  get version(): number | null {
    return this.latestVersion;
  }

  reset(): void {
    this.latestVersion = null;
  }

  accept(snapshot: SnapshotVersioned): boolean {
    const decision = compareSnapshotVersions(
      this.latestVersion === null
        ? null
        : ({ room: { version: this.latestVersion } } as SnapshotVersioned),
      snapshot,
    );
    if (decision.kind === "ignore") {
      return false;
    }
    this.latestVersion = decision.version;
    return true;
  }
}

// Descriptive aliases keep the boundary easy to discover for callers that do
// not need the class.
export const shouldApplyAuthoritativeSnapshot = (
  current: SnapshotVersioned | null,
  incoming: SnapshotVersioned,
): boolean => compareSnapshotVersions(current, incoming).kind === "apply";

export const shouldResyncForRoomInvalidation = invalidationNeedsResync;
