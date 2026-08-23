export type PrivacyBoundary =
  | "member_read_server_snapshot"
  | "owner_raw_read"
  | "safe_current_category_read"
  | "server_mutation_only";

export interface EntitySchemaContract {
  readonly table: string;
  readonly requiredFields: readonly string[];
  readonly uniqueKeys: readonly (readonly string[])[];
  readonly privacy: PrivacyBoundary;
  readonly notes: string;
}

/** Typed acceptance fixture mirrored by supabase/migrations/0001_m0_contract.sql. */
export interface MvpSchemaContract {
  readonly Room: EntitySchemaContract;
  readonly Player: EntitySchemaContract;
  readonly Category: EntitySchemaContract;
  readonly Round: EntitySchemaContract;
  readonly Submission: EntitySchemaContract;
  readonly Answer: EntitySchemaContract;
}

export const MVP_SCHEMA_CONTRACT: MvpSchemaContract = {
  Room: {
    table: "rooms",
    requiredFields: [
      "id",
      "code",
      "game_type",
      "state",
      "host_player_id",
      "total_rounds",
      "current_round_number",
      "current_reveal_index",
      "version",
      "accepted_letters",
      "pool_version",
      "last_meaningful_activity_at",
      "expires_at",
    ],
    uniqueKeys: [["code"]],
    privacy: "member_read_server_snapshot",
    notes:
      "Browsers cannot directly mutate room state, host, version, letter, or score.",
  },
  Player: {
    table: "players",
    requiredFields: [
      "id",
      "room_id",
      "auth_user_id",
      "display_name",
      "normalized_name",
      "joined_order",
      "connection_status",
      "total_score",
      "joined_at",
      "last_seen_at",
      "grace_until",
    ],
    uniqueKeys: [
      ["room_id", "normalized_name"],
      ["room_id", "auth_user_id"],
    ],
    privacy: "member_read_server_snapshot",
    notes:
      "Membership is room-scoped; auth ids are never sent in a sanitized snapshot.",
  },
  Category: {
    table: "categories",
    requiredFields: ["id", "room_id", "name", "normalized_name", "sort_order"],
    uniqueKeys: [
      ["room_id", "normalized_name"],
      ["room_id", "sort_order"],
    ],
    privacy: "member_read_server_snapshot",
    notes: "Category text is untrusted plain text and is ordered per room.",
  },
  Round: {
    table: "rounds",
    requiredFields: [
      "id",
      "room_id",
      "round_number",
      "status",
      "candidate_letter",
      "accepted_letter",
      "rejected_letters",
      "selection_cycle",
      "version",
      "last_command_idempotency_key",
      "current_reveal_index",
      "scores_frozen",
      "player_scores",
      "category_scores",
    ],
    uniqueKeys: [["room_id", "round_number"]],
    privacy: "member_read_server_snapshot",
    notes:
      "Raw answer data is not stored on the round and reveal index is zero-based.",
  },
  Submission: {
    table: "submissions",
    requiredFields: [
      "id",
      "room_id",
      "round_id",
      "player_id",
      "status",
      "submitted_at",
      "updated_at",
    ],
    uniqueKeys: [["round_id", "player_id"]],
    privacy: "owner_raw_read",
    notes:
      "Other players receive only submitted flags through the server snapshot.",
  },
  Answer: {
    table: "answers",
    requiredFields: [
      "id",
      "submission_id",
      "category_id",
      "raw_value",
      "normalized_value",
      "score",
    ],
    uniqueKeys: [["submission_id", "category_id"]],
    privacy: "owner_raw_read",
    notes:
      "Only the current revealed category is projected to room members after atomic freeze.",
  },
};

export const MVP_RLS_BOUNDARIES = Object.freeze({
  room: "member metadata through sanitized snapshot; mutation through server transaction",
  player:
    "own membership row for raw auth identity; room directory through sanitized snapshot",
  category: "room member read; server-only writes",
  round: "room member read through sanitized snapshot; server-only writes",
  submission: "owner raw read; server-only writes and immutable submit",
  answer:
    "owner raw read before reveal; current-category safe projection after reveal",
} as const);
