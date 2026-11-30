/*
 * Mario Kart 64 (USA)'s sixteen race courses: gCurrentCourseId, the slug the
 * results reader uses (web/src/results/games/mk64.ts), the name on the box, and
 * where each sits on the course select screen (menus.c gCupCourseOrder).
 */

export interface KartCourse {
  /** gCurrentCourseId. */
  id: number;
  slug: string;
  name: string;
  cup: 'Mushroom Cup' | 'Flower Cup' | 'Star Cup' | 'Special Cup';
  /** Its cup's column on the course select screen (0–3), and its row in that cup (0–3). */
  cupIndex: number;
  position: number;
}

const CUPS = [
  [
    'Mushroom Cup',
    [
      [8, 'luigi-raceway', 'Luigi Raceway'],
      [9, 'moo-moo-farm', 'Moo Moo Farm'],
      [6, 'koopa-troopa-beach', 'Koopa Troopa Beach'],
      [11, 'kalimari-desert', 'Kalimari Desert'],
    ],
  ],
  [
    'Flower Cup',
    [
      [10, 'toads-turnpike', "Toad's Turnpike"],
      [5, 'frappe-snowland', 'Frappe Snowland'],
      [1, 'choco-mountain', 'Choco Mountain'],
      [0, 'mario-raceway', 'Mario Raceway'],
    ],
  ],
  [
    'Star Cup',
    [
      [14, 'wario-stadium', 'Wario Stadium'],
      [12, 'sherbet-land', 'Sherbet Land'],
      [7, 'royal-raceway', 'Royal Raceway'],
      [2, 'bowsers-castle', "Bowser's Castle"],
    ],
  ],
  [
    'Special Cup',
    [
      [18, 'dks-jungle-parkway', "D.K.'s Jungle Parkway"],
      [4, 'yoshi-valley', 'Yoshi Valley'],
      [3, 'banshee-boardwalk', 'Banshee Boardwalk'],
      [13, 'rainbow-road', 'Rainbow Road'],
    ],
  ],
] as const;

export const KART_COURSES: readonly KartCourse[] = CUPS.flatMap(([cup, courses], cupIndex) =>
  courses.map(([id, slug, name], position) => ({ id, slug, name, cup, cupIndex, position })),
);

/** A course by id or slug; undefined for anything else (a battle arena, a typo). */
export function kartCourse(key: number | string): KartCourse | undefined {
  return KART_COURSES.find((c) => c.id === key || c.slug === key);
}
