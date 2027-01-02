// What was going on when a page did not load: requests without an answer, what the server saw
// and when, whether the other tabs still respond, and how busy the machine was.
import { cpus } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const KEEP_MS = 15_000;

export function watchServer(server) {
  const start = performance.now();
  const now = () => Math.round(performance.now() - start);
  const entries = [];
  const note = (entry) => {
    entries.push(entry);
    while (entries[0].at < now() - KEEP_MS) entries.shift();
    return entry;
  };
  let sockets = 0;
  server.on('connection', (socket) => {
    const id = ++sockets;
    socket.streetId = id;
    note({ at: now(), what: `socket ${id} opened` });
    socket.on('close', () => note({ at: now(), what: `socket ${id} closed` }));
  });
  server.on('request', (req, res) => {
    const entry = note({ at: now(), what: `${req.url.split('?')[0]} on socket ${req.socket.streetId}`, answered: null });
    res.on('finish', () => (entry.answered = now()));
  });
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const load = [];
  const total = () => cpus().reduce(([b, t], { times: { user, nice, sys, idle, irq } }) => [b + user + nice + sys + irq, t + user + nice + sys + irq + idle], [0, 0]);
  let last = total();
  const timer = setInterval(() => {
    const next = total();
    load.push(Math.round((100 * (next[0] - last[0])) / (next[1] - last[1] || 1)));
    if (load.length > KEEP_MS / 1000) load.shift();
    last = next;
    delay.reset();
  }, 1000);
  timer.unref();
  return { now, entries, load, lagMs: () => Math.round(delay.max / 1e6) };
}

const within = (promise, ms, otherwise) =>
  Promise.race([promise.catch((e) => String(e.message).split('\n')[0]), new Promise((r) => setTimeout(r, ms, otherwise))]);

/** The address of a tab without the fragment, which holds the room key. */
const label = (page) => page.url().split('#')[0].replace(/^.*\//, '') || page.url();

/** `page.goto`, with its time noted in `times` and a report in the error if it fails. */
export async function visit(page, url, watch, times) {
  const sent = new Map();
  const name = (r) => new URL(r.url()).pathname;
  const begin = watch.now();
  const on = {
    request: (r) => sent.set(r, { url: name(r), sent: watch.now() }),
    response: (r) => (sent.get(r.request()).headers = watch.now()),
    requestfinished: (r) => (sent.get(r).done = watch.now()),
    requestfailed: (r) => (sent.get(r).failed = r.failure()?.errorText),
    domcontentloaded: () => sent.set('dom', { event: 'domcontentloaded', at: watch.now() }),
  };
  for (const [event, f] of Object.entries(on)) page.on(event, f);
  try {
    await page.goto(url);
    times.push(watch.now() - begin);
  } catch (error) {
    const tabs = [];
    for (const other of page.context().pages()) {
      const asked = watch.now();
      const seen = await within(
        other.evaluate(() => ({ ready: document.readyState, visible: document.visibilityState, ...document.body?.dataset, hash: undefined })),
        2000,
        'no answer in 2 s',
      );
      tabs.push({ tab: label(other), ms: watch.now() - asked, seen });
    }
    const report = {
      page: new URL(url).search,
      begin,
      failed: watch.now(),
      requests: [...sent.values()],
      server: watch.entries.filter((e) => e.at >= begin - 2000),
      tabs,
      cpuPercentPerSecond: watch.load,
      serverLagMs: watch.lagMs(),
    };
    error.message = `${error.message.split('\n')[0]}\n${JSON.stringify(report)}`;
    throw error;
  } finally {
    for (const [event, f] of Object.entries(on)) page.off(event, f);
  }
}

/**
 * For `context.addInitScript`: notes what every tab signals and how its connections fare. The
 * signals are sealed, so they are read where the page seals and opens them; only their type and
 * the first four characters of the two ids are kept, never a key or an address.
 */
export function traceConnections() {
  // about:blank is no secure context: it has nothing to trace.
  if (!globalThis.SubtleCrypto) return;
  const lines = [];
  const open = [];
  const note = (what) => {
    lines.push(`${Math.round(performance.timeOrigin + performance.now()) % 1e6} ${what}`);
    if (lines.length > 300) lines.shift();
  };
  const signal = (direction, data) => {
    if (data[0] !== 0x7b) return;
    try {
      const { from, to, type, candidate } = JSON.parse(new TextDecoder().decode(data));
      const where = candidate ? ` ${/ typ (\w+)/.exec(candidate.candidate)?.[1]}${/\.local /.test(candidate.candidate) ? ' mDNS' : ''}` : '';
      note(`${direction} ${type}${where} ${from.slice(0, 4)}>${to?.slice(0, 4) ?? 'all'}`);
    } catch {
      // Not a signal.
    }
  };
  const { encrypt, decrypt } = SubtleCrypto.prototype;
  SubtleCrypto.prototype.encrypt = function (how, key, data) {
    signal('out', data);
    return encrypt.call(this, how, key, data);
  };
  SubtleCrypto.prototype.decrypt = async function (how, key, data) {
    const plain = await decrypt.call(this, how, key, data);
    signal('in ', new Uint8Array(plain));
    return plain;
  };
  let count = 0;
  const Native = RTCPeerConnection;
  globalThis.RTCPeerConnection = class extends Native {
    constructor(config) {
      super(config);
      const n = ++count;
      const entry = { n, ref: new WeakRef(this), from: performance.now(), openedMs: null, closedMs: null };
      open.push(entry);
      this.street = entry;
      note(`pc${n} new`);
      this.addEventListener('connectionstatechange', () => {
        if (this.connectionState === 'connected') entry.openedMs ??= Math.round(performance.now() - entry.from);
      });
      for (const [event, state] of [['connectionstatechange', 'connectionState'], ['iceconnectionstatechange', 'iceConnectionState'], ['icegatheringstatechange', 'iceGatheringState'], ['signalingstatechange', 'signalingState']])
        this.addEventListener(event, () => note(`pc${n} ${state} ${this[state]}`));
    }
    close() {
      if (this.street.closedMs === null) {
        this.street.closedMs = Math.round(performance.now() - this.street.from);
        note(`pc${this.street.n} closed by the page`);
      }
      super.close();
    }
  };
  for (const step of ['setLocalDescription', 'setRemoteDescription', 'addIceCandidate']) {
    const native = Native.prototype[step];
    Native.prototype[step] = async function (...given) {
      try {
        await native.apply(this, given);
      } catch (error) {
        note(`pc${this.street.n} refused ${step}: ${error.name}: ${error.message.slice(0, 200)}`);
        throw error;
      }
    };
  }
  /** How long every connection took to open; `slow` if one needed over a second or never opened. */
  globalThis.streetOpened = () => ({
    opened: open.filter((e) => e.openedMs !== null).map((e) => e.openedMs),
    slow: open.some((e) => (e.openedMs === null ? e.closedMs !== null || performance.now() - e.from > 1000 : e.openedMs > 1000)),
  });
  globalThis.streetTrace = async () => {
    const connections = [];
    for (const { n, ref } of open) {
      const pc = ref.deref();
      if (!pc || pc.signalingState === 'closed') continue;
      const stats = [...(await pc.getStats()).values()];
      connections.push({
        pc: n,
        states: [pc.signalingState, pc.iceGatheringState, pc.iceConnectionState, pc.connectionState],
        candidatesInSdp: [pc.localDescription, pc.remoteDescription].map((d) => d?.sdp.match(/a=candidate/g)?.length ?? 0),
        candidates: stats.filter((s) => /-candidate$/.test(s.type)).map((s) => `${s.type} ${s.candidateType} ${s.protocol}`),
        pairs: stats.filter((s) => s.type === 'candidate-pair').map((s) => `${s.state} sent ${s.requestsSent} answered ${s.responsesReceived} asked ${s.requestsReceived}`),
        channels: stats.filter((s) => s.type === 'data-channel').map((s) => s.state),
      });
    }
    return { connections, lines };
  };
}

/** The times to open a connection in the tabs that are open, and a report if one of them was slow. */
export async function connectionTimes(context) {
  const all = [];
  for (const page of context.pages())
    if (page.url().startsWith('http')) all.push(await within(page.evaluate(() => globalThis.streetOpened()), 3000, 'no answer in 3 s'));
  const seen = all.filter((x) => typeof x !== 'string');
  return { opened: seen.flatMap((x) => x.opened), report: seen.some((x) => x.slow) ? await connectionReport(context) : '' };
}

/** What `traceConnections` noted in every open tab, as text. */
export async function connectionReport(context) {
  const out = [];
  for (const page of context.pages()) {
    if (!page.url().startsWith('http')) continue;
    const seen = await within(
      page.evaluate(async () => ({ state: { ...document.body.dataset, hash: undefined }, visible: document.visibilityState, ...(await globalThis.streetTrace()) })),
      3000,
      'no answer in 3 s',
    );
    if (typeof seen === 'string') out.push(`${label(page)}: ${seen}`);
    else out.push(`${label(page)} ${JSON.stringify(seen.state)} ${seen.visible}`, ...seen.connections.map((c) => `  ${JSON.stringify(c)}`), ...seen.lines.map((l) => `  ${l}`));
  }
  return out.join('\n');
}
