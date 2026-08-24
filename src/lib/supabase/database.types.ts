export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      rooms: {
        Row: {
          id: string;
          code: string;
          game_type: "abc_five_basics";
          state:
            | "lobby"
            | "letter_selection"
            | "answering"
            | "reveal"
            | "round_result"
            | "final_result"
            | "closed"
            | "expired";
          host_player_id: string | null;
          total_rounds: number;
          current_round_number: number | null;
          current_reveal_index: number | null;
          version: number;
          accepted_letters: string[];
          pool_version: string;
          created_at: string;
          updated_at: string;
          last_meaningful_activity_at: string;
          expires_at: string;
          expired_at: string | null;
        };
        Insert: {
          id: string;
          code: string;
          game_type?: "abc_five_basics";
          state?: Database["public"]["Enums"]["room_state"];
          host_player_id?: string | null;
          total_rounds: number;
          current_round_number?: number | null;
          current_reveal_index?: number | null;
          version?: number;
          accepted_letters?: string[];
          pool_version: string;
          created_at?: string;
          updated_at?: string;
          last_meaningful_activity_at?: string;
          expires_at: string;
          expired_at?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["rooms"]["Insert"]>;
        Relationships: [];
      };
      players: {
        Row: {
          id: string;
          room_id: string;
          auth_user_id: string;
          display_name: string;
          normalized_name: string;
          joined_order: number;
          connection_status: Database["public"]["Enums"]["connection_status"];
          total_score: number;
          created_at: string;
          updated_at: string;
          joined_at: string;
          last_seen_at: string;
          grace_until: string | null;
        };
        Insert: {
          id: string;
          room_id: string;
          auth_user_id: string;
          display_name: string;
          normalized_name: string;
          joined_order: number;
          connection_status?: Database["public"]["Enums"]["connection_status"];
          total_score?: number;
          created_at?: string;
          updated_at?: string;
          joined_at?: string;
          last_seen_at?: string;
          grace_until?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["players"]["Insert"]>;
        Relationships: [];
      };
      categories: {
        Row: {
          id: string;
          room_id: string;
          name: string;
          normalized_name: string;
          sort_order: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          room_id: string;
          name: string;
          normalized_name: string;
          sort_order: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["categories"]["Insert"]>;
        Relationships: [];
      };
      rounds: {
        Row: {
          id: string;
          room_id: string;
          round_number: number;
          status: Database["public"]["Enums"]["round_state"];
          candidate_letter: string;
          accepted_letter: string | null;
          rejected_letters: string[];
          selection_cycle: number;
          version: number;
          last_command_idempotency_key: string | null;
          current_reveal_index: number | null;
          scores_frozen: boolean;
          category_scores: Json;
          player_scores: Json;
          created_at: string;
          updated_at: string;
          revealed_at: string | null;
          completed_at: string | null;
        };
        Insert: {
          id: string;
          room_id: string;
          round_number: number;
          status: Database["public"]["Enums"]["round_state"];
          candidate_letter: string;
          accepted_letter?: string | null;
          rejected_letters?: string[];
          selection_cycle?: number;
          version?: number;
          last_command_idempotency_key?: string | null;
          current_reveal_index?: number | null;
          scores_frozen?: boolean;
          category_scores?: Json;
          player_scores?: Json;
          created_at?: string;
          updated_at?: string;
          revealed_at?: string | null;
          completed_at?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["rounds"]["Insert"]>;
        Relationships: [];
      };
      submissions: {
        Row: {
          id: string;
          room_id: string;
          round_id: string;
          player_id: string;
          status: Database["public"]["Enums"]["submission_status"];
          created_at: string;
          updated_at: string;
          submitted_at: string | null;
        };
        Insert: {
          id: string;
          room_id: string;
          round_id: string;
          player_id: string;
          status?: Database["public"]["Enums"]["submission_status"];
          created_at?: string;
          updated_at?: string;
          submitted_at?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["submissions"]["Insert"]>;
        Relationships: [];
      };
      answers: {
        Row: {
          id: string;
          room_id: string;
          submission_id: string;
          category_id: string;
          raw_value: string;
          normalized_value: string;
          score: number | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          room_id: string;
          submission_id: string;
          category_id: string;
          raw_value: string;
          normalized_value: string;
          score?: number | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["answers"]["Insert"]>;
        Relationships: [];
      };
      room_command_receipts: {
        Row: {
          auth_user_id: string;
          idempotency_key: string;
          command_type:
            | "room.create"
            | "room.join"
            | "game.start"
            | "letter.reshuffle"
            | "letter.accept"
            | "answer.update_draft"
            | "answer.submit"
            | "round.reveal"
            | "reveal.next_category"
            | "round.next"
            | "session.reconnect";
          fingerprint: string;
          room_id: string | null;
          result: Json;
          created_at: string;
        };
        Insert: {
          auth_user_id: string;
          idempotency_key: string;
          command_type:
            | "room.create"
            | "room.join"
            | "game.start"
            | "letter.reshuffle"
            | "letter.accept"
            | "answer.update_draft"
            | "answer.submit"
            | "round.reveal"
            | "reveal.next_category"
            | "round.next"
            | "session.reconnect";
          fingerprint: string;
          room_id?: string | null;
          result: Json;
          created_at?: string;
        };
        Update: Partial<
          Database["public"]["Tables"]["room_command_receipts"]["Insert"]
        >;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      room_sync: {
        Args: { target_room_id: string };
        Returns: Json;
      };
      room_set_connection_status: {
        Args: {
          target_room_id: string;
          next_status: Database["public"]["Enums"]["connection_status"];
        };
        Returns: Json;
      };
      room_set_connection_context: {
        Args: {
          target_room_id: string;
          target_context_id: string;
          context_active: boolean;
          next_status: Database["public"]["Enums"]["connection_status"];
        };
        Returns: Json;
      };
      room_recover_command: {
        Args: { p_idempotency_key: string; p_command_type: string };
        Returns: Json;
      };
      room_reconnect: {
        Args: { target_room_id: string; p_idempotency_key: string };
        Returns: Json;
      };
      cleanup_expired_rooms: {
        Args: { batch_size?: number };
        Returns: Json;
      };
      cleanup_connection_contexts: {
        Args: { batch_size?: number };
        Returns: Json;
      };
      room_create: {
        Args: {
          p_display_name: string;
          p_total_rounds?: number;
          p_categories?: Json;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      room_join: {
        Args: {
          p_room_code: string;
          p_display_name: string;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      room_start: {
        Args: {
          target_room_id: string;
          expected_version: number;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      letter_reshuffle: {
        Args: {
          target_room_id: string;
          expected_version: number;
          expected_candidate_letter: string;
          p_idempotency_key: string;
          expected_round_number?: number;
        };
        Returns: Json;
      };
      letter_accept: {
        Args: {
          target_room_id: string;
          expected_version: number;
          expected_candidate_letter: string;
          p_idempotency_key: string;
          expected_round_number?: number;
        };
        Returns: Json;
      };
      answer_update_draft: {
        Args: {
          target_room_id: string;
          expected_version: number;
          expected_round_number: number;
          p_answers: Json;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      answer_submit: {
        Args: {
          target_room_id: string;
          expected_version: number;
          expected_round_number: number;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      round_reveal: {
        Args: {
          target_room_id: string;
          expected_version: number;
          expected_round_number: number;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      reveal_next_category: {
        Args: {
          target_room_id: string;
          expected_version: number;
          expected_round_number: number;
          expected_reveal_index: number;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      round_next: {
        Args: {
          target_room_id: string;
          expected_version: number;
          expected_round_number: number;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
    };
    Enums: {
      room_state:
        | "lobby"
        | "letter_selection"
        | "answering"
        | "reveal"
        | "round_result"
        | "final_result"
        | "closed"
        | "expired";
      round_state: "letter_selection" | "answering" | "reveal" | "round_result";
      submission_status: "draft" | "submitted";
      connection_status: "online" | "reconnecting" | "offline";
    };
    CompositeTypes: Record<string, never>;
  };
};

export type PublicTables = Database["public"]["Tables"];
export type PublicFunctions = Database["public"]["Functions"];
