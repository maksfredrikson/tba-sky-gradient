# TBA Sky Gradient

The clear, cloudless sky through a whole day and night, with the night's stars and, where you ask for them, the polar lights, as one model. Give it a time and a place (or just the sun's height) and it gives the gradient. The same model draws the live demo, the background of a page, the stills and video for marketing, and the Flutter form for the app.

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

A scene is plain data: `{hour, latitude, dayOfYear, look, view}`, plus four fields that only the stars and the polar lights read (see The stars).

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
| Polar lights: curtains of light seen from the ground, green below, red above, with rays and folds | geometry and art direction (`aurora`, off by default) |
| Polar lights fading with twilight and towards the horizon, the stars showing through | the sky's own exposure and air |

## What is left out

Clouds (see below), the sun's disc, the real constellations (the star field is generated: see The stars), planets, the moon and moonlight, the Milky Way, meteors and satellites, zodiacal light, bending of light near the horizon, the purple light from high dust, light pollution, changing weather or haze at run time (haze is fixed at bake time: `--haze`, `--alpha`), the observer's altitude, and wide-gamut colour (the output is sRGB). The air itself is the same at dawn and dusk; real dusks are usually hazier. Of the polar lights: where and when they really appear (the oval round the magnetic pole, the solar wind, the hour of the night), the blue and violet of sunlit tops, pulsating patches, and the light they throw on the sky around them.

## The stars

A layer of soft dots over the sky, made to sit behind an interface: fine points, a slow shimmer, nothing that pulls the eye from the text on top.

- **Generated, not a catalogue.** 9,000 stars scattered evenly over the whole sphere, always the same ones. There are as many of each brightness as in the real sky (one as bright as Sirius, fifteen brighter than magnitude 1, down to what the eye sees on a dark night), and their colours run from blue-white to orange in the real proportions. They are **not the real constellations**.
- **What is real is how they behave.** They turn about the celestial pole as the hours pass, for the scene's latitude and day. They dim and redden towards the horizon by the same air as the sky. Their light is exposed like the sky's and set against the sky drawn behind them, so they come out at dusk brightest first: the first with the sun about 6° down, half of them by 15°, all of them by 18°.
- **Three settings in the look.** `stars` 0 to 1: how deep they go (0 = none, default 0.7). `twinkle` 0 to 1: how much they shimmer (0 = still, default 0.6). `starSize`: the radius of a faint star in device pixels (default 1; bright ones grow to about twice that).
- **The same fineness in every format.** A frame that takes in more sky per pixel shows fewer stars, as a wider lens does. A phone screen, a square post and the whole-sky disc end up within a factor of about two of each other in stars per area, instead of the disc crowding ten times the stars into fewer pixels.
- **Four scene fields that only the stars read.** `time` (seconds: the clock they shimmer on), `timeLoop` (seconds after which `time` starts again: the shimmer then repeats without a seam), `trail` (hours of sky that pass during one frame: in a fast run each star is drawn as a streak that long, like a time-lapse) and `pixelScale` (for a small preview of a larger frame: its width over the full width).
- **Still when it should be.** By day there are none and nothing is redrawn for them. With `twinkle: 0`, or where the device asks for reduced motion, they stand still.

They are drawn as a second pass over the sky; the sky's own shader is unchanged. `TBASky.frame()` returns them as `stars`: seven numbers a dot (x, y, radius, colour, strength).

## The polar lights

Off by default. One setting in the look turns them on: arcs and curtains of light towards the pole, over the sky and its stars. They can sit behind an interface, or carry a picture on their own.

- **Worked out, not painted.** Four sheets of light stand along the Earth's magnetic field, 100 to 300 km up, on arcs that run east to west towards the pole. Each pixel's line of sight is followed through them on a round Earth. So an arc far away lies low and flat over the horizon, one overhead hangs as a curtain, and its rays lean together towards the zenith. The green is brightest near 105 km and ends quickly below that, which gives the sharp lower border; the red stands higher, near 235 km, and fades slowly upwards. Folds, brighter and dimmer stretches and rays are a few waves along the arc. An active display gets a pink border under the green.
- **What is real is how they behave.** Their light is exposed like the stars' and set against the sky drawn under them. At full strength they are whole by the end of astronomical twilight, at about half with the sun 11° down, a faint trace at 6°, and from sunrise on nothing is drawn or worked out for them. They dim towards the horizon by the same air as the stars. The brightest part stays green instead of burning to white, and dim light loses its colour as the eye sees it. The stars show through.
- **Not a forecast.** Where and when lights really appear is not modelled: they are drawn whenever the sky is dark and you ask for them. They stand towards the pole, so look north (south below the equator). A polar night is the natural scene: `latitude: 69, dayOfYear: 355, hour: 22`, facing north.
- **Six settings in the look.** `aurora` 0 to 1: strength (0 = none, the default; 0.5 is a clear display, 1 a bright one). `auroraActivity` 0 to 1: shape, from one quiet, even arc to folded, rayed bands with a second curtain behind (default 0.4). `auroraHeight` 0 to 1: where they stand, from low over the horizon to overhead (default 0.5). `auroraFringe` 0 to 1: the red above the green and the pink under it (default 0.5; 0 = green only). `auroraShift`: km along the arc, which brings another stretch of the folds into view (default 0). `auroraPace`: how fast they move (default 1).
- **Movement.** They move on the scene's `time`, the clock the stars shimmer on. At pace 1 they move as in nature, which is slow: rays drift, the brightness swells and fades over tens of seconds, and the folds hardly move in the seconds a person looks. That is right behind an interface. A higher `auroraPace` is a time-lapse: at 40 the curtain sways visibly in a loop of ten seconds. Nothing is driven past about half a turn a second, so a quick pace does not flicker. With `timeLoop` the movement closes: every wave makes a whole number of turns or sways out and back, and the frame after the last is the first. With reduced motion, a held frame or `auroraPace: 0` they are one still picture.

They are drawn as a third pass over the sky and the stars, by a shader of their own; the sky's shader is unchanged. With `aurora: 0` every picture is byte for byte what it was before they existed. `TBASky.frame()` returns them as `aurora` (null when they are off or could not be seen), and `TBASky.auroraPixel()` is the reference for one pixel. Without a graphics card they are drawn by the CPU as a still picture. The Flutter form does not have them yet.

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
- The polar lights are part of the look: `look: TBASky.merge(TBASky.LOOKS.tba, { aurora: 0.6 })` in a scene at a dark hour, facing the pole. `background()` then redraws for their movement too.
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
node tools/render.cjs still --size square --lat 69 --day 355 --hour 22 --facing N --lights 0.7
```

```bash
node tools/render.cjs video --size square --hold --lat 69 --day 355 --hour 22 --facing N --lights 0.7 --lights-pace 40 --seconds 12
```

```bash
node tools/render.cjs --help
```

- Sizes: `post` 1080×1350, `square` 1080×1080, `story` 1080×1920, `wide` 1920×1080, `phone` 1170×2532, `store65` 1242×2688, `store69` 1260×2736, or any `WxH`.
- `kit` makes 13 moments of the day at each size. `--run day` loops without a seam and starts at `--hour` (the first frame is what a feed shows as the cover).
- `--hold` keeps the clock at `--hour`: only the stars shimmer, and the video loops without a seam. In a run through the night the stars leave short streaks, as in a time-lapse.
- `--lights 0.7` turns the polar lights on. `--activity`, `--lights-height`, `--fringe` and `--lights-shift` shape them, `--top` and `--compass` frame them, `--stars` sets how bright the stars are. With `--hold` they move and the loop closes; `--lights-pace 40` makes that movement visible in a short loop.
- A still has no chance in it: on the same machine the same command draws the same file again, byte for byte. `--time 3` picks the moment on the clock the stars shimmer and the lights move on, in seconds, and `--loop 12` says that the moment belongs to a loop of 12 seconds: `still --time 3 --loop 12` is the frame three seconds into what `video --hold --seconds 12` draws.
- `--scene` takes the text from the demo's "Copy these settings" button, so a look tuned in the demo can be rendered exactly. With the polar lights on, that text holds the moment on screen as `time`.
- Video is 8-bit H.264. It always gets a little grain (0.01), because an encoder turns a dark smooth sky into bands without it. For a lossless master use `frames` (numbered PNGs) and encode in an editor.

A looping GIF comes from numbered frames. Render them without noise of their own, because noise that is new in every frame makes a GIF many times larger:

```bash
node tools/render.cjs frames --size 720x720 --hold --lat 69 --day 355 --hour 22 --facing N --lights 0.7 --lights-pace 40 --seconds 8 --fps 12.5 --grain 0 --dither 0 --out out/loop-frames
```

```bash
node tools/gif.cjs out/loop-frames --out out/loop.gif --fps 12.5
```

`tools/gif.cjs` fits one palette of 256 colours to the whole run, dithers with a pattern that stands still, and stores in each frame only the pixels that changed.

To put words on a picture, measure first how well they would read:

```bash
node tools/contrast.cjs out/picture.png --zone 0,0.5,0.75,0.92 --text ffffff
```

It gives the lowest contrast in that part of the picture (left, top, right, bottom as shares of the frame), at a single pixel and over a letter's stroke, against the 4.5 to 1 that small text needs.

### In the app (Flutter)

See `flutter/README.md`. In short: a Dart port of the model, the same shader as a Flutter fragment shader, and two ways of drawing: the shader (the exact picture) or a plain gradient (costs next to nothing).

## Smoothness and cost

- **No steps in time.** `node tools/check-smooth.cjs --scan` moves the sun in steps of 0.002° from −30° to +12° and looks for jumps: none. A whole-day loop of 60 s at 60 frames a second changes by at most 1.4 of 255 between two frames.
- **No star pops in or out.** `node tools/check-smooth.cjs --stars` follows every star by number through that loop. The strongest one that comes or goes inside the frame does so at 0.7 of 255, and with the shimmer off none changes by more than 3.7 of 255 between two frames. At the horizon they fade out, they are not cut off.
- **A slow shimmer.** At 30 frames a second a clearly visible star changes by about 1 of 255 from one frame to the next (2 for the liveliest tenth, low in the sky); the largest single step of any star is 12. Over some seconds its strength swings by about 20% of its mean. A held night closes its loop exactly: the frame after the last is the first.
- **The polar lights change nothing while they are off.** Checked once, when they were added: 32 reference frames (the picture, the numbers handed to the shader, the star dots) and 36 stills drawn on the graphics card were hashed before, and with `aurora: 0` they come out byte for byte the same after. So do the files generated for Flutter.
- **The polar lights do not pop in or out.** `node tools/check-smooth.cjs --lights`: as twilight takes them away the picture changes by at most 0.3 of 255 for a hundredth of a degree of sun, and when the layer is finally left out, at sunrise, its brightest point adds 0.15 of 255. Turned up from zero they first exist at strength 0.01, adding 0.2 of 255. Nothing in them ends with an edge: the step between neighbouring pixels halves when the picture is drawn twice as fine, in seven framings and three heights.
- **They move slowly.** At pace 1 and 30 frames a second the largest change anywhere from one frame to the next is 0.1 of 255 for a quiet arc, 0.2 as they come, and 1.9 at full strength and activity. A loop of 8 seconds closes exactly. At pace 40 the largest change between two frames of that loop is 2.4 of 255.
- **No banding.** The shader adds noise of one 8-bit step. Video needs the grain above.
- **Frame cost.** At 1170×2532 on a Mac's graphics card (Apple M5): 1.5 ms a frame from late afternoon into dusk, 2.0 ms for a night with its stars (about 770 dots), of which 0.5 ms is arithmetic on the CPU. Measured with `node tools/render.cjs speed` and `speed --night`. A phone is several times slower and **has not been measured**. If a phone cannot afford it while animating, draw the shader at half or a third of the size, or use the plain gradient.
- **What the polar lights cost.** A polar night with the lights at strength 0.7 takes a little over twice as long as that night without them: 5.4 ms a frame against 2.3 ms at 1170×2532 on the same machine (4.0 against 1.8 on a run when it was less busy), 2.0 against 1.2 ms at half the size, 1.3 against 1.0 ms at a third. The arithmetic on the CPU stays at 0.5 ms. Measured with `node tools/render.cjs speed --lights 0.7`. The lights are soft, so half the size loses little. Without a graphics card a 292×633 picture of them takes about 0.2 s, which is why they stand still there.
- **What runs when nothing moves.** By day a still sky is drawn once. At night the stars' shimmer redraws the frame 30 times a second; with `twinkle: 0` or reduced motion it is drawn once, like the day. The polar lights, where they are on and the sky is dark, redraw it in the same way, and stop with reduced motion or `auroraPace: 0`.
- **Same picture everywhere.** `node tools/render.cjs check` compares the graphics card with the JavaScript reference pixel by pixel, stars and polar lights included, in 24 scenes of which 9 have the lights: within 1.3 of 255, and within 1 where the lights are.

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
| `dist/` | Built: `tba-sky.js` (the library, 266 KB), `index.html` (the demo), `background.html` (the example page), `tba-sky-demo.html` (the demo as one self-contained file, to send or open anywhere), `render.html` |
| `index.html` | Sends the GitHub Pages address on to `dist/` |
| `flutter/` | The app's form: Dart model and widgets, shader, table, test |
| `tools/bake.cjs` | Bakes the table (`--haze`, `--alpha`, `--ozone`) |
| `tools/build.cjs` | Builds `dist/` and `flutter/` from `src/`. Run it after any change |
| `tools/render.cjs` | Stills, kit, video, frames, screenshots, `check`, `speed` |
| `tools/check-smooth.cjs` | Steps and jumps in the animation (`--scan`, `--rate`, `--stars`, `--lights`) |
| `tools/gif.cjs` | A looping GIF from numbered frames |
| `tools/contrast.cjs` | How well text would read on a picture, in a chosen part of it |
| `tools/verify-video.cjs` | Plays a video back and compares it with the source |
| `tools/sheet.cjs`, `tools/contact.cjs` | Contact sheets for judging by eye |
| `out/` | Where the tools write stills, video and check sheets. Not in the repository: make them with the commands above |

After changing anything in `src/`:

```bash
node tools/build.cjs && node tools/check-smooth.cjs --scan && node tools/check-smooth.cjs --stars && node tools/check-smooth.cjs --lights && node tools/render.cjs check
```

## Not verified

- Nothing was run on a real phone, in Safari or in Firefox. The demo and the example page were run in Chrome only (headless, at desktop size and at 390×844). What the polar lights cost on a phone has not been measured.
- The stars' shimmer was judged from single frames and from numbers (how much each star changes from frame to frame), not by watching it. How it feels over a minute behind real text is for a person to say; `twinkle` is the setting to turn.
- The polar lights were judged from still frames and contact sheets only: not side by side with photographs, and not by someone who has stood under them. Their movement was judged from frames a few seconds apart and from numbers (how much the picture changes from one frame to the next, whether a loop closes), not by watching it play.
- The GIFs that `tools/gif.cjs` writes were decoded in Chrome and compared with their frames. They were not opened in other viewers or uploaded anywhere.
- The Flutter code was not compiled or run: there was no Flutter SDK on the Mac it was written on. Its test compares the Dart port with numbers the JavaScript wrote, stars included, and has not been run either.
- Video was played back in Chrome and read by macOS. It was not uploaded to any social platform, which re-encodes.
