import { geModeName } from '../game/ge/modes.ts';
import type { FpsStatus } from '../fps-types.ts';
import { h } from './dom.ts';
/** Fair memory and the executed destination, inside the existing answers card. */
export function createFpsMemoryView(card: HTMLElement) {
  const root = h('div', 'dj-fps-memory');
  root.hidden = true;
  card.append(root);
  return {
    clear() {
      root.hidden = true;
      root.replaceChildren();
    },
    paint(status: FpsStatus) {
      root.hidden = false;
      root.replaceChildren(
        ...status.observations.map((v) => {
          const side = h('section');
          const plan = status.plans.find((p) => p.slot === v.slot);
          const score = status.scores.find((s) => s.slot === v.slot);
          side.style.setProperty('--bot', v.slot === 0 ? '#3dd6f5' : '#ff8a5c');
          side.append(h('h3', 'dj-fps-phase', `Bot ${v.slot + 1} · ${plan?.phase ?? 'FIND'}`));
          if (plan?.strategy) {
            const tactic = geModeName('script', plan.strategy);
            side.append(h('p', '', tactic));
          }
          if (plan?.fire) {
            const fire = plan.fire;
            const degrees = (n: number | null) => (n === null ? 'unknown' : `${n.toFixed(1)}°`);
            side.append(
              h('p', '', `Can see opponent: ${fire.visible ? 'yes' : 'no'} (${fire.visibilityReason})`),
              h('p', '', `Aim error: yaw ${degrees(fire.yawError)}, pitch ${degrees(fire.pitchError)}`),
              h(
                'p',
                'dj-fire-gate',
                `Fire blocked by: ${fire.blockedBy ?? (fire.triggerHeld ? 'none; holding Z' : 'none')}`,
              ),
            );
          }
          if (score)
            side.append(h('p', '', `${score.kills} kills · ${score.deaths} deaths · ${score.suicides} suicides`));
          side.append(h('p', '', v.opponent ? `${v.opponent.area} · ${v.opponent.summary}` : 'Opponent is respawning'));
          if (plan)
            side.append(
              h('b', '', plan.decisionSeq ? `After pick #${plan.decisionSeq}` : 'Code is driving'),
              h('p', '', `Now in ${v.currentArea ?? 'Temple'}; heading to ${plan.destinationName ?? 'unknown'}.`),
              h('p', '', plan.goal),
              ...(plan.fundamentals
                ? [h('p', 'dj-floor-override', `Fundamentals override: ${plan.fundamentals}`)]
                : []),
            );
          return side;
        }),
      );
    },
  };
}
