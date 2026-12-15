# TBA Sky Gradient

The clear, cloudless sky through a whole day and night, with the night's stars, as one model. Give it a time and a place (or just the sun's height) and it gives the gradient. The same model draws the live demo, the background of a page, the stills and video for marketing, and the Flutter form for the app.

- Live demo: https://maksfredrikson.github.io/tba-sky-gradient/
- Repository: https://github.com/maksfredrikson/tba-sky-gradient
- The sky as the background of a page: https://maksfredrikson.github.io/tba-sky-gradient/dist/background.html
- Same demo from this folder: open `dist/tba-sky-demo.html` in a browser. It is one self-contained file; only the two fonts come from Google Fonts, and without a connection it falls back to system fonts.
- Nothing here is installed from the internet. The tools need Node 22 or later and Google Chrome.

## How it works

It is a mix of physics and art direction.

1. **Physics, once, offline** (`tools/bake.cjs`). Sunlight through clear air on a round Earth: scattering by air and by a light haze, absorption by ozone, the Earth's shadow, and an estimate of light scattered more than once. Computed at 31 wavelengths and stored as a 108 KB table: 57 sun heights × 9 directions round the horizon × 16 heights above it.
2. **Model, every frame** (`src/sky-core.js`). Looks up the table for the sun's height, with smooth curves between the stored values, and adds the night's own light.
3. **Look, every pixel** (the same arithmetic in JavaScript, in the shader and in Dart). Exposure that follows the time of day, contrast, the eye's blue shift in dim light, the colour grade, a soft roll-off to white, and fine noise against banding. None of this needs a new bake.

Two looks ship: `tba` (sea-blue blues, deeper orange, only a hint of glare round the sun) and `measured` (the colour the physics gives).

## The day it assumes

A scene is plain data: `{hour, latitude, dayOfYear, look, view}`, plus four fields that only the stars read (see The stars).

- Default: **40° north on the March equinox** (day 80): sunrise 06:00, sunset 18:00, the sun 50° up at noon.
- `latitude` and `dayOfYear` are parameters, so day length follows place and season, including polar day and polar night.
- `hour` is **solar time**: 12:00 is the sun at its highest. No time zone, no daylight saving.
- For the real sky of a place and moment, `sunAt(date, latitude, longitude)` gives the sun's position from a clock time, and `sceneAt(date, latitude, longitude)` gives the scene.

## What is in the model

| Nuance | Where it comes from |
|---|---|
| Zenith darker and bluer than the horizon, pale haze at the horizon | physics |
| Warm glow round the sun, strength adjustable (`glow`) | physics, split off so it stays crisp |
| Reddening as the sun gets low, golden hour | physics |
| Twilight arch: the orange band that shrinks after sunset | physics |
| Blue hour (ozone keeps the zenith blue through twilight) | physics |
| Pink belt and the blue-grey band of the Earth's shadow, opposite the sun | physics |
| Dawn and dusk differ when you look along a fixed bearing: one has the glow, the other the pink belt | geometry (`view.compass`) |
| Night that is not flat black: deep blue, lighter towards the horizon | art direction (`nightZenith`, `nightHorizon`, `nightKey`) |
| Colour fading towards blue in dim light, as the eye sees it | art direction (`mesopic`) |
| Brightness that adapts through the day, as an eye or a camera would | art direction (`dayKey`, `duskKey`, `nightKey`, the two contrasts) |
| Day length by latitude and season | sun position |
| Stars: as many of each brightness as the real sky, with its mix of colours | a generated field (`stars`) |
| Stars turning about the celestial pole through the night, for the latitude and the season | geometry |
| Stars dimmer and redder towards the horizon | physics (the table's own air) |
| Stars coming out at dusk brightest first, and going the same way at dawn | the sky's own exposure |
| Stars shimmering, more so low down | art direction (`twinkle`) |

## What is left out

Clouds (see below), the sun's disc, the real constellations (the star field is generated: see The stars), planets, the moon and moonlight, the Milky Way, meteors and satellites, zodiacal light, bending of light near the horizon, the purple light from high dust, light pollution, changing weather or haze at run time (haze is fixed at bake time: `--haze`, `--alpha`), the observer's altitude, and wide-gamut colour (the output is sRGB). The air itself is the same at dawn and dusk; real dusks are usually hazier.

## The stars

A layer of soft dots over the sky, made to sit behind an interface: fine points, a slow shimmer, nothing that pulls the eye from the text on top.

- **Generated, not a catalogue.** 9,000 stars scattered evenly over the whole sphere, always the same ones. There are as many of each brightness as in the real sky (one as bright as Sirius, fifteen brighter than magnitude 1, down to what the eye sees on a dark night), and their colours run from blue-white to orange in the real proportions. They are **not the real constellations**.
- **What is real is how they behave.** They turn about the celestial pole as the hours pass, for the scene's latitude and day. They dim and redden towards the horizon by the same air as the sky. Their light is exposed like the sky's and set against the sky drawn behind them, so they come out at dusk brightest first: the first with the sun about 6° down, half of them by 15°, all of them by 18°.
- **Three settings in the look.** `stars` 0 to 1: how deep they go (0 = none, default 0.7). `twinkle` 0 to 1: how much they shimmer (0 = still, default 0.6). `starSize`: the radius of a faint star in device pixels (default 1; bright ones grow to about twice that).
- **The same fineness in every format.** A frame that takes in more sky per pixel shows fewer stars, as a wider lens does. A phone screen, a square post and the whole-sky disc end up within a factor of about two of each other in stars per area, instead of the disc crowding ten times the stars into fewer pixels.
- **Four scene fields that only the stars read.** `time` (seconds: the clock they shimmer on), `timeLoop` (seconds after which `time` starts again: the shimmer then repeats without a seam), `trail` (hours of sky that pass during one frame: in a fast run each star is drawn as a streak that long, like a time-lapse) and `pixelScale` (for a small preview of a larger frame: its width over the full width).
- **Still when it should be.** By day there are none and nothing is redrawn for them. With `twinkle: 0`, or where the device asks for reduced motion, they stand still.

They are drawn as a second pass over the sky; the sky's own shader is unchanged. `TBASky.frame()` returns them as `stars`: seven numbers a dot (x, y, radius, colour, strength).

## Using it

### On the web

```html
<script src="tba-sky.js"></script>
<script>
  var view = TBASkyGL.create(canvas);                       // graphics card, or the CPU if there is none
  view.draw(TBASky.frame({ hour: 18.3, look: 'tba', view: { compass: 270 } }, canvas.width, canvas.height));
</script>
```

As the background of a page, with the stars shimmering (see `dist/background.html` for a whole page):

```html
<canvas id="sky" style="position: fixed; inset: 0; width: 100%; height: 100%; z-index: -1"></canvas>
<script src="tba-sky.js"></script>
<script>
  var sky = TBASkyGL.background(document.getElementById('sky'), { scene: { hour: 23, look: 'tba', view: { compass: 270 } } });
  sky.set({ hour: 5.2 });                                   // another moment
</script>
```

- `TBASkyGL.background(canvas, {scene, place, pixelRatio, fps})` keeps the canvas at the size of its box, draws the sky once, and then redraws only for the stars' shimmer (30 times a second by default) or after `set()`. With `place: {latitude, longitude}` it follows the real clock there. `stop()` ends it.
- `TBASky.pacing({latitude, dayOfYear, from, to, linger})` runs through a day and slows down while the sky is changing. With `linger: 1` dawn and dusk take about two thirds of a whole-day loop.
- `TBASky.stops(sky, view, n)` and `TBASky.css(sky, view, n)` give a plain gradient (for CSS or Figma). A plain gradient has no glow round the sun.
- `TBASkyExport.still(...)` gives a PNG, `TBASkyExport.video(...)` an MP4. The demo's Save panel uses these.

### Stills and video for marketing

```bash
node tools/render.cjs kit --size post,story --out out/samples/stills
```

```bash
node tools/render.cjs video --size story --run day --seconds 24 --out out/samples/day-loop.mp4
```

```bash
node tools/render.cjs video --size post --run dusk --seconds 10 --facing W
```

```bash
node tools/render.cjs video --size story --hold --hour 23 --seconds 8
```

```bash
node tools/render.cjs --help
```

- Sizes: `post` 1080×1350, `square` 1080×1080, `story` 1080×1920, `wide` 1920×1080, `phone` 1170×2532, `store65` 1242×2688, `store69` 1260×2736, or any `WxH`.
- `kit` makes 13 moments of the day at each size. `--run day` loops without a seam and starts at `--hour` (the first frame is what a feed shows as the cover).
- `--hold` keeps the clock at `--hour`: only the stars shimmer, and the video loops without a seam. In a run through the night the stars leave short streaks, as in a time-lapse.
- `--scene` takes the text from the demo's "Copy these settings" button, so a look tuned in the demo can be rendered exactly.
- Video is 8-bit H.264. It always gets a little grain (0.01), because an encoder turns a dark smooth sky into bands without it. For a lossless master use `frames` (numbered PNGs) and encode in an editor.

### In the app (Flutter)

See `flutter/README.md`. In short: a Dart port of the model, the same shader as a Flutter fragment shader, and two ways of drawing: the shader (the exact picture) or a plain gradient (costs next to nothing).

## Smoothness and cost

- **No steps in time.** `node tools/check-smooth.cjs --scan` moves the sun in steps of 0.002° from −30° to +12° and looks for jumps: none. A whole-day loop of 60 s at 60 frames a second changes by at most 1.4 of 255 between two frames.
- **No star pops in or out.** `node tools/check-smooth.cjs --stars` follows every star by number through that loop. The strongest one that comes or goes inside the frame does so at 0.7 of 255, and with the shimmer off none changes by more than 3.7 of 255 between two frames. At the horizon they fade out, they are not cut off.
- **A slow shimmer.** At 30 frames a second a clearly visible star changes by about 1 of 255 from one frame to the next (2 for the liveliest tenth, low in the sky); the largest single step of any star is 12. Over some seconds its strength swings by about 20% of its mean. A held night closes its loop exactly: the frame after the last is the first.
- **No banding.** The shader adds noise of one 8-bit step. Video needs the grain above.
- **Frame cost.** At 1170×2532 on a Mac's graphics card (Apple M5): 1.5 ms a frame from late afternoon into dusk, 2.0 ms for a night with its stars (about 770 dots), of which 0.5 ms is arithmetic on the CPU. Measured with `node tools/render.cjs speed` and `speed --night`. A phone is several times slower and **has not been measured**. If a phone cannot afford it while animating, draw the shader at half or a third of the size, or use the plain gradient.
- **What runs when nothing moves.** By day a still sky is drawn once. At night the stars' shimmer redraws the frame 30 times a second; with `twinkle: 0` or reduced motion it is drawn once, like the day.
- **Same picture everywhere.** `node tools/render.cjs check` compares the graphics card with the JavaScript reference pixel by pixel, stars included: within 1.3 of 255.

## Room for clouds

Nothing is built, but the model leaves these openings:

- **Where they go.** Before the tone curve, in the same exposed scene-linear units as the sky (in the shader: after the contrast step, before the grade). Light added there behaves like light: it rolls off to white with the sky.
- **What lights them.** `prepare()` returns `sunColor` (direct sunlight after the atmosphere, already reddened at low sun) and the table holds the sky's own colour in every direction for the fill light.
- **How.** A cloud layer is a second input to the same shader (a noise field or a texture) with its own coverage and lighting. The sky under it does not change.

## Files

| Path | What |
|---|---|
| `src/sky-core.js` | The model. No DOM. Browser, Node, and the reference for every other form |
| `src/sky-gl.js` | The shader (one body for WebGL and Flutter) and the WebGL drawing |
| `src/sky-export.js` | PNG and MP4 in the browser |
| `src/demo.html` | The live demo |
| `src/background.html` | An example: the sky and its stars as the background of a page |
| `src/sky-table.js`, `data/` | The baked table |
| `dist/` | Built: `tba-sky.js` (the library, 223 KB), `index.html` (the demo), `background.html` (the example page), `tba-sky-demo.html` (the demo as one self-contained file, to send or open anywhere), `render.html` |
| `index.html` | Sends the GitHub Pages address on to `dist/` |
| `flutter/` | The app's form: Dart model and widgets, shader, table, test |
| `tools/bake.cjs` | Bakes the table (`--haze`, `--alpha`, `--ozone`) |
| `tools/build.cjs` | Builds `dist/` and `flutter/` from `src/`. Run it after any change |
| `tools/render.cjs` | Stills, kit, video, frames, screenshots, `check`, `speed` |
| `tools/check-smooth.cjs` | Steps and jumps in the animation (`--scan`, `--rate`, `--stars`) |
| `tools/verify-video.cjs` | Plays a video back and compares it with the source |
| `tools/sheet.cjs`, `tools/contact.cjs` | Contact sheets for judging by eye |
| `out/` | Where the tools write stills, video and check sheets. Not in the repository: make them with the commands above |

After changing anything in `src/`:

```bash
node tools/build.cjs && node tools/check-smooth.cjs --scan && node tools/check-smooth.cjs --stars && node tools/render.cjs check
```

## Not verified

- Nothing was run on a real phone, in Safari or in Firefox. The demo and the example page were run in Chrome only (headless, at desktop size and at 390×844).
- The stars' shimmer was judged from single frames and from numbers (how much each star changes from frame to frame), not by watching it. How it feels over a minute behind real text is for a person to say; `twinkle` is the setting to turn.
- The Flutter code was not compiled or run: there was no Flutter SDK on the Mac it was written on. Its test compares the Dart port with numbers the JavaScript wrote, stars included, and has not been run either.
- Video was played back in Chrome and read by macOS. It was not uploaded to any social platform, which re-encodes.
