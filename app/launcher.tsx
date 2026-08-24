"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import {
  DEFAULT_CATEGORIES,
  DEFAULT_ROUNDS,
  MAX_ANSWER_LENGTH,
  MAX_CATEGORIES,
  MIN_CATEGORIES,
} from "@/src/domain/config";
import { clientSafeError } from "@/src/domain/errors";
import { characterCount, truncateCharacters } from "@/src/domain/text";
import type {
  AnsweringSnapshot,
  FinalResultSnapshot,
  LetterSelectionSnapshot,
  LobbySnapshot,
  RevealSnapshot,
  RoundResultSnapshot,
  SanitizedSnapshot,
} from "@/src/domain/snapshots";

import {
  parseRoomMutationResponse,
  type RoomMutationResponse,
} from "@/src/features/room/response";
import {
  commandIdentityFor,
  isDefinitiveMutationResponse,
  type PendingCommandIdentity,
} from "@/src/features/room/idempotency";
import {
  parseRoomSyncResponse,
  type RoomSyncResponse,
} from "@/src/features/room/sync";
import { requestRoomMutation } from "@/src/features/room/request";
import {
  invalidationHasVersionGap,
  invalidationNeedsResync,
} from "@/src/features/room/version";
import {
  createBrowserSupabaseClient,
  type BrowserSupabaseClient,
} from "@/src/lib/supabase/browser";
import {
  anonymousSessionLost,
  ensureAnonymousSession,
  subscribeToAnonymousSession,
  type AnonymousSessionResult,
} from "@/src/lib/supabase/anonymous-session";
import {
  createRealtimeAttemptGuard,
  createRealtimeRecoveryBackoff,
  createRoomRealtimeHandle,
  type RoomRealtimeHandle,
} from "@/src/features/room/realtime";
import {
  connectionLabel,
  playerConnectionLabel,
  sessionStatusLabel,
  type ConnectionStatus,
} from "@/src/lib/ui-copy";

const initialStatus: AnonymousSessionResult = { kind: "idle" };
const ALL_SNAPSHOT_STATES = [
  "lobby",
  "letter_selection",
  "answering",
  "reveal",
  "round_result",
  "final_result",
  "closed",
  "expired",
] as const;
type Flow = "launcher" | "create" | "join";
type Connection = ConnectionStatus;

type LobbyState = {
  readonly roomId: string;
  readonly actorPlayerId: string | null;
  readonly snapshot: SanitizedSnapshot;
};

export type LauncherFixture = LobbyState & {
  readonly connection?: Connection;
};

const randomKey = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    return `room-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
};

const responseMessage = (
  response: RoomMutationResponse | RoomSyncResponse,
): string | null => (response.ok ? null : response.error.message);

const isLobby = (snapshot: SanitizedSnapshot): snapshot is LobbySnapshot =>
  snapshot.state === "lobby";

const isAnswering = (
  snapshot: SanitizedSnapshot,
): snapshot is AnsweringSnapshot => snapshot.state === "answering";

const isReveal = (snapshot: SanitizedSnapshot): snapshot is RevealSnapshot =>
  snapshot.state === "reveal";

const isRoundResult = (
  snapshot: SanitizedSnapshot,
): snapshot is RoundResultSnapshot => snapshot.state === "round_result";

const isFinalResult = (
  snapshot: SanitizedSnapshot,
): snapshot is FinalResultSnapshot => snapshot.state === "final_result";

type AnswerInputProps = {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
};

function AnswerInput({
  categoryId,
  categoryName,
  value,
  onChange,
}: AnswerInputProps) {
  return (
    <div>
      <label
        htmlFor={`answer-${categoryId}`}
        className="safe-text block text-sm font-semibold text-slate-900"
      >
        {categoryName}
      </label>
      <input
        id={`answer-${categoryId}`}
        name={categoryId}
        type="text"
        value={value}
        inputMode="text"
        enterKeyHint="next"
        autoComplete="off"
        onChange={(event) => {
          onChange(
            truncateCharacters(event.currentTarget.value, MAX_ANSWER_LENGTH),
          );
        }}
        aria-describedby={`answer-help-${categoryId}`}
        className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-3 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-100"
      />
      <p
        id={`answer-help-${categoryId}`}
        className="mt-1 text-xs text-slate-500"
      >
        Teks biasa; boleh dikosongkan. {characterCount(value)}/
        {MAX_ANSWER_LENGTH} karakter.
      </p>
    </div>
  );
}

export function Launcher({
  fixture,
  initialSessionStatus = initialStatus,
  browserFlowFixture = false,
}: {
  readonly fixture?: LauncherFixture;
  readonly initialSessionStatus?: AnonymousSessionResult;
  readonly browserFlowFixture?: boolean;
}) {
  const [status, setStatus] =
    useState<AnonymousSessionResult>(initialSessionStatus);
  const [client, setClient] = useState<BrowserSupabaseClient | null>(null);
  const [flow, setFlow] = useState<Flow>("launcher");
  const [lobby, setLobby] = useState<LobbyState | null>(fixture ?? null);
  const [connection, setConnection] = useState<Connection>(
    fixture?.connection ?? "offline",
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [createName, setCreateName] = useState("");
  const [rounds, setRounds] = useState(String(DEFAULT_ROUNDS));
  const [categories, setCategories] = useState<string[]>([
    ...DEFAULT_CATEGORIES,
  ]);
  const [joinCode, setJoinCode] = useState("");
  const [joinName, setJoinName] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const realtimeRef = useRef<RoomRealtimeHandle | null>(null);
  const connectionContextRef = useRef(randomKey());
  const connectionContextStatusRef = useRef<Connection>("reconnecting");
  const latestVersionRef = useRef<number | null>(null);
  const syncInFlightRef = useRef<{
    readonly roomId: string;
    readonly promise: Promise<RoomSyncResponse | null>;
  } | null>(null);
  const restoredRef = useRef(false);
  const restoreStartedRef = useRef(false);
  const createCommandRef = useRef<PendingCommandIdentity | null>(null);
  const joinCommandRef = useRef<PendingCommandIdentity | null>(null);
  const startCommandRef = useRef<PendingCommandIdentity | null>(null);
  const reshuffleCommandRef = useRef<PendingCommandIdentity | null>(null);
  const acceptCommandRef = useRef<PendingCommandIdentity | null>(null);
  const draftCommandRef = useRef<PendingCommandIdentity | null>(null);
  const submitCommandRef = useRef<PendingCommandIdentity | null>(null);
  const revealCommandRef = useRef<PendingCommandIdentity | null>(null);
  const advanceRevealCommandRef = useRef<PendingCommandIdentity | null>(null);
  const nextRoundCommandRef = useRef<PendingCommandIdentity | null>(null);
  const answerFormRef = useRef<HTMLFormElement | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [localAnswers, setLocalAnswers] = useState<Record<string, string>>({});
  const [revealConfirmOpen, setRevealConfirmOpen] = useState(false);
  const revealTriggerRef = useRef<HTMLButtonElement | null>(null);
  const revealCancelRef = useRef<HTMLButtonElement | null>(null);
  const revealDialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (client === null) {
      return undefined;
    }
    return subscribeToAnonymousSession(client, (nextStatus) => {
      setStatus(nextStatus);
    });
  }, [client]);

  useEffect(() => {
    if (!revealConfirmOpen) {
      return undefined;
    }
    const previouslyFocused = document.activeElement;
    const trigger = revealTriggerRef.current;
    const focusTimer = window.setTimeout(() => {
      revealCancelRef.current?.focus();
    }, 0);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setRevealConfirmOpen(false);
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const controls = revealDialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (controls === undefined || controls.length === 0) {
        event.preventDefault();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        revealDialogRef.current?.contains(event.target) !== true
      ) {
        revealCancelRef.current?.focus();
      }
    };
    const handleOutsideInteraction = (event: Event) => {
      if (
        event.target instanceof Node &&
        revealDialogRef.current?.contains(event.target) !== true
      ) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        revealCancelRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("pointerdown", handleOutsideInteraction, true);
    document.addEventListener("click", handleOutsideInteraction, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener(
        "pointerdown",
        handleOutsideInteraction,
        true,
      );
      document.removeEventListener("click", handleOutsideInteraction, true);
      if (previouslyFocused instanceof HTMLElement) {
        previouslyFocused.focus();
      } else {
        trigger?.focus();
      }
    };
  }, [revealConfirmOpen]);

  const getSessionClient =
    useCallback(async (): Promise<BrowserSupabaseClient | null> => {
      if (browserFlowFixture) {
        setStatus({
          kind: "ready",
          userId: "browser-flow-user",
          sessionId: "browser-flow-session",
        });
        return {} as BrowserSupabaseClient;
      }
      setStatus({ kind: "loading" });
      try {
        const nextClient = client ?? createBrowserSupabaseClient();
        if (client === null) {
          setClient(nextClient);
        }
        const nextStatus = await ensureAnonymousSession(nextClient);
        setStatus(nextStatus);
        return nextStatus.kind === "ready" ? nextClient : null;
      } catch {
        const lost = anonymousSessionLost();
        setStatus(lost);
        return null;
      }
    }, [browserFlowFixture, client]);

  const startAnonymousSession = async () => {
    await getSessionClient();
  };

  useEffect(() => {
    if (
      restoreStartedRef.current ||
      sessionStorage.getItem("gamefella.roomId") === null
    ) {
      return;
    }
    restoreStartedRef.current = true;
    void getSessionClient();
  }, [getSessionClient]);

  const requestRoomSync = useCallback(
    async (roomId: string): Promise<RoomSyncResponse | null> => {
      try {
        const response = await fetch("/api/room/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            roomId,
            currentRoundNumber: null,
            idempotencyKey: randomKey(),
          }),
        });
        const data: unknown = await response.json();
        return parseRoomSyncResponse(data);
      } catch {
        return {
          ok: false,
          error: clientSafeError("SERVICE_UNAVAILABLE"),
        };
      }
    },
    [],
  );

  const acceptAuthoritativeSnapshot = useCallback(
    (roomId: string, parsed: RoomSyncResponse): boolean => {
      if (!parsed.ok || parsed.kind !== "snapshot") {
        return false;
      }
      const incomingVersion = parsed.snapshot.room.version;
      const currentVersion = latestVersionRef.current;
      if (currentVersion !== null && incomingVersion < currentVersion) {
        return false;
      }
      latestVersionRef.current = incomingVersion;
      setLobby((current) => {
        if (
          current !== null &&
          current.roomId === roomId &&
          parsed.snapshot.room.version < current.snapshot.room.version
        ) {
          return current;
        }
        const actorPlayerId =
          parsed.actorPlayerId === undefined
            ? current?.roomId === roomId
              ? (current.actorPlayerId ?? null)
              : null
            : parsed.actorPlayerId === null
              ? null
              : String(parsed.actorPlayerId);
        return { roomId, actorPlayerId, snapshot: parsed.snapshot };
      });
      if (parsed.actorPlayerId !== undefined && parsed.actorPlayerId !== null) {
        sessionStorage.setItem(
          "gamefella.playerId",
          String(parsed.actorPlayerId),
        );
      }
      return true;
    },
    [],
  );

  const syncRoom = useCallback(
    async (roomId: string): Promise<RoomSyncResponse | null> => {
      const existing = syncInFlightRef.current;
      if (existing?.roomId === roomId) {
        return existing.promise;
      }
      const promise = (async (): Promise<RoomSyncResponse | null> => {
        if (status.kind !== "ready") {
          const restoredClient = await getSessionClient();
          if (restoredClient === null) {
            const lost: RoomSyncResponse = {
              ok: false,
              error: clientSafeError("SESSION_LOST"),
            };
            setConnection("reconnecting");
            setFormError(lost.error.message);
            return lost;
          }
        }
        const parsed = await requestRoomSync(roomId);
        if (parsed === null) {
          return null;
        }
        if (parsed.ok && parsed.kind === "snapshot") {
          acceptAuthoritativeSnapshot(roomId, parsed);
        } else if (parsed.ok && parsed.kind === "not_found") {
          sessionStorage.removeItem("gamefella.roomId");
          sessionStorage.removeItem("gamefella.playerId");
          setLobby(null);
          latestVersionRef.current = null;
          setFormError("Ruang itu tidak lagi tersedia untuk sesi ini.");
        } else {
          setConnection("reconnecting");
          setFormError(responseMessage(parsed));
        }
        return parsed;
      })();
      syncInFlightRef.current = { roomId, promise };
      try {
        return await promise;
      } finally {
        if (syncInFlightRef.current?.promise === promise) {
          syncInFlightRef.current = null;
        }
      }
    },
    [
      acceptAuthoritativeSnapshot,
      getSessionClient,
      requestRoomSync,
      status.kind,
    ],
  );

  const requestRoomReconnect = useCallback(
    async (roomId: string): Promise<RoomMutationResponse | null> => {
      if (client === null) {
        return null;
      }
      try {
        const result = await requestRoomMutation({
          url: "/api/room/reconnect",
          roomId,
          resync: syncRoom,
          body: { roomId, idempotencyKey: randomKey() },
        });
        return parseRoomMutationResponse(
          result.data,
          null,
          ALL_SNAPSHOT_STATES,
        );
      } catch {
        return {
          ok: false,
          error: clientSafeError("SERVICE_UNAVAILABLE"),
        };
      }
    },
    [client, syncRoom],
  );

  useEffect(() => {
    if (restoredRef.current || client === null || status.kind !== "ready") {
      return;
    }
    restoredRef.current = true;
    const roomId = sessionStorage.getItem("gamefella.roomId");
    if (roomId === null) {
      return;
    }
    void requestRoomReconnect(roomId).then(() => syncRoom(roomId));
  }, [client, requestRoomReconnect, status.kind, syncRoom]);

  const activeRoomId = lobby?.roomId ?? null;
  const activePlayerId = lobby?.actorPlayerId ?? null;

  const persistConnectionStatus = useCallback(
    async (
      roomId: string,
      nextStatus: Connection,
      keepalive = false,
      contextActive?: boolean,
    ) => {
      try {
        const response = await fetch("/api/room/status", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            roomId,
            status: nextStatus,
            ...(contextActive === undefined
              ? {}
              : {
                  contextId: connectionContextRef.current,
                  contextActive,
                }),
          }),
          keepalive,
        });
        if (response.ok && !keepalive) {
          await syncRoom(roomId);
        }
      } catch {
        if (!keepalive) {
          setConnection("reconnecting");
        }
      }
    },
    [syncRoom],
  );

  useEffect(() => {
    if (client === null || activeRoomId === null || activePlayerId === null) {
      return undefined;
    }
    const roomId = activeRoomId;
    connectionContextStatusRef.current = "reconnecting";
    void persistConnectionStatus(
      roomId,
      connectionContextStatusRef.current,
      false,
      true,
    );
    const refreshContext = window.setInterval(() => {
      void persistConnectionStatus(
        roomId,
        connectionContextStatusRef.current,
        false,
        true,
      );
    }, 30_000);
    const attemptGuard = createRealtimeAttemptGuard();
    const recoveryBackoff = createRealtimeRecoveryBackoff();
    let disposed = false;
    let currentRealtime: RoomRealtimeHandle | null = null;
    let recoveryTimeout: number | null = null;
    const installRealtime = (): void => {
      if (disposed) {
        return;
      }
      const realtime = createRoomRealtimeHandle(
        client,
        roomId,
        activePlayerId,
        {
          onInvalidate: (event) => {
            if (realtimeRef.current !== realtime) {
              return;
            }
            const currentVersion = latestVersionRef.current;
            if (!invalidationNeedsResync(currentVersion, event.version)) {
              return;
            }
            if (invalidationHasVersionGap(currentVersion, event.version)) {
              setConnection("reconnecting");
            }
            void syncRoom(roomId);
          },
          onPresenceLeave: () => {
            if (realtimeRef.current === realtime) {
              void syncRoom(roomId);
            }
          },
          onStatusChange: (nextStatus) => {
            if (realtimeRef.current !== realtime) {
              return;
            }
            if (nextStatus === "SUBSCRIBED") {
              const trackingAttempt = attemptGuard.begin();
              connectionContextStatusRef.current = "reconnecting";
              void realtime.trackConnectionStatus("online").then((tracked) => {
                if (
                  !attemptGuard.isCurrent(trackingAttempt) ||
                  realtimeRef.current !== realtime
                ) {
                  return;
                }
                if (tracked === "ok") {
                  recoveryBackoff.reset();
                  connectionContextStatusRef.current = "online";
                  setConnection("online");
                  void requestRoomReconnect(roomId).then(() =>
                    syncRoom(roomId),
                  );
                  void persistConnectionStatus(roomId, "online", false, true);
                  void realtime.publishInvalidation(
                    latestVersionRef.current ?? undefined,
                  );
                } else {
                  connectionContextStatusRef.current = "reconnecting";
                  setConnection("reconnecting");
                  void persistConnectionStatus(
                    roomId,
                    "reconnecting",
                    false,
                    true,
                  );
                }
              });
            } else if (
              nextStatus === "CHANNEL_ERROR" ||
              nextStatus === "TIMED_OUT"
            ) {
              attemptGuard.invalidate();
              connectionContextStatusRef.current = "reconnecting";
              setConnection("reconnecting");
              void realtime.trackConnectionStatus("reconnecting");
              void persistConnectionStatus(roomId, "reconnecting", false, true);
            } else if (nextStatus === "CLOSED") {
              const recoveryAttempt = attemptGuard.begin();
              connectionContextStatusRef.current = "reconnecting";
              setConnection("reconnecting");
              void persistConnectionStatus(roomId, "reconnecting", false, true);
              currentRealtime = null;
              realtimeRef.current = null;
              void client.removeChannel(realtime.channel);
              recoveryTimeout = window.setTimeout(() => {
                recoveryTimeout = null;
                if (
                  disposed ||
                  !attemptGuard.isCurrent(recoveryAttempt) ||
                  realtimeRef.current !== null
                ) {
                  return;
                }
                void requestRoomReconnect(roomId)
                  .then(() => syncRoom(roomId))
                  .then(() => {
                    if (
                      !disposed &&
                      attemptGuard.isCurrent(recoveryAttempt) &&
                      realtimeRef.current === null
                    ) {
                      installRealtime();
                    }
                  });
              }, recoveryBackoff.nextDelay());
            } else if (
              nextStatus === "presence_sync" ||
              nextStatus === "presence_join"
            ) {
              void syncRoom(roomId);
            }
          },
        },
      );
      currentRealtime = realtime;
      realtimeRef.current = realtime;
      realtime.subscribe();
    };
    installRealtime();
    return () => {
      disposed = true;
      attemptGuard.invalidate();
      const realtime = currentRealtime;
      currentRealtime = null;
      if (realtime !== null && realtimeRef.current === realtime) {
        realtimeRef.current = null;
      }
      window.clearInterval(refreshContext);
      if (recoveryTimeout !== null) {
        window.clearTimeout(recoveryTimeout);
      }
      void persistConnectionStatus(roomId, "offline", true, false);
      if (realtime !== null) {
        void client.removeChannel(realtime.channel);
      }
    };
  }, [
    activePlayerId,
    activeRoomId,
    client,
    persistConnectionStatus,
    requestRoomReconnect,
    syncRoom,
  ]);

  useEffect(() => {
    if (activeRoomId === null) {
      return undefined;
    }
    const roomId = activeRoomId;
    const handleOffline = () => {
      connectionContextStatusRef.current = "reconnecting";
      setConnection("reconnecting");
      void realtimeRef.current?.trackConnectionStatus("reconnecting");
      void persistConnectionStatus(roomId, "reconnecting", false, true);
    };
    const handleOnline = () => {
      setConnection("reconnecting");
      void requestRoomReconnect(roomId).then(() => syncRoom(roomId));
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [activeRoomId, persistConnectionStatus, requestRoomReconnect, syncRoom]);

  const enterFlow = async (nextFlow: Exclude<Flow, "launcher">) => {
    setFlow(nextFlow);
    setFormError(null);
    await getSessionClient();
  };

  const applyMutation = (response: RoomMutationResponse) => {
    if (!response.ok) {
      setFormError(response.error.message);
      return false;
    }
    const roomId = String(response.roomId);
    const currentRoomId = lobby?.roomId;
    if (
      currentRoomId !== null &&
      currentRoomId !== undefined &&
      currentRoomId !== roomId
    ) {
      latestVersionRef.current = null;
    }
    const currentVersion = latestVersionRef.current;
    if (
      currentVersion !== null &&
      response.snapshot.room.version < currentVersion
    ) {
      void syncRoom(roomId);
      return false;
    }
    latestVersionRef.current = response.snapshot.room.version;
    setLobby({
      roomId,
      actorPlayerId:
        response.actorPlayerId === null ? null : String(response.actorPlayerId),
      snapshot: response.snapshot,
    });
    sessionStorage.setItem("gamefella.roomId", roomId);
    if (response.actorPlayerId !== null) {
      sessionStorage.setItem(
        "gamefella.playerId",
        String(response.actorPlayerId),
      );
    }
    if (response.snapshot.state !== "answering") {
      setDraftDirty(false);
      setLocalAnswers({});
    }
    setFlow("launcher");
    setFormError(null);
    void realtimeRef.current?.publishInvalidation(
      response.snapshot.room.version,
    );
    return true;
  };

  const postMutation = useCallback(
    async (
      url: string,
      body: unknown,
      roomId?: string,
      recover?: (signal: AbortSignal) => Promise<unknown | null>,
    ) =>
      requestRoomMutation({
        url,
        body,
        ...(roomId === undefined ? {} : { roomId, resync: syncRoom }),
        ...(recover === undefined ? {} : { recover }),
      }),
    [syncRoom],
  );

  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      const activeClient = await getSessionClient();
      if (activeClient === null) {
        return;
      }
      const payload = {
        displayName: createName,
        totalRounds: Number(rounds),
        categories,
      };
      const identity = commandIdentityFor(
        createCommandRef.current,
        JSON.stringify(payload),
        randomKey,
      );
      createCommandRef.current = identity;
      const recover = async (signal: AbortSignal) => {
        const response = await fetch("/api/room/recover", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            commandType: "room.create",
            idempotencyKey: identity.key,
          }),
          signal,
        });
        const data = (await response.json()) as { result?: unknown };
        return data.result ?? null;
      };
      const result = await postMutation(
        "/api/room/create",
        { ...payload, idempotencyKey: identity.key },
        undefined,
        recover,
      );
      const parsed = parseRoomMutationResponse(result.data);
      if (isDefinitiveMutationResponse(parsed)) {
        createCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const submitJoin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      const activeClient = await getSessionClient();
      if (activeClient === null) {
        return;
      }
      const payload = { roomCode: joinCode, displayName: joinName };
      const identity = commandIdentityFor(
        joinCommandRef.current,
        JSON.stringify(payload),
        randomKey,
      );
      joinCommandRef.current = identity;
      const recover = async (signal: AbortSignal) => {
        const response = await fetch("/api/room/recover", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            commandType: "room.join",
            idempotencyKey: identity.key,
          }),
          signal,
        });
        const data = (await response.json()) as { result?: unknown };
        return data.result ?? null;
      };
      const result = await postMutation(
        "/api/room/join",
        { ...payload, idempotencyKey: identity.key },
        undefined,
        recover,
      );
      const parsed = parseRoomMutationResponse(result.data);
      if (isDefinitiveMutationResponse(parsed)) {
        joinCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const startGame = async () => {
    if (lobby === null || !isLobby(lobby.snapshot)) {
      return;
    }
    const player = lobby.snapshot.players.find(
      (candidate) => candidate.id === lobby.actorPlayerId,
    );
    if (!player?.isHost) {
      setFormError(clientSafeError("NOT_HOST").message);
      return;
    }
    setBusy(true);
    setFormError(null);
    const fingerprint = `${lobby.roomId}:start:${lobby.snapshot.room.version}`;
    const identity = commandIdentityFor(
      startCommandRef.current,
      fingerprint,
      randomKey,
    );
    startCommandRef.current = identity;
    try {
      const result = await postMutation(
        "/api/room/start",
        {
          roomId: lobby.roomId,
          expectedVersion: lobby.snapshot.room.version,
          idempotencyKey: identity.key,
        },
        lobby.roomId,
      );
      const parsed = parseRoomMutationResponse(
        result.data,
        null,
        "letter_selection",
      );
      if (isDefinitiveMutationResponse(parsed)) {
        startCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const updateCategory = (index: number, value: string) => {
    setCategories((current) =>
      current.map((category, categoryIndex) =>
        categoryIndex === index ? value : category,
      ),
    );
  };

  const currentLobby:
    (LobbyState & { readonly snapshot: LobbySnapshot }) | null =
    lobby !== null && isLobby(lobby.snapshot)
      ? { ...lobby, snapshot: lobby.snapshot }
      : null;
  const currentSelection:
    (LobbyState & { readonly snapshot: LetterSelectionSnapshot }) | null =
    lobby !== null && lobby.snapshot.state === "letter_selection"
      ? { ...lobby, snapshot: lobby.snapshot }
      : null;
  const currentAnswering:
    (LobbyState & { readonly snapshot: AnsweringSnapshot }) | null =
    lobby !== null && isAnswering(lobby.snapshot)
      ? { ...lobby, snapshot: lobby.snapshot }
      : null;
  const currentReveal:
    (LobbyState & { readonly snapshot: RevealSnapshot }) | null =
    lobby !== null && isReveal(lobby.snapshot)
      ? { ...lobby, snapshot: lobby.snapshot }
      : null;
  const currentRoundResult:
    (LobbyState & { readonly snapshot: RoundResultSnapshot }) | null =
    lobby !== null && isRoundResult(lobby.snapshot)
      ? { ...lobby, snapshot: lobby.snapshot }
      : null;
  const currentFinalResult:
    (LobbyState & { readonly snapshot: FinalResultSnapshot }) | null =
    lobby !== null && isFinalResult(lobby.snapshot)
      ? { ...lobby, snapshot: lobby.snapshot }
      : null;
  const currentTerminal =
    lobby !== null &&
    (lobby.snapshot.state === "closed" || lobby.snapshot.state === "expired")
      ? lobby
      : null;
  const currentPlayer = lobby?.snapshot.players.find(
    (player) => player.id === lobby.actorPlayerId,
  );
  const amHost = currentPlayer?.isHost === true;

  const reshuffleLetter = async () => {
    const selection = currentSelection;
    if (selection === null) return;
    if (!amHost) {
      setFormError(clientSafeError("NOT_HOST").message);
      return;
    }
    setBusy(true);
    setPreviewing(true);
    setFormError(null);
    const candidate = selection.snapshot.currentRound.candidateLetter;
    const fingerprint = `${selection.roomId}:reshuffle:${selection.snapshot.room.version}:${candidate}`;
    const identity = commandIdentityFor(
      reshuffleCommandRef.current,
      fingerprint,
      randomKey,
    );
    reshuffleCommandRef.current = identity;
    try {
      const result = await postMutation(
        "/api/room/reshuffle",
        {
          roomId: selection.roomId,
          currentRoundNumber: selection.snapshot.currentRound.roundNumber,
          expectedVersion: selection.snapshot.room.version,
          expectedCandidateLetter: candidate,
          idempotencyKey: identity.key,
        },
        selection.roomId,
      );
      const parsed = parseRoomMutationResponse(
        result.data,
        null,
        "letter_selection",
      );
      if (isDefinitiveMutationResponse(parsed)) {
        reshuffleCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setPreviewing(false);
      setBusy(false);
    }
  };

  const acceptLetter = async () => {
    const selection = currentSelection;
    if (selection === null) return;
    if (!amHost) {
      setFormError(clientSafeError("NOT_HOST").message);
      return;
    }
    setBusy(true);
    setFormError(null);
    const candidate = selection.snapshot.currentRound.candidateLetter;
    const fingerprint = `${selection.roomId}:accept:${selection.snapshot.room.version}:${candidate}`;
    const identity = commandIdentityFor(
      acceptCommandRef.current,
      fingerprint,
      randomKey,
    );
    acceptCommandRef.current = identity;
    try {
      const result = await postMutation(
        "/api/room/accept",
        {
          roomId: selection.roomId,
          currentRoundNumber: selection.snapshot.currentRound.roundNumber,
          expectedVersion: selection.snapshot.room.version,
          expectedCandidateLetter: candidate,
          idempotencyKey: identity.key,
        },
        selection.roomId,
      );
      const parsed = parseRoomMutationResponse(result.data, null, "answering");
      if (isDefinitiveMutationResponse(parsed)) {
        acceptCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const readDraftValues = (
    snapshot: AnsweringSnapshot,
  ): Readonly<Record<string, string>> => {
    const form = answerFormRef.current;
    const savedValues = new Map(
      snapshot.ownSubmission.answers.map((answer) => [
        String(answer.categoryId),
        answer.rawValue,
      ]),
    );
    return Object.fromEntries(
      snapshot.categories.map((category) => {
        const categoryId = String(category.id);
        const control = form?.elements.namedItem(categoryId);
        return [
          categoryId,
          control instanceof HTMLInputElement
            ? control.value
            : (savedValues.get(categoryId) ?? ""),
        ];
      }),
    );
  };

  const saveDraft = async (
    snapshot: AnsweringSnapshot,
    roomId: string,
    values: Readonly<Record<string, string>>,
  ): Promise<RoomMutationResponse> => {
    const answers = Object.fromEntries(
      snapshot.categories.map((category) => [
        String(category.id),
        values[String(category.id)] ?? "",
      ]),
    );
    const fingerprint = `${roomId}:draft:${snapshot.room.version}:${JSON.stringify(answers)}`;
    const identity = commandIdentityFor(
      draftCommandRef.current,
      fingerprint,
      randomKey,
    );
    draftCommandRef.current = identity;
    try {
      const result = await postMutation(
        "/api/room/draft",
        {
          roomId,
          currentRoundNumber: snapshot.currentRound.roundNumber,
          expectedVersion: snapshot.room.version,
          answers,
          idempotencyKey: identity.key,
        },
        roomId,
      );
      const parsed = parseRoomMutationResponse(result.data, null, "answering");
      if (isDefinitiveMutationResponse(parsed)) {
        draftCommandRef.current = null;
      }
      if (parsed.ok) {
        setDraftDirty(false);
        setLocalAnswers({});
        applyMutation(parsed);
      } else {
        setFormError(parsed.error.message);
      }
      return parsed;
    } catch {
      const parsed: RoomMutationResponse = {
        ok: false,
        error: clientSafeError("SERVICE_UNAVAILABLE"),
      };
      setFormError(parsed.error.message);
      return parsed;
    }
  };

  const saveCurrentDraft = async () => {
    const answering = currentAnswering;
    if (
      answering === null ||
      answering.snapshot.ownSubmission.status === "submitted"
    ) {
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await saveDraft(
        answering.snapshot,
        answering.roomId,
        readDraftValues(answering.snapshot),
      );
    } finally {
      setBusy(false);
    }
  };

  const submitFinal = async () => {
    const answering = currentAnswering;
    if (
      answering === null ||
      answering.snapshot.ownSubmission.status === "submitted"
    ) {
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      let snapshot = answering.snapshot;
      if (draftDirty) {
        const saved = await saveDraft(
          answering.snapshot,
          answering.roomId,
          readDraftValues(answering.snapshot),
        );
        if (!saved.ok || saved.snapshot.state !== "answering") {
          return;
        }
        snapshot = saved.snapshot;
      }
      const fingerprint = `${answering.roomId}:submit:${snapshot.room.version}`;
      const identity = commandIdentityFor(
        submitCommandRef.current,
        fingerprint,
        randomKey,
      );
      submitCommandRef.current = identity;
      const result = await postMutation(
        "/api/room/submit",
        {
          roomId: answering.roomId,
          currentRoundNumber: snapshot.currentRound.roundNumber,
          expectedVersion: snapshot.room.version,
          idempotencyKey: identity.key,
        },
        answering.roomId,
      );
      const parsed = parseRoomMutationResponse(result.data, null, "answering");
      if (isDefinitiveMutationResponse(parsed)) {
        submitCommandRef.current = null;
      }
      if (parsed.ok) {
        setDraftDirty(false);
        setLocalAnswers({});
        applyMutation(parsed);
      } else {
        setFormError(parsed.error.message);
      }
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const revealRound = async () => {
    const answering = currentAnswering;
    if (answering === null) {
      return;
    }
    if (!amHost) {
      setFormError(clientSafeError("NOT_HOST").message);
      return;
    }
    setRevealConfirmOpen(false);
    setBusy(true);
    setFormError(null);
    const fingerprint = `${answering.roomId}:reveal:${answering.snapshot.room.version}`;
    const identity = commandIdentityFor(
      revealCommandRef.current,
      fingerprint,
      randomKey,
    );
    revealCommandRef.current = identity;
    try {
      const result = await postMutation(
        "/api/room/reveal",
        {
          roomId: answering.roomId,
          currentRoundNumber: answering.snapshot.currentRound.roundNumber,
          expectedVersion: answering.snapshot.room.version,
          idempotencyKey: identity.key,
        },
        answering.roomId,
      );
      const parsed = parseRoomMutationResponse(result.data, null, "reveal");
      if (isDefinitiveMutationResponse(parsed)) {
        revealCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const advanceReveal = async () => {
    const reveal = currentReveal;
    if (reveal === null) {
      return;
    }
    if (!amHost) {
      setFormError(clientSafeError("NOT_HOST").message);
      return;
    }
    setBusy(true);
    setFormError(null);
    const expectedRevealIndex = reveal.snapshot.currentRevealIndex;
    const fingerprint = `${reveal.roomId}:reveal-next:${reveal.snapshot.room.version}:${expectedRevealIndex}`;
    const identity = commandIdentityFor(
      advanceRevealCommandRef.current,
      fingerprint,
      randomKey,
    );
    advanceRevealCommandRef.current = identity;
    try {
      const result = await postMutation(
        "/api/room/reveal-next",
        {
          roomId: reveal.roomId,
          currentRoundNumber: reveal.snapshot.currentRound.roundNumber,
          expectedVersion: reveal.snapshot.room.version,
          expectedRevealIndex,
          idempotencyKey: identity.key,
        },
        reveal.roomId,
      );
      const parsed = parseRoomMutationResponse(result.data, null, [
        "reveal",
        "round_result",
      ]);
      if (isDefinitiveMutationResponse(parsed)) {
        advanceRevealCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const nextRound = async () => {
    const result = currentRoundResult;
    if (result === null) {
      return;
    }
    if (!amHost) {
      setFormError(clientSafeError("NOT_HOST").message);
      return;
    }
    setBusy(true);
    setFormError(null);
    const fingerprint = `${result.roomId}:next:${result.snapshot.room.version}`;
    const identity = commandIdentityFor(
      nextRoundCommandRef.current,
      fingerprint,
      randomKey,
    );
    nextRoundCommandRef.current = identity;
    try {
      const responseResult = await postMutation(
        "/api/room/next",
        {
          roomId: result.roomId,
          currentRoundNumber: result.snapshot.currentRound.roundNumber,
          expectedVersion: result.snapshot.room.version,
          idempotencyKey: identity.key,
        },
        result.roomId,
      );
      const parsed = parseRoomMutationResponse(responseResult.data, null, [
        "letter_selection",
        "final_result",
      ]);
      if (isDefinitiveMutationResponse(parsed)) {
        nextRoundCommandRef.current = null;
      }
      applyMutation(parsed);
    } catch {
      setFormError(clientSafeError("SERVICE_UNAVAILABLE").message);
    } finally {
      setBusy(false);
    }
  };

  const returnToLauncher = () => {
    sessionStorage.removeItem("gamefella.roomId");
    sessionStorage.removeItem("gamefella.playerId");
    setLobby(null);
    latestVersionRef.current = null;
    setFlow("launcher");
    setFormError(null);
    setDraftDirty(false);
    setLocalAnswers({});
    setConnection("offline");
  };

  if (currentLobby !== null) {
    const snapshot = currentLobby.snapshot;
    return (
      <section
        aria-labelledby="lobby-title"
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
              Gamefella · ABC 5 Dasar
            </p>
            <h1
              id="lobby-title"
              className="mt-2 text-3xl font-bold tracking-tight"
            >
              Ruang tunggu
            </h1>
          </div>
          <div className="rounded-xl bg-indigo-50 px-4 py-3 text-right">
            <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
              Kode ruang
            </p>
            <code className="text-2xl font-bold tracking-[0.2em] text-indigo-950">
              {snapshot.room.code}
            </code>
          </div>
        </div>

        <p className="mt-4 text-sm text-slate-600" aria-live="polite">
          {connectionLabel(connection)}
        </p>
        {formError !== null && (
          <p
            className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
            role="alert"
          >
            {formError}
          </p>
        )}

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl bg-slate-50 p-4">
            <h2 className="font-semibold text-slate-900">
              Pengaturan permainan
            </h2>
            <p className="mt-2 text-sm text-slate-700">
              {snapshot.room.totalRounds} ronde · {snapshot.categories.length}{" "}
              kategori
            </p>
            <ol className="mt-3 list-inside list-decimal space-y-1 text-sm text-slate-700">
              {snapshot.categories.map((category) => (
                <li key={String(category.id)} className="safe-text">
                  {category.name}
                </li>
              ))}
            </ol>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <h2 className="font-semibold text-slate-900">
              Pemain ({snapshot.playerCount}/{snapshot.maxPlayers})
            </h2>
            <ul className="mt-3 space-y-2" aria-label="Pemain di ruang ini">
              {snapshot.players.map((player) => (
                <li
                  key={String(player.id)}
                  className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 text-sm"
                >
                  <span className="safe-text min-w-0 text-slate-900">
                    {player.displayName}
                    {player.isHost && (
                      <span className="ml-2 font-semibold text-indigo-700">
                        · Pengelola permainan
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs text-slate-600">
                    {playerConnectionLabel(player.connectionStatus)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          {amHost ? (
            <button
              type="button"
              onClick={startGame}
              disabled={busy || snapshot.playerCount < 2}
              className="rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? "Memeriksa ruang…" : "Mulai permainan"}
            </button>
          ) : (
            <p className="rounded-lg bg-slate-100 px-4 py-3 text-sm font-medium text-slate-700">
              Menunggu Pengelola permainan untuk mulai (minimal 2 pemain).
            </p>
          )}
          <button
            type="button"
            onClick={() => void syncRoom(currentLobby.roomId)}
            className="rounded-lg px-5 py-3 font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
          >
            Segarkan ruang tunggu
          </button>
        </div>
      </section>
    );
  }

  if (currentSelection !== null) {
    const snapshot = currentSelection.snapshot;
    return (
      <section
        aria-labelledby="selection-title"
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
              Gamefella · ABC 5 Dasar
            </p>
            <h1
              id="selection-title"
              className="mt-2 text-3xl font-bold tracking-tight"
            >
              Pilih huruf ronde
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              Ronde {snapshot.currentRound.roundNumber} dari{" "}
              {snapshot.room.totalRounds}
            </p>
          </div>
          <div className="rounded-xl bg-indigo-50 px-4 py-3 text-right">
            <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
              Kode ruang
            </p>
            <code className="text-2xl font-bold tracking-[0.2em] text-indigo-950">
              {snapshot.room.code}
            </code>
          </div>
        </div>

        <p className="mt-4 text-sm text-slate-600" aria-live="polite">
          {connectionLabel(connection)}
        </p>
        {formError !== null && (
          <p
            className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
            role="alert"
          >
            {formError}
          </p>
        )}

        <div
          className={`mt-8 rounded-2xl border-2 border-indigo-200 bg-indigo-50 p-8 text-center ${previewing ? "animate-pulse" : ""}`}
          aria-busy={previewing}
          aria-live="polite"
        >
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-800">
            Kandidat pilihan server
          </p>
          <p
            className="mt-3 text-8xl font-black leading-none tracking-tight text-indigo-950"
            aria-label={`Huruf kandidat ${snapshot.currentRound.candidateLetter}`}
          >
            {snapshot.currentRound.candidateLetter}
          </p>
          <p className="mt-4 text-sm text-slate-700">
            Animasi hanya untuk tampilan; server menentukan setiap huruf.
          </p>
        </div>

        <div className="mt-6 rounded-xl bg-slate-50 p-4">
          <h2 className="font-semibold text-slate-900">Pemain</h2>
          <ul
            className="mt-3 grid gap-2 sm:grid-cols-2"
            aria-label="Pemain di ruang ini"
          >
            {snapshot.players.map((player) => (
              <li
                key={String(player.id)}
                className="rounded-lg bg-white px-3 py-2 text-sm text-slate-900"
              >
                <span className="safe-text">{player.displayName}</span>
                {player.isHost && (
                  <span className="ml-2 font-semibold text-indigo-700">
                    · Pengelola permainan
                  </span>
                )}
                <span className="ml-2 text-xs text-slate-600">
                  {playerConnectionLabel(player.connectionStatus)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-6 rounded-xl border border-slate-200 p-4">
          <h2 className="font-semibold text-slate-900">
            Kontrol Pengelola permainan
          </h2>
          {amHost ? (
            <div className="mt-3 flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => void reshuffleLetter()}
                disabled={busy}
                aria-label="Acak ulang kandidat huruf dari server"
                className="rounded-lg border border-indigo-300 bg-white px-5 py-3 font-semibold text-indigo-800 transition hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
              >
                {previewing ? "Memilih…" : "Acak ulang huruf"}
              </button>
              <button
                type="button"
                onClick={() => void acceptLetter()}
                disabled={busy}
                aria-label={`Terima huruf kandidat ${snapshot.currentRound.candidateLetter}`}
                className="rounded-lg bg-indigo-700 px-5 py-3 font-semibold text-white transition hover:bg-indigo-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
              >
                {busy && !previewing ? "Menerima…" : "Terima huruf"}
              </button>
            </div>
          ) : (
            <p className="mt-2 text-sm text-slate-700">
              Pilihan hanya-baca. Menunggu Pengelola permainan mengacak ulang
              atau menerima huruf.
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <p className="text-sm text-slate-600">
            Siklus pemilihan {snapshot.currentRound.selectionCycle + 1}
          </p>
          <button
            type="button"
            onClick={() => void syncRoom(currentSelection.roomId)}
            className="rounded-lg px-5 py-3 font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
          >
            Segarkan data resmi
          </button>
        </div>
      </section>
    );
  }

  if (currentAnswering !== null) {
    const snapshot = currentAnswering.snapshot;
    return (
      <section
        aria-labelledby="answering-title"
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
      >
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Gamefella · ABC 5 Dasar
        </p>
        <h1
          id="answering-title"
          className="mt-2 text-3xl font-bold tracking-tight"
        >
          Ronde {snapshot.currentRound.roundNumber} untuk menjawab
        </h1>
        <p className="mt-4 text-sm text-slate-600" aria-live="polite">
          {connectionLabel(connection)}
        </p>
        {formError !== null && (
          <p
            className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
            role="alert"
          >
            {formError}
          </p>
        )}
        <div className="mt-6 rounded-xl bg-slate-50 p-5">
          <p className="text-sm font-semibold text-slate-700">
            Huruf yang diterima
          </p>
          <p
            className="mt-1 text-6xl font-black text-indigo-950"
            aria-label={`Huruf yang diterima ${snapshot.currentRound.acceptedLetter}`}
          >
            {snapshot.currentRound.acceptedLetter}
          </p>
          <p className="mt-4 text-sm leading-6 text-slate-700">
            Jawaban Anda tetap rahasia sampai dibuka. Draf hanya disimpan di
            server saat Anda memilih Simpan draf atau Kirim jawaban final.
          </p>
        </div>

        <div
          className={`mt-6 rounded-xl border p-4 ${snapshot.players.some((player) => !player.hasSubmitted) ? "border-amber-300 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-950"}`}
          role={
            snapshot.players.some((player) => !player.hasSubmitted)
              ? "alert"
              : undefined
          }
          aria-live="polite"
        >
          {snapshot.players.some((player) => !player.hasSubmitted) ? (
            <>
              <p className="font-semibold">
                {
                  snapshot.players.filter((player) => !player.hasSubmitted)
                    .length
                }{" "}
                pemain belum mengirimkan jawaban.
              </p>
              <p className="mt-1 text-sm leading-6">
                Pengelola permainan dapat membuka jawaban sekarang. Jawaban yang
                belum dikirim mendapat nol, termasuk draf yang belum disimpan.
              </p>
            </>
          ) : (
            <p className="font-semibold">
              Semua pemain sudah mengirimkan jawaban.
            </p>
          )}
        </div>

        <div className="mt-4 rounded-xl border border-slate-200 p-4">
          {amHost ? (
            <button
              type="button"
              ref={revealTriggerRef}
              onClick={() => setRevealConfirmOpen(true)}
              disabled={busy}
              className="rounded-lg bg-rose-700 px-5 py-3 font-semibold text-white transition hover:bg-rose-800 focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
            >
              Buka jawaban ronde
            </button>
          ) : (
            <p className="text-sm font-medium text-slate-700">
              Menunggu Pengelola permainan membuka ronde ini.
            </p>
          )}
        </div>

        {revealConfirmOpen && amHost && (
          <div
            ref={revealDialogRef}
            className="mt-4 rounded-xl border-2 border-rose-300 bg-rose-50 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reveal-confirm-title"
            aria-describedby="reveal-confirm-description"
          >
            <h2
              id="reveal-confirm-title"
              className="font-semibold text-rose-950"
            >
              Konfirmasi pembukaan jawaban
            </h2>
            <p
              id="reveal-confirm-description"
              className="mt-2 text-sm leading-6 text-rose-900"
            >
              Pembukaan jawaban membekukan kiriman di server. Pemain yang belum
              mengirim sebelum proses ini mendapat nol, dan setelahnya tidak ada
              yang dapat mengedit atau mengirim jawaban.
            </p>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row">
              <button
                ref={revealCancelRef}
                type="button"
                onClick={() => setRevealConfirmOpen(false)}
                className="rounded-lg border border-rose-300 bg-white px-5 py-3 font-semibold text-rose-800 focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-2"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => void revealRound()}
                disabled={busy}
                className="rounded-lg bg-rose-700 px-5 py-3 font-semibold text-white focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
              >
                {busy ? "Membuka…" : "Konfirmasi dan buka"}
              </button>
            </div>
          </div>
        )}

        <form
          key={`${currentAnswering.roomId}:${snapshot.currentRound.roundNumber}:${snapshot.ownSubmission.status}`}
          ref={answerFormRef}
          className="mt-6 space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            void submitFinal();
          }}
        >
          <fieldset
            disabled={busy || snapshot.ownSubmission.status === "submitted"}
            className="space-y-4"
          >
            <legend className="text-lg font-semibold text-slate-900">
              Jawaban Anda
            </legend>
            {snapshot.categories.map((category) => {
              const categoryId = String(category.id);
              const value =
                snapshot.ownSubmission.answers.find(
                  (answer) => String(answer.categoryId) === categoryId,
                )?.rawValue ?? "";
              return (
                <AnswerInput
                  key={categoryId}
                  categoryId={categoryId}
                  categoryName={category.name}
                  value={localAnswers[categoryId] ?? value}
                  onChange={(nextValue) => {
                    setLocalAnswers((current) => ({
                      ...current,
                      [categoryId]: nextValue,
                    }));
                    setDraftDirty(true);
                  }}
                />
              );
            })}
          </fieldset>

          <div
            className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700"
            aria-live="polite"
          >
            {snapshot.ownSubmission.status === "submitted"
              ? "Sudah dikirim dan terkunci. Segarkan halaman untuk mempertahankan status ini."
              : draftDirty
                ? "Ada perubahan draf yang belum disimpan."
                : "Draf tersimpan. Anda dapat terus mengedit sampai mengirim final."}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              onClick={() => void saveCurrentDraft()}
              disabled={
                busy ||
                snapshot.ownSubmission.status === "submitted" ||
                !draftDirty
              }
              className="rounded-lg border border-indigo-300 bg-white px-5 py-3 font-semibold text-indigo-800 transition hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? "Menyimpan…" : "Simpan draf"}
            </button>
            <button
              type="submit"
              disabled={busy || snapshot.ownSubmission.status === "submitted"}
              className="rounded-lg bg-indigo-700 px-5 py-3 font-semibold text-white transition hover:bg-indigo-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {snapshot.ownSubmission.status === "submitted"
                ? "Sudah dikirim dan terkunci"
                : busy
                  ? "Mengirim…"
                  : "Kirim jawaban final"}
            </button>
          </div>
        </form>

        <div className="mt-6 rounded-xl bg-slate-50 p-4">
          <h2 className="font-semibold text-slate-900">Status pemain</h2>
          <ul
            className="mt-3 grid gap-2 sm:grid-cols-2"
            aria-label="Status kiriman pemain"
          >
            {snapshot.players.map((player) => (
              <li
                key={String(player.id)}
                className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 text-sm"
              >
                <span className="safe-text min-w-0 text-slate-900">
                  {player.displayName}
                  {player.isHost && (
                    <span className="ml-2 font-semibold text-indigo-700">
                      · Pengelola permainan
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-slate-600">
                  {player.hasSubmitted ? "Sudah dikirim" : "Draf"}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <p className="text-sm text-slate-600">
            {snapshot.players.filter((player) => player.hasSubmitted).length}/
            {snapshot.players.length} pemain sudah mengirimkan jawaban
          </p>
          <button
            type="button"
            onClick={() => void syncRoom(currentAnswering.roomId)}
            className="rounded-lg px-5 py-3 font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
          >
            Segarkan data resmi
          </button>
        </div>
      </section>
    );
  }

  if (currentReveal !== null) {
    const snapshot = currentReveal.snapshot;
    const scoreByPlayer = new Map(
      snapshot.categoryScores.map((entry) => [
        String(entry.playerId),
        entry.score,
      ]),
    );
    const nameByPlayer = new Map(
      snapshot.players.map((player) => [String(player.id), player.displayName]),
    );
    return (
      <section
        aria-labelledby="reveal-title"
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
      >
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Gamefella · ABC 5 Dasar
        </p>
        <h1
          id="reveal-title"
          className="safe-text mt-2 text-3xl font-bold tracking-tight"
        >
          Buka jawaban · {snapshot.currentCategory.name}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Ronde {snapshot.currentRound.roundNumber} · kategori ke{" "}
          {snapshot.currentRevealIndex + 1}
        </p>
        <p className="mt-4 text-sm text-slate-600" aria-live="polite">
          {connectionLabel(connection)}
        </p>
        {formError !== null && (
          <p
            className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
            role="alert"
          >
            {formError}
          </p>
        )}

        <div className="mt-6 rounded-xl border border-indigo-200 bg-indigo-50 p-5">
          <h2 className="font-semibold text-indigo-950">
            Kelompok jawaban yang dikirim
          </h2>
          <p className="mt-1 text-sm text-indigo-900">
            Hanya jawaban yang dikirim untuk kategori ini yang ditampilkan.
            Pencocokan memakai teks yang dinormalisasi; teks yang tampil tetap
            mempertahankan jawaban asli.
          </p>
          {snapshot.groups.length === 0 ? (
            <p className="mt-4 rounded-lg bg-white p-4 text-sm text-slate-700">
              Belum ada jawaban tidak kosong yang dikirim untuk kategori ini.
            </p>
          ) : (
            <ul
              className="mt-4 space-y-3"
              aria-label="Kelompok jawaban yang dibuka"
            >
              {snapshot.groups.map((group) => (
                <li
                  key={group.normalizedValue}
                  className="rounded-lg bg-white p-4"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="safe-text font-semibold text-slate-950">
                      {group.displayValue}
                    </span>
                    <span className="text-sm font-semibold text-indigo-700">
                      {group.score} poin · {group.count} pemain
                    </span>
                  </div>
                  <p className="safe-text mt-2 text-sm text-slate-600">
                    {group.playerIds
                      .map(
                        (playerId) =>
                          nameByPlayer.get(String(playerId)) ?? "Pemain",
                      )
                      .join(", ")}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-6 rounded-xl bg-slate-50 p-4">
          <h2 className="font-semibold text-slate-900">Nilai kategori</h2>
          <ul
            className="mt-3 grid gap-2 sm:grid-cols-2"
            aria-label="Nilai setiap kategori"
          >
            {snapshot.players.map((player) => (
              <li
                key={String(player.id)}
                className="flex justify-between rounded-lg bg-white px-3 py-2 text-sm"
              >
                <span className="safe-text min-w-0">{player.displayName}</span>
                <strong>{scoreByPlayer.get(String(player.id)) ?? 0}</strong>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          {amHost ? (
            <button
              type="button"
              onClick={() => void advanceReveal()}
              disabled={busy}
              className="rounded-lg bg-indigo-700 px-5 py-3 font-semibold text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? "Melanjutkan…" : "Lanjutkan pembukaan"}
            </button>
          ) : (
            <p className="rounded-lg bg-slate-100 px-4 py-3 text-sm font-medium text-slate-700">
              Menunggu Pengelola permainan melanjutkan pembukaan.
            </p>
          )}
          <button
            type="button"
            onClick={() => void syncRoom(currentReveal.roomId)}
            className="rounded-lg px-5 py-3 font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
          >
            Segarkan data resmi
          </button>
        </div>
      </section>
    );
  }

  if (currentRoundResult !== null) {
    const snapshot = currentRoundResult.snapshot;
    return (
      <section
        aria-labelledby="round-result-title"
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
      >
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Gamefella · ABC 5 Dasar
        </p>
        <h1
          id="round-result-title"
          className="mt-2 text-3xl font-bold tracking-tight"
        >
          Hasil ronde {snapshot.currentRound.roundNumber}
        </h1>
        <p className="mt-4 text-sm text-slate-600" aria-live="polite">
          {connectionLabel(connection)}
        </p>
        {formError !== null && (
          <p
            className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
            role="alert"
          >
            {formError}
          </p>
        )}

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200 p-4">
            <h2 className="font-semibold text-slate-900">Ronde ini</h2>
            <ul className="mt-3 space-y-2" aria-label="Nilai ronde ini">
              {snapshot.roundScores.map((entry) => (
                <li
                  key={String(entry.playerId)}
                  className="flex justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm"
                >
                  <span className="safe-text min-w-0">{entry.displayName}</span>
                  <strong className="shrink-0">{entry.score}</strong>
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4">
            <h2 className="font-semibold text-indigo-950">
              Papan peringkat kumulatif
            </h2>
            <ol
              className="mt-3 space-y-2"
              aria-label="Papan peringkat kumulatif"
            >
              {snapshot.leaderboard.map((entry) => (
                <li
                  key={String(entry.playerId)}
                  className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 text-sm"
                >
                  <span className="safe-text min-w-0">
                    <strong className="mr-2">#{entry.rank}</strong>
                    {entry.displayName}
                  </span>
                  <strong className="shrink-0">{entry.totalScore}</strong>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          {amHost ? (
            <button
              type="button"
              onClick={() => void nextRound()}
              disabled={busy}
              className="rounded-lg bg-indigo-700 px-5 py-3 font-semibold text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? "Memulai ronde berikutnya…" : "Mulai ronde berikutnya"}
            </button>
          ) : (
            <p className="rounded-lg bg-slate-100 px-4 py-3 text-sm font-medium text-slate-700">
              Menunggu Pengelola permainan untuk memulai ronde berikutnya.
            </p>
          )}
          <button
            type="button"
            onClick={() => void syncRoom(currentRoundResult.roomId)}
            className="rounded-lg px-5 py-3 font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
          >
            Segarkan data resmi
          </button>
        </div>
      </section>
    );
  }

  if (currentFinalResult !== null) {
    const snapshot = currentFinalResult.snapshot;
    return (
      <section
        aria-labelledby="final-result-title"
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
      >
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Gamefella · ABC 5 Dasar
        </p>
        <h1
          id="final-result-title"
          className="mt-2 text-3xl font-bold tracking-tight"
        >
          Hasil akhir
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Permainan selesai. Papan peringkat resmi ini adalah hasil akhir.
        </p>
        <p className="mt-4 text-sm text-slate-600" aria-live="polite">
          {connectionLabel(connection)}
        </p>
        {formError !== null && (
          <p
            className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
            role="alert"
          >
            {formError}
          </p>
        )}
        <ol className="mt-6 space-y-3" aria-label="Papan peringkat akhir">
          {snapshot.leaderboard.map((entry) => (
            <li
              key={String(entry.playerId)}
              className="flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-4"
            >
              <span className="safe-text min-w-0">
                <strong className="mr-3 text-indigo-700">#{entry.rank}</strong>
                {entry.displayName}
              </span>
              <strong className="shrink-0 text-xl text-indigo-950">
                {entry.totalScore}
              </strong>
            </li>
          ))}
        </ol>
        <button
          type="button"
          onClick={returnToLauncher}
          className="mt-6 rounded-lg bg-indigo-700 px-5 py-3 font-semibold text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
        >
          Kembali ke halaman awal
        </button>
      </section>
    );
  }

  if (currentTerminal !== null) {
    const expired = currentTerminal.snapshot.state === "expired";
    return (
      <section
        aria-labelledby="terminal-room-title"
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
      >
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Gamefella · ABC 5 Dasar
        </p>
        <h1
          id="terminal-room-title"
          className="mt-3 text-3xl font-bold tracking-tight text-slate-900"
        >
          {expired ? "Ruang kedaluwarsa" : "Ruang ditutup"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">
          Ruang resmi ini tidak dapat menerima pemain baru atau perintah
          permainan. Skor dan data permainan tidak berubah karena status
          koneksi.
        </p>
        <button
          type="button"
          onClick={returnToLauncher}
          className="mt-6 rounded-lg bg-indigo-700 px-5 py-3 font-semibold text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
        >
          Kembali ke halaman awal
        </button>
      </section>
    );
  }

  const sessionMessage = sessionStatusLabel(status.kind);

  return (
    <section
      aria-labelledby="launcher-title"
      className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8"
    >
      <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
        Gamefella · M7
      </p>
      <h1
        id="launcher-title"
        className="mt-3 text-3xl font-bold tracking-tight"
      >
        ABC 5 Dasar
      </h1>
      <p className="mt-3 max-w-2xl text-base leading-7 text-slate-600">
        Buat ruang untuk teman atau gabung dengan kode ruang enam karakter.
        Pilih nama tampilan untuk ruang ini; tidak ada email, kata sandi, atau
        profil permanen.
      </p>

      <div className="mt-6 rounded-xl bg-slate-50 p-4" aria-live="polite">
        <p className="font-medium text-slate-900">Status sesi</p>
        <p className="mt-1 text-sm leading-6 text-slate-600">
          {sessionMessage}
        </p>
      </div>

      {formError !== null && (
        <p
          className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
          role="alert"
        >
          {formError}
        </p>
      )}

      {flow === "launcher" && (
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <button
            type="button"
            onClick={() => void enterFlow("create")}
            className="rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
          >
            Buat ruang
          </button>
          <button
            type="button"
            onClick={() => void enterFlow("join")}
            className="rounded-lg border border-indigo-200 bg-white px-5 py-3 font-semibold text-indigo-700 transition hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
          >
            Gabung ke ruang
          </button>
          <button
            type="button"
            onClick={() => void startAnonymousSession()}
            disabled={status.kind === "loading"}
            className="rounded-lg px-5 py-3 font-semibold text-slate-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
          >
            {status.kind === "loading" ? "Memulai sesi…" : "Siapkan sesi"}
          </button>
        </div>
      )}

      {flow === "create" && (
        <form className="mt-6 space-y-5" onSubmit={submitCreate}>
          <div>
            <h2 className="text-xl font-semibold text-slate-900">Buat ruang</h2>
            <p className="mt-1 text-sm text-slate-600">
              Anda menjadi pemain pertama sekaligus Pengelola permainan.
            </p>
          </div>
          <div>
            <label
              htmlFor="create-name"
              className="block text-sm font-semibold text-slate-900"
            >
              Nama tampilan
            </label>
            <input
              id="create-name"
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              maxLength={20}
              required
              autoComplete="nickname"
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-3 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <p className="mt-1 text-xs text-slate-500">
              1–20 karakter di ruang ini.
            </p>
          </div>
          <div>
            <label
              htmlFor="round-count"
              className="block text-sm font-semibold text-slate-900"
            >
              Jumlah ronde
            </label>
            <input
              id="round-count"
              type="number"
              min={1}
              max={10}
              value={rounds}
              onChange={(event) => setRounds(event.target.value)}
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-3 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <p className="mt-1 text-xs text-slate-500">
              Bawaan: 3. Pilih 1–10.
            </p>
          </div>
          <fieldset>
            <legend className="text-sm font-semibold text-slate-900">
              Kategori
            </legend>
            <p className="mt-1 text-xs text-slate-500">
              Gunakan 2–8 nama unik, maksimal 30 karakter per nama.
            </p>
            <div className="mt-3 space-y-3">
              {categories.map((category, index) => (
                <div key={`category-${index}`} className="flex gap-2">
                  <label htmlFor={`category-${index}`} className="sr-only">
                    Kategori {index + 1}
                  </label>
                  <input
                    id={`category-${index}`}
                    value={category}
                    onChange={(event) =>
                      updateCategory(index, event.target.value)
                    }
                    maxLength={30}
                    required
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-3 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  {categories.length > MIN_CATEGORIES && (
                    <button
                      type="button"
                      onClick={() =>
                        setCategories((current) =>
                          current.filter(
                            (_, categoryIndex) => categoryIndex !== index,
                          ),
                        )
                      }
                      className="rounded-lg px-3 py-2 text-sm font-semibold text-rose-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-rose-500"
                    >
                      Hapus
                    </button>
                  )}
                </div>
              ))}
            </div>
            {categories.length < MAX_CATEGORIES && (
              <button
                type="button"
                onClick={() => setCategories((current) => [...current, ""])}
                className="mt-3 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                Tambah kategori
              </button>
            )}
          </fieldset>
          <div className="flex flex-col gap-3 sm:flex-row">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? "Membuat ruang…" : "Buat ruang"}
            </button>
            <button
              type="button"
              onClick={() => {
                setFlow("launcher");
                setFormError(null);
              }}
              className="rounded-lg px-5 py-3 font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
            >
              Kembali
            </button>
          </div>
        </form>
      )}

      {flow === "join" && (
        <form className="mt-6 space-y-5" onSubmit={submitJoin}>
          <div>
            <h2 className="text-xl font-semibold text-slate-900">
              Gabung ke ruang
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Kode ruang digunakan untuk menemukan ruang, bukan sebagai kata
              sandi.
            </p>
          </div>
          <div>
            <label
              htmlFor="room-code"
              className="block text-sm font-semibold text-slate-900"
            >
              Kode ruang
            </label>
            <input
              id="room-code"
              value={joinCode}
              onChange={(event) =>
                setJoinCode(event.target.value.toUpperCase())
              }
              maxLength={6}
              minLength={6}
              required
              autoCapitalize="characters"
              autoComplete="off"
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-3 font-mono text-lg uppercase tracking-[0.2em] focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <div>
            <label
              htmlFor="join-name"
              className="block text-sm font-semibold text-slate-900"
            >
              Nama tampilan
            </label>
            <input
              id="join-name"
              value={joinName}
              onChange={(event) => setJoinName(event.target.value)}
              maxLength={20}
              required
              autoComplete="nickname"
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-3 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? "Bergabung…" : "Gabung ke ruang"}
            </button>
            <button
              type="button"
              onClick={() => {
                setFlow("launcher");
                setFormError(null);
              }}
              className="rounded-lg px-5 py-3 font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
            >
              Kembali
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
