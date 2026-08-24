import { NextResponse } from "next/server";

import type { AdvanceRevealCommand } from "@/src/domain/commands";
import { clientSafeError } from "@/src/domain/errors";
import { asIdempotencyKey, asRoomId } from "@/src/domain/types";
import { withOperationalLog } from "@/src/lib/observability";
import {
  executeAdvanceReveal,
  type RoomMutationResponse,
} from "@/src/features/room/commands";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const statusFor = (response: RoomMutationResponse): number => {
  if (response.ok) return 200;
  switch (response.error.code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ROOM_NOT_FOUND":
      return 404;
    case "NOT_ROOM_MEMBER":
      return 403;
    case "NOT_HOST":
    case "ROOM_EXPIRED":
    case "ROOM_CLOSED":
    case "INVALID_STATE":
    case "STALE_STATE":
    case "CURRENT_ROUND_MISMATCH":
    case "IDEMPOTENCY_KEY_REUSED":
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
  if (
    !isRecord(body) ||
    typeof body.roomId !== "string" ||
    typeof body.idempotencyKey !== "string" ||
    typeof body.expectedVersion !== "number" ||
    !Number.isInteger(body.expectedVersion) ||
    body.expectedVersion < 0 ||
    typeof body.currentRoundNumber !== "number" ||
    !Number.isInteger(body.currentRoundNumber) ||
    body.currentRoundNumber < 1 ||
    typeof body.expectedRevealIndex !== "number" ||
    !Number.isInteger(body.expectedRevealIndex) ||
    body.expectedRevealIndex < 0
  ) {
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
    const command: AdvanceRevealCommand = {
      type: "reveal.next_category",
      actor,
      idempotencyKey: asIdempotencyKey(body.idempotencyKey),
      roomId: asRoomId(body.roomId),
      currentRoundNumber: body.currentRoundNumber,
      expectedVersion: body.expectedVersion,
      payload: { expectedRevealIndex: body.expectedRevealIndex },
    };
    const response = await withOperationalLog(command, () =>
      executeAdvanceReveal(client, command),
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
