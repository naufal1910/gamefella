import { describe, expect, it } from "vitest";

import {
  compareSnapshotVersions,
  invalidationHasVersionGap,
  invalidationNeedsResync,
  RoomSnapshotVersionGuard,
} from "../src/features/room/version";

const snapshot = (version: number) => ({ room: { version } });

describe("authoritative room version handling", () => {
  it("ignores older snapshots and accepts equal/newer authoritative snapshots", () => {
    expect(compareSnapshotVersions(snapshot(4), snapshot(3))).toEqual({
      kind: "ignore",
      version: 3,
    });
    expect(compareSnapshotVersions(snapshot(4), snapshot(4))).toEqual({
      kind: "apply",
      version: 4,
    });
    expect(compareSnapshotVersions(snapshot(4), snapshot(7))).toEqual({
      kind: "apply",
      version: 7,
    });
  });

  it("treats invalidations as hints and detects version gaps", () => {
    expect(invalidationNeedsResync(4, 4)).toBe(false);
    expect(invalidationNeedsResync(4, 3)).toBe(false);
    expect(invalidationNeedsResync(4, 5)).toBe(true);
    expect(invalidationNeedsResync(4, null)).toBe(true);
    expect(invalidationHasVersionGap(4, 6)).toBe(true);
    expect(invalidationHasVersionGap(4, 5)).toBe(false);
  });

  it("keeps a browser context monotonic across duplicate and stale deliveries", () => {
    const guard = new RoomSnapshotVersionGuard();
    expect(guard.accept(snapshot(2))).toBe(true);
    expect(guard.accept(snapshot(2))).toBe(true);
    expect(guard.accept(snapshot(1))).toBe(false);
    expect(guard.accept(snapshot(3))).toBe(true);
    expect(guard.version).toBe(3);
  });
});
