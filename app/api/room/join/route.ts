import { NextResponse } from "next/server";

import type { JoinRoomCommand } from "@/src/domain/commands";
import { clientSafeError } from "@/src/domain/errors";
import { asIdempotencyKey } from "@/src/domain/types";
import { withOperationalLog } from "@/src/lib/observability";
import {
  executeRoomJoin,
  type RoomMutationResponse,
} from "@/src/features/room/commands";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const statusFor = (response: RoomMutationResponse): number => {
  if (response.ok) {
    return 200;
  }
  switch (response.error.code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ROOM_NOT_FOUND":
      return 404;
    case "ROOM_FULL":
    case "ROOM_CLOSED":
    case "ROOM_EXPIRED":
    case "GAME_ALREADY_STARTED":
    case "PLAYER_NAME_TAKEN":
    case "PLAYER_ALREADY_IN_ROOM":
      return 409;
    case "SERVICE_UNAVAILABLE":
      return 503;
    case "RATE_LIMITED":
      return 429;
    default:
      return 400;
  }
};

const invalidRequest = () =>
  NextResponse.json(
    { ok: false, error: clientSafeError("INVALID_COMMAND") },
    { status: 400 },
  );

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return invalidRequest();
  }
  if (!isRecord(body) || typeof body.idempotencyKey !== "string") {
    return invalidRequest();
  }

  try {
    const client = await createServerSupabaseClient();
    const actor = await getAuthenticatedAnonymousActor(client);
    if (actor === null) {
      const response: RoomMutationResponse = {
        ok: false,
        error: clientSafeError("UNAUTHENTICATED"),
      };
      return NextResponse.json(response, { status: 401 });
    }
    const command: JoinRoomCommand = {
      type: "room.join",
      actor,
      idempotencyKey: asIdempotencyKey(body.idempotencyKey),
      roomId: null,
      currentRoundNumber: null,
      expectedVersion: null,
      payload: {
        roomCode: body.roomCode as string,
        displayName: body.displayName as string,
      },
    };
    const response = await withOperationalLog(command, () =>
      executeRoomJoin(client, command),
    );
    return NextResponse.json(response, { status: statusFor(response) });
  } catch {
    const response: RoomMutationResponse = {
      ok: false,
      error: clientSafeError("SERVICE_UNAVAILABLE"),
    };
    return NextResponse.json(response, { status: 503 });
  }
}
