/**
 * Director › Short Film starter templates: a filled-in title, premise and
 * creative direction so the brief is not an empty box. Plain data, no IO.
 *
 * A template is structure, not a finished script. The mature templates are
 * the scene scenarios: the premise names what is on screen, the direction
 * carries tone, light, pacing, the shot ladder and continuity, and the last
 * line stays open for the creator's own direction.
 */

const ADULTS_ONLY = 'Every character on screen is an adult and everything shown is consensual.'

/**
 * An 18+ scenario template: the scene text doubles as the premise, and the
 * direction is built from tone, look, pace, a shot ladder and continuity, so
 * the same scaffold works for a short film as for a single shot.
 */
const adultTemplate = ({ id, title, description, scene, look, sound, pace, ladder, continuity }) => ({
  id,
  title,
  description,
  mature: true,
  draft: {
    title,
    premise: `${scene} ${ADULTS_ONLY}`,
    creativeDirection: [
      `Tone: intimate adult scene, patient and played straight. ${ADULTS_ONLY}`,
      `Look: ${look}`,
      `Sound: ${sound}`,
      `Pace: ${pace}`,
      'Shot ladder:',
      ...ladder,
      `Continuity: ${continuity}`,
      'Your direction: [add what you want changed: positions, tempo, wardrobe state, setting]',
    ].join('\n'),
  },
})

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
  adultTemplate({
    id: 'adult-woman-solo',
    title: 'Woman Solo',
    description: 'A nude woman alone on a bed performs a slow solo for the camera, building to climax.',
    scene: 'Woman solo: a nude woman alone on a bed performs a slow solo for the camera. She touches herself deliberately, arching her back, breathing heavier as arousal builds, moving toward climax with visible physical response.',
    look: 'Warm bedside practicals and one soft window edge, 35mm grain, shallow focus on skin and face, no cooler separation.',
    sound: 'Room tone and her breathing. No score until the final shot.',
    pace: 'Six shots, four to eight seconds each, no shot shorter than four. Let her set the tempo; cut on a change of rhythm, never on every move.',
    ladder: [
      '1. Wide - the bed from the door, slow push-in, 8s',
      '2. Medium full - bed level, her hands arriving, 6s',
      '3. Insert - fingers and the sheet in her grip, static, 4s',
      '4. Close - face and chest, 50mm, shallow focus, 6s',
      '5. Medium full again - lower angle at the peak, 6s',
      '6. Final close - aftershock and a held breath, fade to black, 8s',
    ],
    continuity: 'Same bedding, same wardrobe state, same light direction and sheet creases in every shot.',
  }),
  adultTemplate({
    id: 'adult-solo-squirt',
    title: 'Solo Squirt',
    description: 'An intense solo on a dark towel, building steadily until she squirts, then aftershocks.',
    scene: 'Woman solo, squirt: a nude woman on a bed with a dark towel beneath her hips performs an intense solo. Rhythm and tension build steadily until she squirts at climax, a clear burst across the towel, her body tensing and trembling through the orgasm, then slow aftershocks. Wet skin sheen in the final act.',
    look: 'One warm lamp, a dark towel as the only bright anchor, 35mm grain, wet highlights on skin.',
    sound: 'Room tone, breath through the whole take, no music.',
    pace: 'Six shots, four to eight seconds each. Build the duration across the ladder so the peak sits in shot five, not shot two.',
    ladder: [
      '1. Wide - the bed and the towel laid out, static, 6s',
      '2. Medium - from the side, her hands arriving, 6s',
      '3. Close - fingers on the towel, static, 4s',
      '4. Close - face, shallow focus, 6s',
      '5. Low angle near the hips - the burst across the towel, 6s',
      '6. Medium - aftershocks, trembling, fade to black, 8s',
    ],
    continuity: 'The towel stays in the same place, same lamp, same wet marks growing across shots.',
  }),
  adultTemplate({
    id: 'adult-pov-closeup',
    title: 'POV Close-Up',
    description: 'First person: the camera is the partner, looking down at her, close on face and hands.',
    scene: 'First-person POV: the camera is the partner\'s point of view, looking down at a nude woman beneath it. She looks up into the lens, makes eye contact, guides and meets the camera\'s rhythm, hands gripping the surfaces beside her head. Extreme close framing on face, chest and interlocked hands; her expression moves from teasing to open pleasure.',
    look: 'Overhead practical light on her face, everything else falling off, 50mm equivalent, no wide-angle distortion.',
    sound: 'Breath close to the lens, room tone underneath, no score.',
    pace: 'Six shots, four to eight seconds each. Keep the camera inside touching distance for the whole ladder.',
    ladder: [
      '1. POV medium - looking down at the bed, she arrives, 6s',
      '2. POV close - her face looking up into the lens, 8s',
      '3. POV insert - hands gripping the sheet beside her head, 4s',
      '4. POV close - chest and collarbone, slight shake, 6s',
      '5. POV medium close - rhythm, her eyes closing, 6s',
      '6. POV close - held eye contact, fade to black, 8s',
    ],
    continuity: 'The camera stays her partner at the same height; light and her hair stay unchanged.',
  }),
  adultTemplate({
    id: 'adult-missionary',
    title: 'Missionary',
    description: 'A nude couple, classic missionary, eye contact and a rhythm that deepens.',
    scene: 'Missionary: a nude couple on a bed, the man above the woman in classic missionary. Her legs wrap around him; they hold eye contact and kiss between strokes. The rhythm starts slow and deepens, bodies pressing together, her head arching into the pillows as climax approaches.',
    look: 'Warm lamp behind the headboard, both bodies rimmed, 35mm grain, shallow focus at pillow level.',
    sound: 'Breath, the mattress, no music until the final shot.',
    pace: 'Six shots, four to eight seconds each. The rhythm in the cut follows theirs: slow first, tightening after shot four.',
    ladder: [
      '1. Wide - the bed from the side of the room, static, 6s',
      '2. Medium - both of them, him lowering down, 6s',
      '3. Insert - hands linked beside her head, static, 4s',
      '4. Close - her face, shallow focus, 6s',
      '5. Medium - slow push-in from the pillow side, 8s',
      '6. Final close - her head arching back, fade to black, 8s',
    ],
    continuity: 'Same bedding, same lamp, the same two people in the same position throughout.',
  }),
  adultTemplate({
    id: 'adult-cowgirl',
    title: 'Cowgirl',
    description: 'She straddles him and sets the pace, from controlled to undone.',
    scene: 'Cowgirl: a nude woman straddles her partner on the bed, riding on top. She sets the pace, bouncing, then grinding with slow rolls of the hips, hands on his chest for balance, hair falling forward. Her expression shifts from controlled to undone as she rides toward climax.',
    look: 'One warm practical at the head of the bed, her hair catching light, 35mm grain, focus on her face and his hands.',
    sound: 'Breath and the mattress; her voice closer than his.',
    pace: 'Six shots, four to eight seconds each. She drives the tempo; hold shots long enough to feel her take over.',
    ladder: [
      '1. Wide - foot of the bed, her climbing on, 6s',
      '2. Medium - low angle from the foot, she settles, 6s',
      '3. Insert - her hands on his chest, static, 4s',
      '4. Close - her face, hair falling forward, 6s',
      '5. Medium - the slow hip rolls, gentle handheld sway, 8s',
      '6. Final close - undone, her head dropping, fade to black, 6s',
    ],
    continuity: 'Same hair state, same light, the same two people and the same position in every shot.',
  }),
  adultTemplate({
    id: 'adult-doggystyle',
    title: 'Doggy Style',
    description: 'From behind on the bed, steady to hard, a glance back over the shoulder.',
    scene: 'Doggy style: a nude woman on her hands and knees on the bed, partner entering from behind. Deep, driving thrusts; she braces on her forearms, glancing back over her shoulder. The pace builds from steady to hard until she climaxes, body quivering, then they both slowly recover.',
    look: 'Warm lamp at bed level, rim light along her back, 35mm grain, intimate distance.',
    sound: 'Breath, the mattress, skin contact; no music.',
    pace: 'Six shots, four to eight seconds each. Steady for the first three, hard from shot four, then let it fall away.',
    ladder: [
      '1. Wide - behind and to the side, her on hands and knees, 6s',
      '2. Medium - the same angle closer, hands on her hips, 6s',
      '3. Insert - her forearms braced in the sheet, static, 4s',
      '4. Close - her glance back over the shoulder, 6s',
      '5. Medium - the rhythm at its hardest, subtle camera motion, 8s',
      '6. Medium wide - both recovering, breathing, fade to black, 8s',
    ],
    continuity: 'Same bedding, same lamp, her hair stays forward through the ladder.',
  }),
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
