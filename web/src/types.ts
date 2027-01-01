export type Bytes = Uint8Array<ArrayBuffer>;

/** The part of the WASM `Room` the app uses. */
export interface Room {
  add_segment(at: number, kind: number, widthCm: number): string;
  move_segment(id: string, to: number): void;
  set_width(id: string, widthCm: number): void;
  delete_segment(id: string): void;
  add_note(text: string): string;
  view_text(): string;
  visible_ids(): string[];
  visible_kinds(): Uint8Array;
  visible_widths(): Uint32Array;
  snapshot(): Bytes;
  version(): Bytes;
  export_since(version: Bytes): Bytes;
  sync_import(data: Bytes): void;
  export_file(): Bytes;
  import_file(bytes: Bytes): void;
  undo(): Uint32Array;
  redo(): Uint32Array;
  can_undo(): boolean;
  can_redo(): boolean;
  room_id(): bigint;
  set_total(totalCm: number): void;
  set_title(title: string): void;
  /** `plan` is a plan id, or '' for the street as it is today. */
  add_segment_in(plan: string, at: number, kind: number, widthCm: number): string;
  add_plan(name: string, kinds: Uint8Array, widthsCm: Uint32Array): string;
  rename_plan(id: string, name: string): void;
  delete_plan(id: string): void;
  replace_section(plan: string, kinds: Uint8Array, widthsCm: Uint32Array): void;
  /** Without a place the pin is about the junction. */
  add_pin_in(plan: string, atCm: number | undefined, text: string): string;
  delete_pin(id: string): void;
  vote(participant: string, ranking: string): void;
  /** Read with `readModel`. */
  rows(): string[];
}

export interface RoomClass {
  create(room: bigint, totalCm: number, peer: bigint): Room;
  join(snapshot: Bytes, peer: bigint): Room;
}

/** An update that changes nothing is a frame with no entries. */
export const EMPTY_UPDATE = 12;
