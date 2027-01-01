// Ranked-choice count (instant runoff). The rules, ties included, are in docs/WORKSHOP.md.

export type Round = {
  counts: [plan: string, votes: number][];
  /** Ballots with no remaining choice. */
  exhausted: number;
  /** The plan dropped after this round, if the count went on. */
  out: string | null;
};
export type Result = {
  /** Ballots that rank at least one candidate. */
  ballots: number;
  /** One id: that plan won. Several: the count does not separate them. None: no ballots. */
  winners: string[];
  rounds: Round[];
};

function count(ballots: string[][], standing: string[]): Map<string, number> {
  const counts = new Map(standing.map((id) => [id, 0]));
  for (const ballot of ballots) {
    const choice = ballot.find((id) => counts.has(id));
    if (choice !== undefined) counts.set(choice, counts.get(choice)! + 1);
  }
  return counts;
}

/** Who can win, over every order in which tied last places could be dropped. */
function possible(ballots: string[][], standing: string[]): { winners: string[]; last: string[] } {
  const counts = count(ballots, standing);
  const active = [...counts.values()].reduce((a, b) => a + b, 0);
  if (standing.length === 1 || active === 0) return { winners: standing, last: [] };
  const majority = standing.find((id) => counts.get(id)! * 2 > active);
  if (majority !== undefined) return { winners: [majority], last: [] };
  const least = Math.min(...counts.values());
  const last = standing.filter((id) => counts.get(id) === least);
  const all = new Set(last.flatMap((out) => possible(ballots, standing.filter((id) => id !== out)).winners));
  return { winners: standing.filter((id) => all.has(id)), last };
}

/** `plans` is the list of candidates. Anything else on a ballot is skipped. */
export function tally(plans: string[], votes: Iterable<string[]>): Result {
  const ballots = [...votes].map((b) => b.filter((id) => plans.includes(id))).filter((b) => b.length > 0);
  if (!ballots.length || !plans.length) return { ballots: 0, winners: [], rounds: [] };
  const rounds: Round[] = [];
  let standing = plans;
  for (;;) {
    const { last } = possible(ballots, standing);
    const counts = count(ballots, standing);
    const active = [...counts.values()].reduce((a, b) => a + b, 0);
    const without = (out: string) => standing.filter((id) => id !== out);
    // When the choice among tied last places matters, stop: no order is the right one.
    const outcomes = new Set(last.map((out) => possible(ballots, without(out)).winners.join()));
    const out = outcomes.size === 1 ? last[0]! : null;
    rounds.push({ counts: [...counts], exhausted: ballots.length - active, out });
    if (out === null) break;
    standing = without(out);
  }
  return { ballots: ballots.length, winners: possible(ballots, plans).winners, rounds };
}
