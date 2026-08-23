import { describe, expect, it } from "vitest";

import { MvpGameService } from "../src/domain/service.js";
import {
  acceptCommand,
  actor,
  createRoom,
  draftCommand,
  joinRoom,
  key,
  revealCommand,
  roomIdFromSuccess,
  startCommand,
  submitCommand,
  success,
  successState,
} from "./helpers.js";

describe("sanitized snapshot privacy contract", () => {
  it("keeps other players' raw/normalized answers and score previews out of answering snapshots", () => {
    const host = actor("host");
    const other = actor("other");
    const service = new MvpGameService({
      roomCodeRandomIndex: () => 0,
      letterRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create");
    const roomId = roomIdFromSuccess(created);
    const joined = joinRoom(
      service,
      other,
      "join",
      created.snapshot.room.code,
      "Other",
    );
    const started = successState(
      service.execute(
        startCommand(host, "start", roomId, joined.snapshot.room.version),
      ),
      "letter_selection",
    );
    const answering = successState(
      service.execute(
        acceptCommand(
          host,
          "accept",
          roomId,
          started.snapshot.room.version,
          started.snapshot.currentRound.candidateLetter,
        ),
      ),
      "answering",
    );
    const categoryId = String(answering.snapshot.categories[0]?.id);
    const hostDraft = successState(
      service.execute(
        draftCommand(
          host,
          "host-draft",
          roomId,
          answering.snapshot.room.version,
          {
            [categoryId]: "<script>Jeruk</script>",
          },
        ),
      ),
      "answering",
    );
    const hostSubmitted = successState(
      service.execute(
        submitCommand(
          host,
          "host-submit",
          roomId,
          hostDraft.snapshot.room.version,
        ),
      ),
      "answering",
    );

    const otherSnapshot = success(
      service.execute({
        type: "room.sync",
        actor: other,
        idempotencyKey: key("sync-other"),
        roomId,
        currentRoundNumber: 1,
        expectedVersion: null,
        payload: {},
      }),
    ).snapshot;

    expect(otherSnapshot.state).toBe("answering");
    if (otherSnapshot.state !== "answering") {
      throw new Error("Expected answering snapshot");
    }
    expect(
      otherSnapshot.ownSubmission.answers.every(
        (answer) => answer.rawValue === "",
      ),
    ).toBe(true);
    expect(
      otherSnapshot.players.find((player) => player.displayName === "Host"),
    ).not.toHaveProperty("answers");
    expect(
      otherSnapshot.players.find((player) => player.displayName === "Host"),
    ).not.toHaveProperty("rawValue");
    expect(
      otherSnapshot.players.find((player) => player.displayName === "Host"),
    ).not.toHaveProperty("normalizedValue");
    expect(
      otherSnapshot.players.find((player) => player.displayName === "Host"),
    ).not.toHaveProperty("score");
    expect(otherSnapshot).not.toHaveProperty("groups");
    expect(otherSnapshot).not.toHaveProperty("categoryScores");
    expect(JSON.stringify(otherSnapshot)).not.toContain("Jeruk");
    expect(JSON.stringify(otherSnapshot)).not.toContain("script");
    expect(JSON.stringify(otherSnapshot)).not.toContain("totalScore");
    expect(hostDraft.snapshot).toHaveProperty("ownSubmission");
  });

  it("returns the latest authoritative snapshot when a sync key is reused", () => {
    const host = actor("host");
    const other = actor("other");
    const service = new MvpGameService({ roomCodeRandomIndex: () => 0 });
    const created = createRoom(service, host, "create");
    const roomId = roomIdFromSuccess(created);
    const syncCommand = {
      type: "room.sync" as const,
      actor: host,
      idempotencyKey: key("reused-sync"),
      roomId,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: {},
    };

    const initialSync = success(service.execute(syncCommand));
    const joined = joinRoom(
      service,
      other,
      "join",
      created.snapshot.room.code,
      "Other",
    );
    const refreshedSync = success(service.execute(syncCommand));

    expect(refreshedSync.replayed).toBe(false);
    expect(refreshedSync.snapshot.room.version).toBe(
      joined.snapshot.room.version,
    );
    expect(refreshedSync.snapshot.room.version).toBeGreaterThan(
      initialSync.snapshot.room.version,
    );
  });

  it("reveals only the indexed category and never leaks future category data", () => {
    const host = actor("host");
    const other = actor("other");
    const service = new MvpGameService({
      roomCodeRandomIndex: () => 0,
      letterRandomIndex: () => 0,
    });
    const created = createRoom(service, host, "create", [
      "Buah",
      "Hewan",
      "Negara",
    ]);
    const roomId = roomIdFromSuccess(created);
    const joined = joinRoom(
      service,
      other,
      "join",
      created.snapshot.room.code,
      "Other",
    );
    const started = successState(
      service.execute(
        startCommand(host, "start", roomId, joined.snapshot.room.version),
      ),
      "letter_selection",
    );
    const answering = successState(
      service.execute(
        acceptCommand(
          host,
          "accept",
          roomId,
          started.snapshot.room.version,
          started.snapshot.currentRound.candidateLetter,
        ),
      ),
      "answering",
    );
    const [fruit, animal, country] = answering.snapshot.categories.map(
      (category) => String(category.id),
    );
    let latest = successState(
      service.execute(
        draftCommand(
          host,
          "host-draft",
          roomId,
          answering.snapshot.room.version,
          {
            [fruit as string]: "Jeruk",
            [animal as string]: "Kucing",
            [country as string]: "Indonesia",
          },
        ),
      ),
      "answering",
    );
    latest = successState(
      service.execute(
        draftCommand(
          other,
          "other-draft",
          roomId,
          latest.snapshot.room.version,
          {
            [fruit as string]: "Jeruk",
            [animal as string]: "Anjing",
            [country as string]: "Jepang",
          },
        ),
      ),
      "answering",
    );
    latest = successState(
      service.execute(
        submitCommand(
          host,
          "host-submit",
          roomId,
          latest.snapshot.room.version,
        ),
      ),
      "answering",
    );
    latest = successState(
      service.execute(
        submitCommand(
          other,
          "other-submit",
          roomId,
          latest.snapshot.room.version,
        ),
      ),
      "answering",
    );
    const revealed = successState(
      service.execute(
        revealCommand(host, "reveal", roomId, latest.snapshot.room.version),
      ),
      "reveal",
    );

    expect(revealed.snapshot.state).toBe("reveal");
    if (revealed.snapshot.state !== "reveal") {
      throw new Error("Expected reveal snapshot");
    }
    expect(revealed.snapshot.currentRevealIndex).toBe(0);
    expect(revealed.snapshot.currentCategory.id).toBe(fruit);
    expect(JSON.stringify(revealed.snapshot)).toContain("Jeruk");
    expect(JSON.stringify(revealed.snapshot)).not.toContain("Kucing");
    expect(JSON.stringify(revealed.snapshot)).not.toContain("Indonesia");
    expect(revealed.snapshot).not.toHaveProperty("categories");
    expect(revealed.snapshot).not.toHaveProperty("leaderboard");
  });
});
