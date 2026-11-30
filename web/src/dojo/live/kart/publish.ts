/** A race's title is its course: "Luigi Raceway". */
export const kartRaceTitle = (timeline: { round?: { course?: { name?: unknown } } }): string => {
  const name = timeline.round?.course?.name;
  return typeof name === 'string' && name ? name : 'Mario Kart race';
};
