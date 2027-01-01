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
