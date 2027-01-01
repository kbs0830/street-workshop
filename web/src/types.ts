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
}

export interface RoomClass {
  create(room: bigint, totalCm: number, peer: bigint): Room;
  join(snapshot: Bytes, peer: bigint): Room;
}

/** An update that changes nothing is a frame with no entries. */
export const EMPTY_UPDATE = 12;
