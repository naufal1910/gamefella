import { NextResponse } from "next/server";

import { clientSafeError } from "@/src/domain/errors";
import {
  logOperationalCommand,
  type OperationalCommand,
} from "@/src/lib/observability";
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
  if (
    (payload.contextId === undefined) !==
      (payload.contextActive === undefined) ||
    (payload.contextId !== undefined &&
      (typeof payload.contextId !== "string" ||
        payload.contextId.length === 0 ||
        payload.contextId.length > 128 ||
        typeof payload.contextActive !== "boolean"))
  ) {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }

  const startedAt = Date.now();
  const operationalCommand: OperationalCommand = {
    command: "room.status",
    roomId: payload.roomId,
    expectedVersion: null,
  };

  try {
    const client = await createServerSupabaseClient();
    if ((await getAuthenticatedAnonymousActor(client)) === null) {
      logOperationalCommand(
        operationalCommand,
        { ok: false, error: { code: "UNAUTHENTICATED" } },
        startedAt,
      );
      return NextResponse.json(
        { ok: false, error: clientSafeError("UNAUTHENTICATED") },
        { status: 401 },
      );
    }
    const { data, error } =
      typeof payload.contextId === "string"
        ? await client.rpc("room_set_connection_context", {
            target_room_id: payload.roomId.trim(),
            target_context_id: payload.contextId,
            context_active: payload.contextActive as boolean,
            next_status: payload.status as (typeof statuses)[number],
          })
        : await client.rpc("room_set_connection_status", {
            target_room_id: payload.roomId.trim(),
            next_status: payload.status as (typeof statuses)[number],
          });
    const result = data as { ok?: boolean; error?: { code?: string } } | null;
    if (error !== null || result?.ok !== true) {
      const code = result?.error?.code;
      const mapped =
        error !== null
          ? { code: "SERVICE_UNAVAILABLE" as const, status: 503 }
          : code === "ROOM_EXPIRED"
            ? { code: "ROOM_EXPIRED" as const, status: 409 }
            : code === "ROOM_CLOSED"
              ? { code: "ROOM_CLOSED" as const, status: 409 }
              : code === "RATE_LIMITED"
                ? { code: "RATE_LIMITED" as const, status: 429 }
                : code === "INVALID_COMMAND"
                  ? { code: "INVALID_COMMAND" as const, status: 400 }
                  : { code: "NOT_ROOM_MEMBER" as const, status: 400 };
      const response = {
        ok: false as const,
        error: clientSafeError(mapped.code),
      };
      logOperationalCommand(operationalCommand, response, startedAt);
      return NextResponse.json(response, { status: mapped.status });
    }
    const response = { ok: true as const };
    logOperationalCommand(operationalCommand, response, startedAt);
    return NextResponse.json(response);
  } catch {
    const response = {
      ok: false as const,
      error: clientSafeError("SERVICE_UNAVAILABLE"),
    };
    logOperationalCommand(operationalCommand, response, startedAt);
    return NextResponse.json(response, { status: 503 });
  }
}
