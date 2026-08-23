"use client";

import { useEffect, useState } from "react";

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

const initialStatus: AnonymousSessionResult = { kind: "idle" };

export function Launcher() {
  const [status, setStatus] = useState<AnonymousSessionResult>(initialStatus);
  const [client, setClient] = useState<BrowserSupabaseClient | null>(null);

  useEffect(() => {
    if (client === null) {
      return undefined;
    }
    return subscribeToAnonymousSession(client, (nextStatus) => {
      setStatus(nextStatus);
    });
  }, [client]);

  const startAnonymousSession = async () => {
    setStatus({ kind: "loading" });
    try {
      const nextClient = client ?? createBrowserSupabaseClient();
      setClient(nextClient);
      setStatus(await ensureAnonymousSession(nextClient));
    } catch {
      setStatus(anonymousSessionLost());
    }
  };

  const message = (() => {
    switch (status.kind) {
      case "ready":
        return "Anonymous session ready. Room creation and joining arrive in the next milestone.";
      case "session_lost":
        return "Your anonymous session is unavailable. Start again or join a room when available.";
      case "loading":
        return "Creating or restoring a private anonymous session…";
      case "idle":
        return "No account is required. A provider-managed anonymous session keeps a room membership separate from a profile.";
    }
  })();

  return (
    <section
      aria-labelledby="launcher-title"
      className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"
    >
      <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-600">
        Gamefella · M1
      </p>
      <h1
        id="launcher-title"
        className="mt-3 text-3xl font-bold tracking-tight"
      >
        ABC 5 Dasar
      </h1>
      <p className="mt-3 max-w-xl text-base leading-7 text-slate-600">
        A small, privacy-first launcher for the Indonesian word game. This
        foundation is ready for anonymous sessions and authoritative room
        snapshots.
      </p>
      <div className="mt-6 rounded-xl bg-slate-50 p-4" aria-live="polite">
        <p className="font-medium text-slate-900">Session status</p>
        <p className="mt-1 text-sm leading-6 text-slate-600">{message}</p>
      </div>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
        <button
          type="button"
          onClick={startAnonymousSession}
          disabled={status.kind === "loading"}
          className="rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-wait disabled:opacity-60"
        >
          {status.kind === "loading"
            ? "Starting session…"
            : "Start anonymous session"}
        </button>
        <a
          href="/api/health"
          className="rounded-lg px-5 py-3 text-center font-semibold text-indigo-700 underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
        >
          Check service health
        </a>
      </div>
    </section>
  );
}
