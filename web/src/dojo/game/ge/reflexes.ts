import type { GearDuelistVariant } from './modes.ts';

/** Each v9 seat adds exactly one trait to Gear Duelist. */
export const GEAR_DUELIST_TRAITS = {
  'gear-duelist': null,
  survivor: 'disengage',
  mover: 'evasive-movement',
  vulture: 'join-fights',
} as const satisfies Record<GearDuelistVariant, string | null>;
export const gearDuelistTrait = (variant: GearDuelistVariant | undefined) =>
  variant ? GEAR_DUELIST_TRAITS[variant] : null;

export interface SkillProfile {
  /** Reload below this fraction of magazine capacity while out of sight. */
  reloadThreshold: number;
  /** Maximum distance to a pickup on the current floor and in the current room. */
  pickupSweepRadius: number;
  /** Fraction of eligible ticks spent strafing, with 1 for continuous strafe. */
  strafeIntensity: number;
  reactionDelayTicks: number;
  /** Combined health and armour, in units of a full health bar. */
  survivorThreshold: number;
  moverCrouchRange: number;
  moverStrafeMinTicks: number;
  moverStrafeJitterTicks: number;
  turnGain: number;
  turnOvershoot: number;
  aimNoise: number;
  fireWindowScale: number;
  pitchWindowScale: number;
  headAimChance: number;
  awarenessTicks: number;
  ownContactsOnly: boolean;
  hearingRadius: number;
  crouchChance: number;
  peek: boolean;
  raid: boolean;
  retreatChance: number;
  reloadInSightChance: number;
  pickups: 'touch' | 'route' | 'room';
  pickupDetour: number;
  mistake: 'none' | 'late-reaction' | 'wrong-turn';
  mistakeMinTicks: number;
  mistakeJitterTicks: number;
  mistakeDurationTicks: number;
  instantAim: boolean;
  exactPickupTimers: boolean;
  predictRespawn: boolean;
}

export const DEFAULT_REFLEXES: Readonly<SkillProfile> = {
  reloadThreshold: 1,
  pickupSweepRadius: Infinity,
  strafeIntensity: 1,
  reactionDelayTicks: 15,
  survivorThreshold: 0.4,
  moverCrouchRange: 450,
  moverStrafeMinTicks: 18,
  moverStrafeJitterTicks: 48,
  turnGain: 1,
  turnOvershoot: 0,
  aimNoise: 1,
  fireWindowScale: 1,
  pitchWindowScale: 1,
  headAimChance: 1,
  awarenessTicks: 0,
  ownContactsOnly: false,
  hearingRadius: 750,
  crouchChance: 1,
  peek: true,
  raid: true,
  retreatChance: 1,
  reloadInSightChance: 1,
  pickups: 'room',
  pickupDetour: 700,
  mistake: 'none',
  mistakeMinTicks: 1800,
  mistakeJitterTicks: 1800,
  mistakeDurationTicks: 0,
  instantAim: false,
  exactPickupTimers: false,
  predictRespawn: false,
};

export const SKILL_LEVELS = ['easy', 'medium', 'hard', 'unfair'] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];
export const skillLevel = (value: string | null | undefined): SkillLevel | undefined =>
  SKILL_LEVELS.find((level) => level === value);

export const SKILL_PROFILES: Readonly<Record<SkillLevel, Readonly<SkillProfile>>> = {
  easy: {
    ...DEFAULT_REFLEXES,
    reactionDelayTicks: 27,
    turnGain: 0.51,
    turnOvershoot: 0.5,
    aimNoise: 17,
    fireWindowScale: 1.35,
    pitchWindowScale: 1.35,
    headAimChance: 0,
    awarenessTicks: 180,
    ownContactsOnly: true,
    strafeIntensity: 0.12,
    crouchChance: 0,
    peek: false,
    reloadThreshold: 0,
    reloadInSightChance: 0.35,
    pickups: 'touch',
    pickupSweepRadius: 45,
    pickupDetour: 0,
    retreatChance: 0,
    mistake: 'wrong-turn',
    mistakeDurationTicks: 105,
  },
  medium: {
    ...DEFAULT_REFLEXES,
    turnGain: 1,
    aimNoise: 8,
    headAimChance: 0.5,
    awarenessTicks: 60,
    strafeIntensity: 0.65,
    crouchChance: 0.35,
    peek: false,
    reloadThreshold: 0.3,
    pickups: 'route',
    pickupSweepRadius: 225,
    pickupDetour: 225,
    retreatChance: 0.5,
    mistake: 'late-reaction',
    mistakeDurationTicks: 45,
  },
  hard: {
    ...DEFAULT_REFLEXES,
    reactionDelayTicks: 9,
    turnGain: 1.85,
    aimNoise: 0.35,
    fireWindowScale: 0.55,
    pitchWindowScale: 0.42,
  },
  unfair: {
    ...DEFAULT_REFLEXES,
    reactionDelayTicks: 0,
    aimNoise: 0,
    instantAim: true,
    exactPickupTimers: true,
    predictRespawn: true,
  },
};

/** A deterministic roll keyed to an encounter, so choices do not flicker across frames. */
export function skillRoll(seed: number, key: number): number {
  let n = Math.imul(seed ^ key, 0x9e3779b1) >>> 0;
  n ^= n >>> 16;
  return (n >>> 0) / 0x1_0000_0000;
}
