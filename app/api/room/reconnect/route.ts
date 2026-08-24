import { NextResponse } from "next/server";

import { clientSafeError } from "@/src/domain/errors";
import { asIdempotencyKey, asRoomId } from "@/src/domain/types";
import { executeReconnectSession } from "@/src/features/room/commands";
import { withOperationalLog } from "@/src/lib/observability";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const statusFor = (code: string): number => {
  if (code === "UNAUTHENTICATED") return 401;
  if (code === "SERVICE_UNAVAILABLE") return 503;
  if (code === "RATE_LIMITED") return 429;
  return 400;
};

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }
  if (
    !isRecord(body) ||
    typeof body.roomId !== "string" ||
    typeof body.idempotencyKey !== "string" ||
    body.roomId.trim() === "" ||
    body.idempotencyKey.trim() === "" ||
    body.idempotencyKey.length > 128
  ) {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }

  try {
    const client = await createServerSupabaseClient();
    const actor = await getAuthenticatedAnonymousActor(client);
    if (actor === null) {
      const response = {
        ok: false as const,
        error: clientSafeError("UNAUTHENTICATED"),
      };
      return NextResponse.json(response, { status: 401 });
    }
    const command = {
      type: "session.reconnect" as const,
      actor,
      idempotencyKey: asIdempotencyKey(body.idempotencyKey),
      roomId: asRoomId(body.roomId.trim()),
      currentRoundNumber: null,
      expectedVersion: null,
      payload: {},
    };
    const response = await withOperationalLog(command, () =>
      executeReconnectSession(client, command),
    );
    return NextResponse.json(response, {
      status: response.ok ? 200 : statusFor(response.error.code),
    });
  } catch {
    const response = {
      ok: false as const,
      error: clientSafeError("SERVICE_UNAVAILABLE"),
    };
    return NextResponse.json(response, { status: 503 });
  }
}
