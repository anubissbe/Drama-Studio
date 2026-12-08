/**
 * Director › Short Film starter templates: a filled-in title, premise and
 * creative direction so the brief is not an empty box. Plain data, no IO.
 *
 * A template is structure, not a finished script. The mature templates keep
 * every line non-explicit on purpose: they describe tone, light, pacing, the
 * shot ladder and continuity, and end with an open "Your direction" line that
 * the creator fills in themselves. Nothing here writes a sex scene for them.
 */

const ADULTS_ONLY = 'Every character on screen is an adult and everything shown is consensual.'

export const DIRECTOR_TEMPLATES = Object.freeze([
  {
    id: 'character-portrait',
    title: 'Character portrait',
    description: 'One person, one place, one quiet change. Built for slow shots and a held look.',
    mature: false,
    draft: {
      title: 'The Last Regular',
      premise: 'A night-shift waitress serves her final customer before the diner closes for good, and has to decide whether to say what she has never said out loud.',
      creativeDirection: [
        'Tone: quiet, observational, warm but a little sad. Played straight, no melodrama.',
        'Look: practical diner light, sodium orange and green fluorescents, 35mm grain, shallow focus on faces.',
        'Sound: room tone, a coffee machine, one jukebox track heard from another room. No score until the last shot.',
        'Pace: six shots, each held four to eight seconds, no whip pans, no montage.',
        'Shot ladder:',
        '1. Wide - the empty diner, slow push-in, 8s',
        '2. Medium - her behind the counter, handheld, 6s',
        '3. Insert - hands, coffee pot, the tab, static, 4s',
        '4. Close - his face, 40mm, shallow focus, 6s',
        '5. Two-shot - across the counter, slow lateral slide, 8s',
        '6. Final close - her held look after he leaves, fade to black, 8s',
        'Continuity: same wardrobe, hair and light direction in all six shots.',
        'Your direction: [add the one moment you want this scene to be about]',
      ].join('\n'),
    },
  },
  {
    id: 'two-hander-dialogue',
    title: 'Two-hander dialogue',
    description: 'Two people, one conversation, escalating. Good for testing lip-sync and dialogue pacing.',
    mature: false,
    draft: {
      title: 'Thirty Minutes',
      premise: 'Two people who have not spoken in a year meet in a parked car to split what is left of a shared apartment, and neither wants to leave first.',
      creativeDirection: [
        'Tone: tense, dry, funny in the wrong places. Subtext does the work; nobody says the real thing until the last line.',
        'Look: night, dashboard light and one streetlamp, cool exterior against warm interior, 40mm, gentle handheld.',
        'Sound: engine ticking as it cools, rain on the roof, no music.',
        'Pace: two shots alternate, both held long enough to feel the silence. Cut only on a line, never on a gesture.',
        'Shot ladder:',
        '1. Wide - the car in the empty lot, static, 6s',
        '2. Passenger side, medium close, static, 10s',
        '3. Driver side, mirror angle, static, 10s',
        '4. Over-shoulder two-shot from the back seat, 8s',
        '5. Close on hands on the gearstick, 4s',
        '6. Wide again - one door opens, then nothing, 8s',
        'Continuity: same seats, same clothes, rain must stay continuous.',
        'Your direction: [add what the conversation is really about]',
      ].join('\n'),
    },
  },
  {
    id: 'intimate-drama',
    title: 'Intimate drama',
    description: 'An unhurried adult scene built from small gestures. Structure only; the explicit wording is yours.',
    mature: true,
    draft: {
      title: 'Closing Time',
      premise: `One adult character alone at home on an unhurried evening: the scene moves from small everyday gestures toward closeness, and ends on a held look before the frame fades out. ${ADULTS_ONLY}`,
      creativeDirection: [
        `Tone: intimate adult drama, patient and played straight. ${ADULTS_ONLY}`,
        'Look: low-contrast warm practicals, soft shadows, 35mm grain, no glossy commercial polish, no wide-angle distortion.',
        'Sound: room tone and breath. No score until the final shot.',
        'Pace: six shots, four to eight seconds each, no shot shorter than four. Let the camera breathe; do not cut on every move.',
        'Shot ladder:',
        '1. Wide - the room, slow push-in, 8s',
        '2. Medium - over the shoulder, handheld with a slow breath, 6s',
        '3. Insert - hands and a small gesture, static, 4s',
        '4. Close - face, 40mm, shallow focus, 6s',
        '5. Two-shot or mirror framing - slow lateral arc, 8s',
        '6. Final close - held look, then fade to black, 8s',
        'Continuity: wardrobe, hair, light direction and time of day stay the same in every shot.',
        'Your direction: [write the scene you want, in your own words]',
      ].join('\n'),
    },
  },
])

/** Templates a creator may see: the 18+ ones only with mature content switched on. */
export function directorTemplatesForContent({ mature = false } = {}) {
  return DIRECTOR_TEMPLATES.filter((template) => mature || !template.mature)
}

/**
 * The draft patch for a template. Only the three brief fields are touched, so
 * runtime, aspect ratio and everything else the creator already set survive.
 */
export function applyDirectorTemplate(template) {
  const draft = template?.draft
  if (!draft) return {}
  return {
    title: draft.title,
    premise: draft.premise,
    creativeDirection: draft.creativeDirection,
  }
}
