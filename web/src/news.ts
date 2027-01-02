// What other people changed, as one sentence for a screen reader. Changes are collected and
// told together: the page decides how often (app.ts).
import { t } from './i18n.ts';
import { clip, metres } from './model.ts';
import type { Model, Section } from './model.ts';

const content = (s: Section): string => [...s.blocks, ...s.overflow].map((b) => `${b.id} ${b.kind} ${metres(b.width)}`).join();

export class News {
  #sections = new Map<string, string>();
  #added = new Map<string, string>();
  #gone = new Map<string, string>();
  #renamed = new Map<string, string>();
  #pinsAdded = 0;
  #pinsGone = 0;
  #votes = false;
  #street = false;

  add(before: Model, after: Model): void {
    const old = new Map([before.base, ...before.plans].map((s) => [s.id, s]));
    for (const section of [after.base, ...after.plans]) {
      const was = old.get(section.id);
      old.delete(section.id);
      if (!was) this.#added.set(section.id, section.name);
      else {
        if (content(was) !== content(section)) this.#sections.set(section.id, section.name);
        if (was.stored !== section.stored) this.#renamed.set(section.id, section.name);
      }
    }
    for (const [id, { name }] of old) this.#gone.set(id, name);
    const pins = new Set(before.pins.map((p) => p.id));
    const kept = after.pins.filter((p) => pins.has(p.id)).length;
    this.#pinsAdded += after.pins.length - kept;
    this.#pinsGone += before.pins.length - kept;
    const votes = (m: Model) => [...m.votes].map(([who, ranking]) => `${who} ${ranking.join()}`).sort().join('\n');
    this.#votes ||= votes(before) !== votes(after);
    this.#street ||= before.title !== after.title || before.total !== after.total;
  }

  /** The sentence, empty if there is nothing to tell. Starts over afterwards. */
  take(): string {
    const say = t();
    const names = (map: Map<string, string>) => say.join([...map.values()].map((name) => say.quote(clip(name, 30))));
    const parts = [
      this.#sections.size && say.newsSections(names(this.#sections)),
      this.#added.size && say.newsPlansAdded(names(this.#added)),
      this.#gone.size && say.newsPlansGone(names(this.#gone)),
      this.#renamed.size && say.newsRenamed(names(this.#renamed)),
      this.#pinsAdded && say.newsPinsAdded(this.#pinsAdded),
      this.#pinsGone && say.newsPinsGone(this.#pinsGone),
      this.#votes && say.newsVotes,
      this.#street && say.newsStreet,
    ].filter((part) => typeof part === 'string');
    for (const map of [this.#sections, this.#added, this.#gone, this.#renamed]) map.clear();
    this.#pinsAdded = this.#pinsGone = 0;
    this.#votes = this.#street = false;
    return parts.length ? say.news(parts) : '';
  }
}
