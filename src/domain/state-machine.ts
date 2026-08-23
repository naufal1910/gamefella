import type { CommandType } from "./commands.js";
import type { RoomState } from "./types.js";

export type TransitionEvent = CommandType | "room.expire" | "room.close";
export type ActorGuard = "authenticated_member" | "host" | "system";

export interface StateTransition {
  readonly event: TransitionEvent;
  readonly actor: ActorGuard;
  readonly target: RoomState | "conditional";
  readonly atomic: true;
}

/** The complete MVP transition table; there is no generic game-engine state here. */
export const MVP_STATE_TRANSITIONS: Readonly<
  Record<RoomState, readonly StateTransition[]>
> = {
  lobby: [
    {
      event: "game.start",
      actor: "host",
      target: "letter_selection",
      atomic: true,
    },
    { event: "room.expire", actor: "system", target: "expired", atomic: true },
  ],
  letter_selection: [
    {
      event: "letter.reshuffle",
      actor: "host",
      target: "letter_selection",
      atomic: true,
    },
    {
      event: "letter.accept",
      actor: "host",
      target: "answering",
      atomic: true,
    },
    { event: "room.expire", actor: "system", target: "expired", atomic: true },
  ],
  answering: [
    {
      event: "answer.update_draft",
      actor: "authenticated_member",
      target: "answering",
      atomic: true,
    },
    {
      event: "answer.submit",
      actor: "authenticated_member",
      target: "answering",
      atomic: true,
    },
    { event: "round.reveal", actor: "host", target: "reveal", atomic: true },
    { event: "room.expire", actor: "system", target: "expired", atomic: true },
  ],
  reveal: [
    {
      event: "reveal.next_category",
      actor: "host",
      target: "conditional",
      atomic: true,
    },
    { event: "room.expire", actor: "system", target: "expired", atomic: true },
  ],
  round_result: [
    { event: "round.next", actor: "host", target: "conditional", atomic: true },
    { event: "room.expire", actor: "system", target: "expired", atomic: true },
  ],
  final_result: [
    { event: "room.close", actor: "system", target: "closed", atomic: true },
    { event: "room.expire", actor: "system", target: "expired", atomic: true },
  ],
  closed: [],
  expired: [],
};

export const transitionRule = (
  state: RoomState,
  event: TransitionEvent,
): StateTransition | undefined =>
  MVP_STATE_TRANSITIONS[state].find((transition) => transition.event === event);

export const isCommandAllowedInState = (
  state: RoomState,
  command: CommandType,
): boolean => transitionRule(state, command) !== undefined;

export const assertMvpState = (state: string): state is RoomState =>
  Object.prototype.hasOwnProperty.call(MVP_STATE_TRANSITIONS, state);
