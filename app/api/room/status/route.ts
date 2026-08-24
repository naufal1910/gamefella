import { NextResponse } from "next/server";

import { clientSafeError } from "@/src/domain/errors";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

const statuses = ["online", "reconnecting", "offline"] as const;
const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
    value,
  );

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
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }
  const payload = body as Record<string, unknown>;
  if (typeof payload.roomId !== "string" || !isUuid(payload.roomId.trim())) {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }
  if (
    typeof payload.status !== "string" ||
    !statuses.includes(payload.status as (typeof statuses)[number])
  ) {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }

  try {
    const client = await createServerSupabaseClient();
    if ((await getAuthenticatedAnonymousActor(client)) === null) {
      return NextResponse.json(
        { ok: false, error: clientSafeError("UNAUTHENTICATED") },
        { status: 401 },
      );
    }
    const { data, error } = await client.rpc("room_set_connection_status", {
      target_room_id: payload.roomId.trim(),
      next_status: payload.status as (typeof statuses)[number],
    });
    if (error !== null || data !== true) {
      return NextResponse.json(
        {
          ok: false,
          error:
            error === null
              ? clientSafeError("NOT_ROOM_MEMBER")
              : clientSafeError("SERVICE_UNAVAILABLE"),
        },
        { status: error === null ? 400 : 503 },
      );
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { ok: false, error: clientSafeError("SERVICE_UNAVAILABLE") },
      { status: 503 },
    );
  }
}
