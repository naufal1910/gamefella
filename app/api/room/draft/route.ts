import { NextResponse } from "next/server";

import type { UpdateDraftCommand } from "@/src/domain/commands";
import { clientSafeError } from "@/src/domain/errors";
import { asIdempotencyKey, asRoomId } from "@/src/domain/types";
import { withOperationalLog } from "@/src/lib/observability";
import {
  executeAnswerUpdateDraft,
  type RoomMutationResponse,
} from "@/src/features/room/commands";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const answerMap = (value: unknown): Readonly<Record<string, string>> | null => {
  if (!isRecord(value)) {
    return null;
  }
  const entries = Object.entries(value);
  if (entries.some(([, answer]) => typeof answer !== "string")) {
    return null;
  }
  return Object.fromEntries(entries) as Record<string, string>;
};

const statusFor = (response: RoomMutationResponse): number => {
  if (response.ok) {
    return 200;
  }
  switch (response.error.code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ROOM_NOT_FOUND":
      return 404;
    case "NOT_ROOM_MEMBER":
      return 403;
    case "ROOM_EXPIRED":
    case "ROOM_CLOSED":
    case "INVALID_STATE":
    case "STALE_STATE":
    case "CURRENT_ROUND_MISMATCH":
    case "SUBMISSION_LOCKED":
    case "ROUND_ALREADY_REVEALED":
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

  if (!isRecord(body)) {
    return invalidRequest();
  }
  const answers = answerMap(body.answers);
  if (
    typeof body.roomId !== "string" ||
    typeof body.idempotencyKey !== "string" ||
    typeof body.expectedVersion !== "number" ||
    !Number.isInteger(body.expectedVersion) ||
    body.expectedVersion < 0 ||
    typeof body.currentRoundNumber !== "number" ||
    !Number.isInteger(body.currentRoundNumber) ||
    body.currentRoundNumber < 1 ||
    answers === null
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
    const command: UpdateDraftCommand = {
      type: "answer.update_draft",
      actor,
      idempotencyKey: asIdempotencyKey(body.idempotencyKey),
      roomId: asRoomId(body.roomId),
      currentRoundNumber: body.currentRoundNumber,
      expectedVersion: body.expectedVersion,
      payload: { answers },
    };
    const response = await withOperationalLog(command, () =>
      executeAnswerUpdateDraft(client, command),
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
