# Ideas from the upstream docs

Upstream's `docs/` folder held release notes, bug write-ups, plans and research
for the Windows app. Those docs were removed in the cleanup; read them with
`git show ee17bfe:docs/<file>`. Most of their plans have shipped already. These
are the ideas that have not, and still make sense for the Linux fork. None of
this is scheduled; see [ROADMAP.md](../ROADMAP.md) for what is.

## Character art

Poses planned but not drawn yet (`plans/capri-sprite-generation-plan.md`):

- `lean_in`: leans her upper body towards the user, feet in place; for
  attentive or flirty moments.
- `arms_crossed`: serious, sceptical or mildly annoyed.
- `hand_on_hip`: weight on one leg; confident or mischievous.
- `recline`: half lying on one elbow; relaxed presence and rest.
- `chin_rest`: sits on an edge, elbow on knee, chin in palm; watches the user.

Gestures and moves: a two-handed shrug for rare confusion (not every error),
pointing left and right (once the UI can show what she points at), transitions
between standing and sitting that pass through `crouch`, and last, two
six-key walk cycles.

Rules worth keeping when drawing:

- States differ by shape, not only by colour: no pink blush for embarrassment,
  no tears for sadness, no red eyes for anger.
- Do not draw floors, chairs or window sills into the PNG; the support comes
  from where she is placed.
- Each new pose first gets a neutral face; expressions follow once its
  proportions are approved.
- Distant poses need drawn in-betweens. Cross-fading two figures gives doubled
  hair and limbs.

## Animation

From `plans/capri-animation-rework.md` and `ANIMATION-V2.md`:

- Each state needs a silhouette that reads at real portrait size with effects
  off: attention is a gaze focus and a slight lean, thinking is an averted gaze
  with a still body. Check every scene as a black silhouette first.
- Animate on a 24 fps grid, holding poses on threes and using twos only for
  short accents and mouth shapes. One expressive centre at a time: when the
  eyes lead, the shoulders stay calm.
- Storyboards for "heard you" (rest to attention in about 10 frames), "found
  the answer" (mouth follows the actual audio start, not the TTS request),
  "interrupted mid-gesture" (audio and mouth stop at once, gaze reacts on the
  next frame) and "woke up".
- Targets: P95 under 100 ms to the first visible reaction, under 80 ms from
  audio start to the first mouth movement, and under 4 ms of controller work
  per update on a weak PC.
- Precomputed body masks instead of decoding PNGs in the main process, for
  exact dragging and click-through. On Wayland this would feed the overlay's
  input region.

## Placement

From `desktop-experience-plan.md`: declarative `perched`, `dragged`,
`side-hang` and `ceiling-hang` states with contact points in the sprite
catalogue, and a resolver that snaps her to the nearest allowed zone on a
monitor or window edge, with exit hysteresis. On Wayland, window edges need
foreign-toplevel geometry, which only some compositors expose (KDE has its own
protocol), so start with monitor edges.

## Models

- `plans/hugging-face-integration.md` described one install plan for every
  model download: resolve the revision to a commit, compute space for every
  volume, download into a Capri-owned staging folder with resume, verify, then
  register atomically, with a journal so an interrupted install can continue
  after a restart. A second adapter for Safetensors/Transformers models was
  planned as a separate stage.
- `research/lfm3-assessment-2026-10-29.md` compared Liquid AI's LFM3 with the
  default model of the time. LFM3 used about a fifth of the weight memory, but
  got tool arguments wrong (an absolute volume instead of a relative step),
  broke character and handled non-English requests poorly. The lesson for any
  lighter model: offer it as a separate light profile with its own
  capabilities (tools, vision, reasoning parser), and test tool arguments and
  persona, not only benchmark scores. Check the LFM licence before shipping it.
