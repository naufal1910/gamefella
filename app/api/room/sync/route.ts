import { NextResponse } from "next/server";

import { asIdempotencyKey, asRoomId } from "@/src/domain/types";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { withOperationalLog } from "@/src/lib/observability";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";
import {
  executeRoomSync,
  type RoomSyncResponse,
} from "@/src/features/room/sync";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const errorResponse = (response: Extract<RoomSyncResponse, { ok: false }>) =>
  NextResponse.json(response, {
    status: response.error.code === "UNAUTHENTICATED" ? 401 : 400,
  });

const invalidRequest = () =>
  NextResponse.json(
    {
      ok: false,
      error: {
        code: "INVALID_COMMAND",
        message: "Perintah itu tidak valid.",
        retryable: false,
      },
    },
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

  const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
  const idempotencyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  const currentRoundNumber =
    body.currentRoundNumber === null || body.currentRoundNumber === undefined
      ? null
      : body.currentRoundNumber;
  if (
    roomId === "" ||
    idempotencyKey.trim() === "" ||
    (currentRoundNumber !== null && typeof currentRoundNumber !== "number")
  ) {
    return invalidRequest();
  }

  try {
    const client = await createServerSupabaseClient();
    const actor = await getAuthenticatedAnonymousActor(client);
    if (actor === null) {
      return errorResponse({
        ok: false,
        error: {
          code: "UNAUTHENTICATED",
          message: "Sesi anonim Anda tidak tersedia. Mulai atau gabung lagi.",
          retryable: false,
        },
      });
    }
    const command = {
      type: "room.sync" as const,
      actor,
      idempotencyKey: asIdempotencyKey(idempotencyKey),
      roomId: asRoomId(roomId),
      currentRoundNumber,
    };
    const response = await withOperationalLog(command, () =>
      executeRoomSync(client, command),
    );
    if (!response.ok) {
      return NextResponse.json(response, {
        status: response.error.code === "SERVICE_UNAVAILABLE" ? 503 : 400,
      });
    }
    return NextResponse.json(response, { status: 200 });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Layanan permainan sedang tidak tersedia. Coba lagi.",
          retryable: true,
        },
      },
      { status: 503 },
    );
  }
}
