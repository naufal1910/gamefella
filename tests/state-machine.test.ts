import { describe, expect, it } from "vitest";

import {
  MVP_STATE_TRANSITIONS,
  transitionRule,
} from "../src/domain/state-machine.js";
import type { RoomState } from "../src/domain/types.js";

describe("MVP state machine", () => {
  it("enumerates only the approved states and atomic transitions", () => {
    expect(Object.keys(MVP_STATE_TRANSITIONS).sort()).toEqual([
      "answering",
      "closed",
      "expired",
      "final_result",
      "letter_selection",
      "lobby",
      "reveal",
      "round_result",
    ]);
    for (const transitions of Object.values(MVP_STATE_TRANSITIONS)) {
      expect(transitions.every((transition) => transition.atomic)).toBe(true);
    }
  });

  it.each([
    ["lobby", "game.start", "host", "letter_selection"],
    ["letter_selection", "letter.reshuffle", "host", "letter_selection"],
    ["letter_selection", "letter.accept", "host", "answering"],
    ["answering", "answer.update_draft", "authenticated_member", "answering"],
    ["answering", "answer.submit", "authenticated_member", "answering"],
    ["answering", "round.reveal", "host", "reveal"],
    ["reveal", "reveal.next_category", "host", "conditional"],
    ["round_result", "round.next", "host", "conditional"],
  ])("contains %s --%s for %s", (state, event, actor, target) => {
    const rule = transitionRule(state as RoomState, event as never);
    expect(rule).toMatchObject({ event, actor, target, atomic: true });
  });

  it("has no outgoing user transition from terminal states", () => {
    expect(MVP_STATE_TRANSITIONS.closed).toEqual([]);
    expect(MVP_STATE_TRANSITIONS.expired).toEqual([]);
  });
});
