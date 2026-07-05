# HOLLOW ROAD

A short PS1-style first-person horror (Silent Hill 1 vibes) in two acts, built
with plain **three.js** and vanilla JavaScript. No build step, no dependencies
to install.

**Act 1 — the road.** Walk the fogbound, branching road, find the **4 notes**,
find the key they speak of, and unlock the house at the end.

**Act 2 — the house.** Inside, the world has turned to rust and metal — only
the floorboards stayed wooden. Find the flashlight and the paper map, survive
the dark room-maze, restore power to the generator (its code is scattered
across three rooms), open the shortcut back, solve the levers, and leave
through the hatch.

There are no enemies and no fail state — the dread is in the fog, the sound,
and the writing.

## Run it

The game must be served over HTTP (audio files and ES modules don't load from
`file://`). From this folder, run any static server, e.g.:

```bash
python3 -m http.server 8000
# or: npx serve .
```

Then open http://localhost:8000 in a browser and click to begin.

> three.js is vendored in `lib/`, so the game itself works fully offline.
> Only the "Special Elite" typewriter font for the notes comes from a CDN —
> without internet the notes gracefully fall back to Courier New.

## Controls

| Key    | Action                                  |
|--------|-----------------------------------------|
| WASD   | move                                    |
| SHIFT  | run (no stamina limit)                  |
| Mouse  | look                                    |
| E      | interact / close                        |
| LMB    | flashlight on/off (act 2, once found)   |
| M      | open/fold the paper map (once found)    |
| Esc    | release the mouse                       |

## Project layout

```
index.html   — page, UI overlays (title / notes / map / code lock / HUD), CSS
main.js      — engine: renderer, act 1 world, player, audio, interaction, loop
level2.js    — act 2: room graph → geometry + map, puzzles, props, pickups
shaders.js   — GLSL: PS1 vertex snapping + Bayer-dither upscale + anxiety pass
lib/         — vendored three.js r160 + PointerLockControls
sounds/      — ambient loops, footsteps (dirt/wood), doors, generator, scares
```

## PS1 tricks used

- Scene rendered to a **320×240** target and upscaled with `NearestFilter`
- **Vertex snapping** in a custom vertex-shader chunk (the PS1 "wobble")
- 4×4 **Bayer ordered dithering** + 32-level color quantization in the
  upscale pass, plus a subtle **chromatic-aberration/vignette "anxiety" pass**
  that flares up with the indoor scare events
- `FogExp2` tuned to ~10 m visibility, desaturated palette, tiny
  nearest-filtered procedural textures with mipmaps disabled
- `InstancedMesh` for trees, rocks and the perimeter fence; the layout is
  scattered procedurally from a fixed seed (change `SEED` in `main.js` for a
  new street)
- Act 2 is one **room-graph data structure** (`ROOM_DEFS`/`DOOR_DEFS` in
  `level2.js`) that generates the 3D rooms, the collision walls AND the
  fog-of-war paper map overlay
- The outdoor drone loop is reused indoors through a Web Audio **lowpass
  filter** (~550 Hz) so it sounds like it's coming from under the floor

## Debug hashes

- `#peek` / `#peek=0.5` — skip the title, stand on the road (act 1)
- `#peek2` / `#peek2=GEN` — jump into the house, optionally into a room by id
- `#smoke` — run the automated end-to-end flow test (results in the page)
