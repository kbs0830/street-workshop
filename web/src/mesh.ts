// Direct WebRTC connections between everyone in a room, signalled over BroadcastChannel,
// so only between tabs of one browser. No STUN or TURN: NAT traversal is not tested.
// Signalling and data are both sealed with the room key.
import { Reassembler, split } from './chunks.ts';
import { KIND, open, seal } from './crypto.ts';
import type { Kind } from './crypto.ts';
import type { Bytes } from './types.ts';

type Signal = {
  from: string;
  to: string | null;
  type: 'hello' | 'offer' | 'answer' | 'ice';
  sdp?: string;
  candidate?: RTCIceCandidateInit;
};

type Peer = {
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  parts: Reassembler;
  inbox: Promise<unknown>;
  ready: boolean;
};

export type Events = {
  open(peer: string): void;
  message(peer: string, kind: Kind, data: Bytes): void;
  close(peer: string): void;
  /** Something arrived that the room key does not open. */
  rejected(): void;
};

const MAX_PEERS = 24;
const CONNECT_MS = 10_000;
const RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;
const ID = /^[0-9a-f]{16}$/;
const DATA_KINDS = [KIND.have, KIND.update, KIND.presence] as const;

export class Mesh {
  #key: CryptoKey;
  #room: bigint;
  #channelName: string;
  #events: Events;
  #signals: BroadcastChannel | null = null;
  #peers = new Map<string, Peer>();
  #me = '';
  #outbox: Promise<unknown> = Promise.resolve();
  #signalsIn: Promise<unknown> = Promise.resolve();
  #messageId = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** Handshakes that failed since the last connection that opened. */
  #failures = 0;

  constructor(key: CryptoKey, room: bigint, roomHex: string, events: Events) {
    this.#key = key;
    this.#room = room;
    this.#channelName = `street-signal-${roomHex}`;
    this.#events = events;
  }

  get online(): boolean {
    return this.#signals !== null;
  }

  peers(): string[] {
    return [...this.#peers].filter(([, p]) => p.ready).map(([id]) => id);
  }

  start(): void {
    if (this.#signals) return;
    // A new id each time, so nothing left over from an earlier connection matches.
    this.#me = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    this.#signals = new BroadcastChannel(this.#channelName);
    this.#signals.onmessage = ({ data }) => {
      this.#signalsIn = this.#signalsIn.then(() => this.#receiveSignal(data)).catch(() => {});
    };
    this.#hello(null);
  }

  stop(): void {
    this.#signals?.close();
    this.#signals = null;
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#failures = 0;
    for (const id of [...this.#peers.keys()]) this.#drop(id);
  }

  /** To one peer, or to all that are connected. Order of calls is preserved. */
  send(kind: Kind, plain: Bytes, to?: string): void {
    if (!(to ? this.#peers.get(to)?.ready : this.peers().length)) return;
    this.#outbox = this.#outbox
      .then(async () => {
        const frames = split(await seal(this.#key, this.#room, kind, plain), ++this.#messageId);
        for (const [id, peer] of this.#peers) {
          if ((to && id !== to) || peer.channel?.readyState !== 'open') continue;
          try {
            frames.forEach((f) => peer.channel!.send(f));
          } catch {
            // A full or closing channel: reconnecting brings the peer up to date.
            this.#drop(id);
          }
        }
      })
      .catch(() => {});
  }

  #hello(to: string | null): void {
    this.#signal({ from: this.#me, to, type: 'hello' });
  }

  #signal(signal: Signal): void {
    this.#outbox = this.#outbox
      .then(async () => {
        const plain = new TextEncoder().encode(JSON.stringify(signal));
        const packet = await seal(this.#key, this.#room, KIND.signal, plain);
        this.#signals?.postMessage(packet);
      })
      .catch(() => {});
  }

  async #receiveSignal(data: unknown): Promise<void> {
    if (!(data instanceof Uint8Array)) return;
    const opened = await open(this.#key, this.#room, data as Bytes, [KIND.signal]);
    if (!opened) return this.#events.rejected();
    const s = JSON.parse(new TextDecoder().decode(opened.data)) as Signal;
    if (!this.#signals || !ID.test(s.from) || s.from === this.#me || (s.to !== null && s.to !== this.#me)) return;
    const known = this.#peers.get(s.from);
    // The smaller id always offers, so two newcomers never offer to each other.
    const offers = this.#me < s.from;
    if (s.type === 'hello') {
      if (known) return;
      if (!offers) {
        if (s.to === null) this.#hello(s.from);
        return;
      }
      const peer = this.#connect(s.from);
      if (!peer) return;
      this.#attach(s.from, peer, peer.pc.createDataChannel('crdt'));
      await peer.pc.setLocalDescription();
      this.#signal({ from: this.#me, to: s.from, type: 'offer', sdp: peer.pc.localDescription!.sdp });
    } else if (s.type === 'offer' && !known && !offers) {
      const peer = this.#connect(s.from);
      if (!peer) return;
      await peer.pc.setRemoteDescription({ type: 'offer', sdp: s.sdp! });
      await peer.pc.setLocalDescription();
      this.#signal({ from: this.#me, to: s.from, type: 'answer', sdp: peer.pc.localDescription!.sdp });
    } else if (s.type === 'answer' && known?.pc.signalingState === 'have-local-offer') {
      await known.pc.setRemoteDescription({ type: 'answer', sdp: s.sdp! });
    } else if (s.type === 'ice' && known?.pc.remoteDescription) {
      await known.pc.addIceCandidate(s.candidate);
    }
  }

  #connect(id: string): Peer | null {
    if (this.#peers.size >= MAX_PEERS) return null;
    const pc = new RTCPeerConnection({ iceServers: [] });
    const peer: Peer = { pc, channel: null, parts: new Reassembler(), inbox: Promise.resolve(), ready: false };
    this.#peers.set(id, peer);
    pc.onicecandidate = (e) =>
      e.candidate && this.#signal({ from: this.#me, to: id, type: 'ice', candidate: e.candidate.toJSON() });
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.#drop(id);
    };
    pc.ondatachannel = (e) => this.#attach(id, peer, e.channel);
    // An offer nobody answers (a replayed one, or a tab that left) does not stay around.
    setTimeout(() => !peer.ready && this.#peers.get(id) === peer && this.#drop(id), CONNECT_MS);
    return peer;
  }

  #attach(id: string, peer: Peer, channel: RTCDataChannel): void {
    peer.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => {
      peer.ready = true;
      this.#failures = 0;
      this.#events.open(id);
    };
    channel.onclose = () => this.#peers.get(id) === peer && this.#drop(id);
    channel.onmessage = ({ data }) => {
      const packet = peer.parts.push(new Uint8Array(data as ArrayBuffer));
      if (!packet) return;
      peer.inbox = peer.inbox
        .then(async () => {
          const opened = await open(this.#key, this.#room, packet, DATA_KINDS);
          if (!opened) this.#events.rejected();
          else if (this.#peers.get(id) === peer) this.#events.message(id, opened.kind, opened.data);
        })
        .catch(() => {});
    };
  }

  #drop(id: string): void {
    const peer = this.#peers.get(id);
    if (!peer) return;
    this.#peers.delete(id);
    peer.channel?.close();
    peer.pc.close();
    if (peer.ready) this.#events.close(id);
    else this.#failures += 1;
    this.#askAgain();
  }

  /**
   * Still online: say hello again, in case only this connection broke or never opened. Tabs that
   * left do not answer, so this ends by itself; one hello at a time, further apart after each failure.
   */
  #askAgain(): void {
    if (!this.#signals || this.#retry !== undefined) return;
    const wait = Math.min(RETRY_MS * 2 ** this.#failures, MAX_RETRY_MS);
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      this.#hello(null);
    }, wait + Math.random() * RETRY_MS);
  }
}
