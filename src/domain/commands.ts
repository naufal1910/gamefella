import type {
  AuthenticatedActor,
  CategoryId,
  IdempotencyKey,
  RoomCode,
  RoomId,
} from "./types";

export interface CreateRoomPayload {
  readonly displayName: string;
  /** Omitted values use the approved launch defaults. */
  readonly totalRounds?: number;
  readonly categories?: readonly string[];
}

export interface CommandBase {
  readonly actor: AuthenticatedActor;
  readonly idempotencyKey: IdempotencyKey;
}

export interface DiscoveryCommandBase extends CommandBase {
  readonly roomId: null;
  readonly currentRoundNumber: null;
  readonly expectedVersion: null;
}

export interface RoomScopedCommandBase extends CommandBase {
  readonly roomId: RoomId;
  readonly currentRoundNumber: number;
  readonly expectedVersion: number;
}

export interface CreateRoomCommand extends DiscoveryCommandBase {
  readonly type: "room.create";
  readonly payload: CreateRoomPayload;
}

export interface JoinRoomCommand extends DiscoveryCommandBase {
  readonly type: "room.join";
  readonly payload: {
    readonly roomCode: string | RoomCode;
    readonly displayName: string;
  };
}

export interface StartGameCommand extends RoomScopedCommandBase {
  readonly type: "game.start";
  readonly payload: Record<string, never>;
}

export interface ReshuffleLetterCommand extends RoomScopedCommandBase {
  readonly type: "letter.reshuffle";
  readonly payload: { readonly expectedCandidateLetter: string };
}

export interface AcceptLetterCommand extends RoomScopedCommandBase {
  readonly type: "letter.accept";
  readonly payload: { readonly expectedCandidateLetter: string };
}

export interface UpdateDraftCommand extends RoomScopedCommandBase {
  readonly type: "answer.update_draft";
  readonly payload: { readonly answers: Readonly<Record<string, string>> };
}

export interface SubmitAnswerCommand extends RoomScopedCommandBase {
  readonly type: "answer.submit";
  readonly payload: Record<string, never>;
}

export interface RevealRoundCommand extends RoomScopedCommandBase {
  readonly type: "round.reveal";
  readonly payload: Record<string, never>;
}

export interface AdvanceRevealCommand extends RoomScopedCommandBase {
  readonly type: "reveal.next_category";
  readonly payload: { readonly expectedRevealIndex: number };
}

export interface NextRoundCommand extends RoomScopedCommandBase {
  readonly type: "round.next";
  readonly payload: Record<string, never>;
}

export interface ReconnectSessionCommand extends CommandBase {
  readonly type: "session.reconnect";
  readonly roomId: RoomId;
  readonly currentRoundNumber: number | null;
  readonly expectedVersion: null;
  readonly payload: Record<string, never>;
}

export interface SyncRoomCommand extends CommandBase {
  readonly type: "room.sync";
  readonly roomId: RoomId;
  readonly currentRoundNumber: number | null;
  readonly expectedVersion: null;
  readonly payload: Record<string, never>;
}

export type MvpCommand =
  | CreateRoomCommand
  | JoinRoomCommand
  | StartGameCommand
  | ReshuffleLetterCommand
  | AcceptLetterCommand
  | UpdateDraftCommand
  | SubmitAnswerCommand
  | RevealRoundCommand
  | AdvanceRevealCommand
  | NextRoundCommand
  | ReconnectSessionCommand
  | SyncRoomCommand;

export type MutationCommand = Exclude<MvpCommand, SyncRoomCommand>;

export type CommandType = MvpCommand["type"];

export const isMutationCommand = (
  command: MvpCommand,
): command is MutationCommand => command.type !== "room.sync";

export const commandRoomId = (command: MvpCommand): RoomId | null => {
  if (command.type === "room.create" || command.type === "room.join") {
    return null;
  }
  return command.roomId;
};

export const commandUsesExpectedVersion = (
  command: MvpCommand,
): command is
  | StartGameCommand
  | ReshuffleLetterCommand
  | AcceptLetterCommand
  | UpdateDraftCommand
  | SubmitAnswerCommand
  | RevealRoundCommand
  | AdvanceRevealCommand
  | NextRoundCommand => command.expectedVersion !== null;
