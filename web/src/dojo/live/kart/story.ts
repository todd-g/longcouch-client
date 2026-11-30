/*
 * A recorded Mario Kart race told in plain words (/dojo/live?game=mk64): the
 * play-by-play beside the video and the card at the end of the race. Read
 * from the timeline's events (timeline.ts), with the noise left out: the
 * scramble for the lead off the line, a lead that changes hands for a moment,
 * a spin or a tumble with nothing worth saying behind it, and items nobody
 * would remark on. One bolt of lightning is one line, however many it shrank.
 *
 * Pure: view.ts puts these on screen, tests/ts/dojo-live-kart-view.test.ts reads them.
 */
import { countWord, listWords } from '../story.ts';
import { type KartRace, clockAt, gapBetween, raceOrder, sampleAt, shrunkAfter } from './race.ts';
import { KART_SAMPLE as K, type HitCause } from './timeline.ts';
import { BIG_ITEMS, gapWords, itemNoun, itemWords, ordinal, raceClock } from './words.ts';

export interface KartLine {
  /** When it's said, on the video's clock. */
  t: number;
  /** The race clock then, seconds: its stamp. */
  clock: number;
  /** Who it's about, the one it's about first (their colours). */
  slots: number[];
  text: string;
  /** Hits on another kart, and the finishes, are bold; quiet lines are the in-between. */
  kind: 'big' | 'line' | 'quiet';
  /** When a later line that says more takes its place (a volley's next shell); it's gone from then. */
  until?: number;
}

/** The lines on screen at `t`, in time order: said by then, and not yet replaced. */
export const linesAt = (lines: readonly KartLine[], t: number): KartLine[] =>
  lines.filter((l) => l.t <= t && (l.until === undefined || l.until > t));

/** Lead changes in the first seconds after the lights are the scramble off the line, not news. */
export const OPENING_MS = 8000;
/** A new leader has to keep it this long to get a line. */
export const LEAD_HOLD_MS = 4000;
/** A lightning bolt's hits land within this of its use. */
const LIGHTNING_MS = 1000;
/** Lightning hits this close together are one bolt. */
const BOLT_MS = 300;
/** A second shell from the same kart into the same kart this soon (a triple's next) joins the first's line. */
const VOLLEY_MS = 4000;

/** Hits a line is about: one with a cause worth saying. */
const SAID: ReadonlySet<HitCause> = new Set<HitCause>([
  'red-shell',
  'green-shell',
  'blue-shell',
  'banana',
  'fake-item-box',
  'star',
]);

/**
 * "Unfair hit Hard with a red shell." A hit's line; null for a hit with nothing worth saying behind it.
 * `shells`: how many of one kart's shells hit this one in a row ("with two red shells").
 */
export function hitLine(cause: HitCause, victim: string, by: string | 'self' | null, shells = 1): string | null {
  if (!SAID.has(cause)) return null;
  const many = shells > 1 && (cause === 'red-shell' || cause === 'green-shell');
  if (many && by !== null && by !== 'self')
    return `${by} hit ${victim} with ${countWord(shells)} ${cause === 'red-shell' ? 'red' : 'green'} shells.`;
  if (by === 'self')
    switch (cause) {
      case 'banana':
        return `${victim} spun out on its own banana.`;
      case 'fake-item-box':
        return `${victim} hit its own fake item box.`;
      case 'green-shell':
        return `${victim}'s own green shell came back and hit it.`;
      default:
        return `${victim} was hit by its own ${cause === 'red-shell' ? 'red shell' : 'blue shell'}.`;
    }
  if (by === null)
    switch (cause) {
      case 'banana':
        return `${victim} spun out on a banana.`;
      case 'fake-item-box':
        return `${victim} hit a fake item box.`;
      case 'star':
        return `A starred-up kart ran over ${victim}.`;
      default:
        return `A ${cause.replace('-', ' ')} hit ${victim}.`;
    }
  switch (cause) {
    case 'red-shell':
      return `${by} hit ${victim} with a red shell.`;
    case 'green-shell':
      return `${by} hit ${victim} with a green shell.`;
    case 'blue-shell':
      return `${by}'s blue shell blew up ${victim}.`;
    case 'banana':
      return `${victim} spun out on ${by}'s banana.`;
    case 'fake-item-box':
      return `${victim} hit ${by}'s fake item box.`;
    default:
      return `${by}, starred up, ran over ${victim}.`;
  }
}

/** The race told line by line, in time order. */
export function kartPlayByPlay(race: KartRace): KartLine[] {
  const { timeline, names } = race;
  const samples = timeline.samples;
  const name = (slot: number): string => names[slot] ?? `P${slot + 1}`;
  const lines: KartLine[] = [];
  const say = (t: number, slots: number[], text: string, kind: KartLine['kind']): void => {
    lines.push({ t, clock: clockAt(samples, t), slots, text, kind });
  };
  const course = timeline.round.course.name;
  say(0, [], `On the grid at ${course}: three laps, 150cc.`, 'quiet');
  const start = race.start;
  const firstHome = Math.min(...[...race.finishes.values()].map((f) => f.t));

  // Rocket starts land together at the lights: one line.
  const rockets = timeline.events.filter((e) => e.type === 'rocket');
  if (rockets.length)
    say(
      rockets[0]!.t,
      rockets.map((e) => e.slot),
      `${listWords(rockets.map((e) => name(e.slot)))} rocket-started.`,
      'line',
    );
  if (start !== null) say(start, [], "Green light. They're off.", 'quiet');

  leadLines(race, say, firstHome);

  // Lightning: each bolt's hits, by whoever used it, as one line.
  const bolts: { t: number; by: number | null; victims: number[] }[] = [];
  for (const e of timeline.events) {
    if (e.type !== 'hit' || e.cause !== 'lightning') continue;
    const bolt = bolts.find((b) => b.by === e.by && e.t - b.t <= BOLT_MS);
    if (bolt) bolt.victims.push(e.slot);
    else bolts.push({ t: e.t, by: e.by, victims: [e.slot] });
  }
  const said = new Set<(typeof bolts)[number]>();

  const lakitu = new Map<number, number>();
  const laps = new Set<number>();
  const volleys = new Map<string, { line: KartLine; t: number; n: number }>();
  for (const e of timeline.events) {
    switch (e.type) {
      case 'item':
        if (BIG_ITEMS.has(e.item)) say(e.t, [e.slot], `${name(e.slot)} got ${itemWords(e.item)}.`, 'line');
        break;
      case 'use': {
        if (e.item === 'blue-shell') {
          const at = sampleAt(samples, e.t);
          const first = samples[at]?.karts.findIndex((k) => k[K.rank] === 1) ?? -1;
          const at1 = first >= 0 && first !== e.slot ? ` at ${name(first)}, out in front` : '';
          say(e.t, [e.slot], `${name(e.slot)} fired a blue shell${at1}.`, 'line');
        } else if (e.item === 'lightning') {
          // Who it shrank: its hits, and anyone the samples show shrinking that a hit a moment before hid.
          const bolt = bolts.find((b) => b.by === e.slot && b.t >= e.t && b.t - e.t <= LIGHTNING_MS) ?? {
            t: e.t,
            by: e.slot,
            victims: [],
          };
          said.add(bolt);
          for (const slot of shrunkAfter(race, e.t, LIGHTNING_MS))
            if (slot !== e.slot && !bolt.victims.includes(slot)) bolt.victims.push(slot);
          if (!bolt.victims.length) break;
          bolt.victims.sort((a, b) => a - b);
          const others = timeline.round.players.filter((p) => p.slot !== e.slot);
          const racing = others.filter((p) => !homeBy(race, p.slot, e.t)).length;
          // Karts already home are out of reach: "everyone else" then says it's the ones still racing.
          const everyone = racing < others.length ? 'everyone else still racing' : 'everyone else';
          const who = bolt.victims.length >= racing ? everyone : listWords(bolt.victims.map(name));
          say(e.t, [e.slot, ...bolt.victims], `${name(e.slot)}'s lightning shrank ${who}.`, 'big');
        }
        break;
      }
      case 'stolen':
        say(e.t, [e.by, e.slot], `${name(e.by)}'s Boo took ${name(e.slot)}'s ${itemNoun(e.item)}.`, 'line');
        break;
      case 'hit': {
        // Once it's home, what hits it doesn't change the race.
        if (e.cause === 'lightning' || homeBy(race, e.slot, e.t)) break;
        const by = e.by === null ? null : e.by === e.slot ? 'self' : name(e.by);
        const other = e.by !== null && e.by !== e.slot;
        const key = `${e.slot}:${e.by}:${e.cause}`;
        const volley = volleys.get(key);
        if (other && volley && e.t - volley.t <= VOLLEY_MS) {
          // The next shell of a volley: from now, one line says how many (never before they've landed).
          volley.n++;
          volley.t = e.t;
          volley.line.until = e.t;
          say(e.t, volley.line.slots, hitLine(e.cause, name(e.slot), by, volley.n) ?? volley.line.text, 'big');
          volley.line = lines.at(-1)!;
          break;
        }
        const text = hitLine(e.cause, name(e.slot), by);
        if (!text) break;
        say(e.t, other ? [e.slot, e.by!] : [e.slot], text, other ? 'big' : 'line');
        if (other) volleys.set(key, { line: lines.at(-1)!, t: e.t, n: 1 });
        break;
      }
      case 'lakitu': {
        if (homeBy(race, e.slot, e.t)) break;
        const n = (lakitu.get(e.slot) ?? 0) + 1;
        lakitu.set(e.slot, n);
        const again = n === 1 ? '' : n === 2 ? ' again' : ` again. That's ${n} times`;
        say(e.t, [e.slot], `Lakitu fished ${name(e.slot)} out${again}.`, 'line');
        break;
      }
      case 'lap': {
        // The first kart onto each lap (the race's leader), and how far clear of the next it is.
        if (laps.has(e.lap)) break;
        laps.add(e.lap);
        const at = sampleAt(samples, e.t);
        const order = raceOrder(race, at, e.t);
        const next = order[order.indexOf(e.slot) + 1];
        const clear =
          next === undefined ? '' : `, ${gapWords(gapBetween(race, next, e.slot, at))} ahead of ${name(next)}`;
        const which = e.lap >= timeline.round.laps ? 'the last lap' : `lap ${e.lap}`;
        say(e.t, [e.slot], `${name(e.slot)} starts ${which}${clear}.`, e.lap >= timeline.round.laps ? 'line' : 'quiet');
        break;
      }
      case 'finish': {
        const winner = [...race.finishes.entries()].find(([, f]) => f.place === 1);
        if (e.place === 1)
          say(e.t, [e.slot], `${name(e.slot)} crossed the line first, in ${raceClock(e.timeMs / 1000)}.`, 'big');
        else
          say(
            e.t,
            [e.slot],
            winner
              ? `${name(e.slot)} finished ${ordinal(e.place)}, ${gapWords(e.timeMs - winner[1].timeMs)} behind ${name(winner[0])}.`
              : `${name(e.slot)} finished ${ordinal(e.place)}.`,
            'big',
          );
        break;
      }
      case 'end': {
        const last = samples[sampleAt(samples, e.t)];
        const out = timeline.round.players.filter((p) => !race.finishes.has(p.slot));
        const still = out.map(
          (p) => `${name(p.slot)} was still on lap ${Math.max(1, (last?.karts[p.slot]?.[K.lap] ?? 0) + 1)}`,
        );
        say(e.t, [], still.length ? `That's the race. ${listWords(still)}.` : "That's the race.", 'quiet');
        break;
      }
    }
  }
  // Bolts nobody's use explains (the recording missed it): still one line each.
  for (const bolt of bolts)
    if (!said.has(bolt)) say(bolt.t, bolt.victims, `Lightning shrank ${listWords(bolt.victims.map(name))}.`, 'big');

  // In time order; at the same moment, the bold line first.
  const rank = { big: 0, line: 1, quiet: 2 } as const;
  return lines.sort((a, b) => a.t - b.t || rank[a.kind] - rank[b.kind]);
}

const homeBy = (race: KartRace, slot: number, t: number): boolean => {
  const f = race.finishes.get(slot);
  return !!f && f.t <= t;
};

/**
 * Lead changes worth a line: whoever leads once the scramble off the line is
 * over, then each new leader that keeps it LEAD_HOLD_MS. A leader that loses it
 * for a moment and takes it straight back "held off" whoever had it. None once
 * someone's home: the order is settled at the line.
 */
function leadLines(
  race: KartRace,
  say: (t: number, slots: number[], text: string, kind: KartLine['kind']) => void,
  firstHome: number,
): void {
  if (race.start === null) return;
  const name = (slot: number): string => race.names[slot] ?? `P${slot + 1}`;
  const opening = race.start + OPENING_MS;
  const leads = race.timeline.events.filter((e) => e.type === 'lead');
  let shown: number | null = null;
  const challengers: number[] = [];
  leads.forEach((e, i) => {
    const until = Math.min(leads[i + 1]?.t ?? Infinity, firstHome);
    if (until <= opening || e.t >= firstHome) return;
    const at = Math.max(e.t, opening);
    if (until - at < LEAD_HOLD_MS && until !== firstHome) {
      if (shown !== null && e.slot !== shown && !challengers.includes(e.slot)) challengers.push(e.slot);
      return;
    }
    if (shown === null) say(at, [e.slot], `${name(e.slot)} leads the way.`, 'line');
    else if (e.slot !== shown) say(at, [e.slot, shown], `${name(e.slot)} took the lead from ${name(shown)}.`, 'big');
    else if (challengers.length)
      say(at, [e.slot, ...challengers], `${name(e.slot)} held off ${listWords(challengers.map(name))}.`, 'line');
    shown = e.slot;
    challengers.length = 0;
  });
}

/** The card at the end of a race: who won and by how much, and everyone's place. */
export interface Verdict {
  /** Whose face leads the card. */
  lead: number | null;
  head: string;
  /** A word more, when there's one worth saying; else empty. */
  line: string;
  places: { slot: number; place: number; right: string }[];
}

/** How the race went, from its results: "Unfair wins by 7.0 s". */
export function raceVerdict(race: KartRace): Verdict {
  const { timeline } = race;
  const name = (slot: number): string => race.names[slot] ?? `P${slot + 1}`;
  const results = [...timeline.results].sort((a, b) => a.place - b.place);
  const winner = results[0];
  const second = results[1];
  const last = timeline.samples.at(-1);
  const places = results.map((r) => {
    const lap = Math.max(1, (last?.karts[r.slot]?.[K.lap] ?? 0) + 1);
    const right =
      r.timeMs === null
        ? `Still on lap ${Math.min(lap, timeline.round.laps)}`
        : r.place === 1 || winner?.timeMs == null
          ? raceClock(r.timeMs / 1000)
          : `+${gapWords(r.timeMs - winner.timeMs)}`;
    return { slot: r.slot, place: r.place, right };
  });
  if (!winner || winner.timeMs === null) return { lead: null, head: 'Race over', line: '', places };
  if (!second || second.timeMs === null)
    return { lead: winner.slot, head: `${name(winner.slot)} wins`, line: '', places };
  const margin = second.timeMs - winner.timeMs;
  return {
    lead: winner.slot,
    // The card's head is in capitals, where "3.7 S" reads oddly: it says seconds.
    head: `${name(winner.slot)} wins by ${gapWords(margin).replace(/ s$/, margin === 1000 ? ' second' : ' seconds')}`,
    line: margin < 300 ? `A photo finish: ${name(second.slot)} was right there.` : '',
    places,
  };
}
