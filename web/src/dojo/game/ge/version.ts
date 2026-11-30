/** Bump when GoldenEye bot behaviour changes. See tools/dojo/GE-BOT-VERSIONS.md. */
export const GE_BOT_VERSION = 10;

export const GE_BOT_SUMMARIES = new Map([
  [1, 'First playable GoldenEye Temple bots.'],
  [2, 'Sight, radar and remembered opponent contacts guide pursuit.'],
  [3, 'Temple pursuit routes and Jev response handling.'],
  [4, 'Balanced starts, shared supply rules and door stall recovery.'],
  [5, 'Close-range sight, flick turning and firing on sight.'],
  [6, 'Split-screen opponent state guides pursuit and tactics, with fire gated by line of sight.'],
  [7, 'Four Temple strategies, live Jev strategy choices and committed pickup runs.'],
  [7.1, 'Every strategy circle-strafes while firing and changes sides on seeded intervals.'],
  [7.2, 'Every strategy reloads while seeking and sweeps rooms for guns and ammo.'],
  [8, 'Four strategies play Temple free-for-all with four recorded split-screen seats.'],
  [8.1, 'Duelist fires sooner, and bots keep visible targets and their reaction progress.'],
  [9, 'Gear Duelist with Baseline, Survivor, Mover and Vulture in four-player Temple.'],
  [9.1, 'Bots aim and fire at visible opponents while following their movement plans.'],
  [10, 'One Gear Duelist strategy with Easy, Medium, Hard and Unfair skill levels.'],
]);
