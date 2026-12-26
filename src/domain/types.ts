export interface Bay {
  readonly bay_id: number;
  readonly depot_id: number;
  readonly label: string;
  readonly max_kw: number;
}

export interface Reservation {
  readonly id: number;
  readonly depot_id: number;
  readonly bay_id: number;
  readonly vehicle_id: string;
  readonly start_min: number;
  readonly end_min: number;
  readonly kw: number;
  readonly created_at: string;
}

export interface LoadSegment {
  readonly start_min: number;
  readonly end_min: number;
  readonly kw: number;
  readonly reservation_ids: readonly number[];
}

export interface InvariantReport {
  readonly ok: boolean;
  readonly peak_kw: number;
  readonly limit_kw: number;
  readonly violations: readonly string[];
  readonly timeline: readonly LoadSegment[];
}

export type ReserveOutcome =
  | {
      readonly ok: true;
      readonly outcome: "booked";
      readonly reservation: Reservation;
      readonly peak_kw_after: number;
      readonly limit_kw: number;
    }
  | {
      readonly ok: false;
      readonly outcome:
        | "rejected_invalid_input"
        | "rejected_bay_not_found"
        | "rejected_bay_cap_exceeded"
        | "rejected_bay_occupied"
        | "rejected_capacity_exceeded";
      readonly message: string;
      readonly peak_kw: number;
      readonly limit_kw: number;
      readonly conflicting_ids: readonly number[];
    };
