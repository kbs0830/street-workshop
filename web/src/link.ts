// A room link is `#room=<16 hex>&key=<base64url of 32 bytes>`. The fragment is not part of
// any HTTP request. Nothing here may put the key into an error or a log.
import type { Bytes } from './types.ts';

export type Link = { room: bigint; roomHex: string; key: Bytes };

const PATTERN = /^#room=([0-9a-f]{16})&key=([A-Za-z0-9_-]{43})$/;

export function parseLink(hash: string): Link | null {
  const match = PATTERN.exec(hash);
  if (!match) return null;
  const [, roomHex, text] = match as unknown as [string, string, string];
  const binary = atob(`${text.replaceAll('-', '+').replaceAll('_', '/')}=`);
  const key = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const room = BigInt(`0x${roomHex}`);
  return key.length === 32 && room !== 0n ? { room, roomHex, key } : null;
}

export function formatLink(room: Bytes, key: Bytes): string {
  const hex = Array.from(room, (b) => b.toString(16).padStart(2, '0')).join('');
  const text = btoa(String.fromCharCode(...key)).replaceAll('+', '-').replaceAll('/', '_').replace('=', '');
  return `#room=${hex}&key=${text}`;
}

export function newLink(): string {
  return formatLink(crypto.getRandomValues(new Uint8Array(8)), crypto.getRandomValues(new Uint8Array(32)));
}
