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

## The birds

A flock of birds over the sky: far away, small, dark against the sky's own light. Off by default. Setting `birds` in the look switches it on.

- **A flock, not scattered dots.** It is a flocking simulation of the kind Craig Reynolds described in 1987 ("boids"). Each bird steers by the birds near it with three rules: keep apart, fly the same way, stay together. The flock as a whole follows a point that wanders through the sky part of the frame in slow wheels. Each bird also has its own speed, its own gusts and its own measure of how much room it wants, so the flock is loose and uneven. A bird left behind hurries to catch up, and one that has lost the flock turns harder to come back. They bank into their turns, and they beat their wings or glide.
- **Seen through a camera of their own.** The frame is their window, whatever stretch of sky it takes in. A bird that is farther off is smaller and paler, a level wheel is seen as a flat ellipse, and each bird is drawn from the side it shows: five soft strokes, a body and two wings of two parts each, as wide as a wing seen from there is. At `birdSize: 1` a wingspan is about 1.6% of the frame's shorter side: 17 pixels in a 1080 post.
- **Their tone is the sky's.** A bird takes the colour of the sky behind it, much darker and greyer, with a little of the air's light over it by distance. So it is a dark shape against a bright sky, not a black cut-out. As the sky darkens the birds go with it: whole until the sun is about 6° below the horizon, gone by 10°, which is when the stars come out.
- **In the sky part of the frame only.** The point the flock follows keeps far enough from the edges and from the horizon for the whole flock, as the camera sees it, to stay inside them: a near bird is seen farther out than a far one, and in a tall frame the near side of a high flock rides well above its middle. So the flock is led, and the edges themselves, which turn a bird back, seldom have to. `check-birds` flies 552 flocks through their whole rounds (4,944 with `--thorough`) and looks at every bird every quarter of a second: none is outside its frame or below the horizon, and at their worst moment the birds of a flock still fly the same way to 0.94 (1 is all of them). Nothing is drawn below the horizon or outside the disc. The sky itself does not change.
- **Four settings in the look.** `birds`: how many (0 = none, the default; up to 400). `birdSize`: how near they are (default 1; 0.25 to 4; see Limits for a flock too large for its frame). `birdActivity` 0 to 1: how lively (default 0.4). More of it is faster flight, tighter wheels, stronger gusts and more wing beats; at 0 they mostly glide. `birdSeed`: which flock (another whole number is another flight).
- **Two scene fields.** `time` (seconds: the moment of the flight) and `timeLoop` (seconds: the length of the loop that moment belongs to; 0 = none). They are the fields the stars shimmer by, read the same way.
- **Off means off.** With `birds: 0` nothing of this runs, and every picture is what it was before the layer existed: 49 stills and frames drawn before and after are the same files, byte for byte.

### The same picture for the same moment

Drawing does not move the flock. Its state is worked out from the frame's shape, the settings and the time alone: fixed steps of a thirtieth of a second from a fixed start, and a moment between two steps is their mix.

- **A still of time T is frame T of a video**, at any frame rate, and going back in time gives the same pictures again. `node tools/check-birds.cjs` reaches the same eleven moments of four flocks six ways (asked for with nothing known, walked to at 24, 30 and 60 pictures a second, backwards, in a jumble) and gets the same flock to the last bit. With `--pictures` it draws stills and the frames of a run in Chrome, with the frame's own noise off: the same files, byte for byte, and a run at 60 a second agrees with one at 30.
- **The same in every engine.** The steps use additions, multiplications, divisions and square roots only, and the flock has a sine of its own, because a flock magnifies the smallest difference between two machines. `--engine` flies it in a second JavaScript engine (V8 and JavaScriptCore): the same flock, bit for bit. The drawing of it is ordinary arithmetic like the sky's, so a pixel may differ by a step between graphics cards, as the sky's does.
- **One flight for one shape of frame, at any size.** The flight depends on the frame's proportions, its horizon line, and whether it is a window or the disc; not on its size in pixels. A small preview is a pixel or so off its frame's proportions, and a flock magnifies the smallest difference, so the proportions are not taken to the pixel. The flock's room is the frame with its longer side taken down to a step of a ladder of shapes: 1, then 1.0265, then each step 7.5% longer. That leaves a strip of up to 7% of the longer side without birds, at the top of an upright frame and shared between the two sides of a wide one. The steps are placed so that the usual formats are a hundredth or more away from one. `check-birds` goes through 13 formats (the sizes the tools know, 4:3, 3:2, 16:10, 2:1, 1.91:1 and 20:9) and every preview of them from 100 pixels on the shorter side up: each gets the flock of its frame. A post and a story show different flights, and so do two settings of any of the four numbers.
- **What a moment costs.** The flight is a round of fixed length: the scene's `timeLoop` when it has one (a longer loop is cut into equal rounds of at most 240 seconds), and 240 seconds when it has none. The time is taken within the round. So a moment costs at most one pass over a round, however large its time: nothing grows with the hours a page has been open. Without a loop the flight repeats every four minutes.

| Birds | The first moment | Any moment, with nothing known, at worst | Each picture that follows the last |
|---|---|---|---|
| 12 | 10 ms | 30 ms | 0.03 ms |
| 40 | 30 ms | 90 ms | 0.05 ms |
| 150 | 0.10 s | 0.52 s | 0.13 ms |
| 400 | 0.55 s | 3.3 s | 0.5 ms |

Measured in Node on an Apple M5 by `check-birds`, and rounded: for the small flocks two runs differ by a few milliseconds. A phone is several times slower and **has not been measured**. The first moment is the flock being made and flying its lead-in (58 seconds of flight, 1,741 steps). The worst is the last moment of a four-minute round asked for with nothing known: 10,381 steps. A page that keeps its clock running pays the first once and then one step a picture. The cost grows with the square of the number, because every pair of birds is looked at. States are kept every ten seconds of the round, so going back within a round that has been flown is cheap.

### Loops

With `timeLoop` set the flight closes: the frame after the last is the first, to the last bit, and the step across the seam is like the steps on either side of it (within 0.2%). The renderer sets it for `--hold` and for a run through the whole day, and so does the demo's saved video.

- **How it closes, said plainly.** A flock does not come back to where it was of its own accord, so two things are done. What drives it repeats with the round: the wandering point's path, each bird's gusts, its wing beats. And over the last fifth of the round (no less than 20 seconds and no more than 48; all of a shorter round) each bird is eased from where this round has taken it to where it was at the same moment of the round's lead-in. That easing is a correction laid over the simulation, not something the three rules produce. While it lasts a bird's path is a blend of two flights of the same flock. In the eight rounds `check-birds` flies (loops of 4 seconds to 10 minutes, and the round without a loop) it moves a bird by 0.6 to 3.3 wingspans on average and 12 at most, at a twentieth to a ninth of the flying speed where it is fastest. The rule that keeps birds apart is not enforced on the blend: two birds may pass through each other there (in the flocks the check flies, the nearest two came within a hundredth of a wingspan of each other), where in the rest of a long round they stayed 0.8 wingspans or more apart. In sheets of frames it does not show.
- **A short loop flies faster.** A closed path has to turn right round at least once, and a wheel narrower than 16 wingspans reads as spinning on the spot. So in a loop shorter than about 11 seconds (16 for the calmest flock, 8 for the liveliest) the flock flies its one wheel faster than it otherwise would: 6.3 wingspans a second in a loop of 8 seconds, 8.4 in one of 6 and 12.6 in one of 4, against the 4.2 to 4.5 it flies otherwise. From 12 seconds on the pace is the flock's own. A flock that is as large as its frame allows (see Limits) has no room for a wheel that wide: it flies the one wheel the frame has room for, up to a quarter narrower, at the pace that takes. A loop under 6 seconds is not advised: the birds race.
- **Under 4 seconds a loop does not close.** The flock would have to fly its wheel at about three times its pace or more, and it stops holding together: tried on 90 flocks for each length, a bird is left far behind at 2.5 seconds, and at 2 seconds birds leave the frame. The line is drawn at 4 seconds, with a margin. A shorter loop is flown as if there were none: the flight is the flock's own, and the birds jump where the loop starts again.
- **A run that is not a loop** (dawn, dusk, `--from` and `--to`) has no `timeLoop`: the flock flies on freely through it.

### Where they are drawn, and why not in the sky's shader

A third pass, after the sky and the stars: one small rectangle a bird, its strokes worked out in that pass's own fragment shader. The sky's shader is unchanged, and so is the Flutter one.

- **Why a layer.** A flock has a memory: where a bird is depends on where it was. A fragment shader has none and works in single precision, and it would have to test every pixel of the sky against every bird for something that covers a few hundred pixels. As a layer the flock costs nothing where there is no bird.
- **What it costs to draw.** At 1170×2532 on a Mac's graphics card (Apple M5), a day's run with one step of the flock a frame: 1.21 ms a frame without birds, 1.26 ms with 40, 1.28 ms with 60, 1.36 ms with 150, 1.76 ms with 400. Measured with `node tools/render.cjs speed --birds 60`. With the birds off the figures are those from before the layer, within what two runs differ by: 1.52 to 1.56 ms from late afternoon into dusk over four runs (1.55 before), 1.75 to 1.79 ms for a night with its stars over three (1.80 before).
- **The reference.** `TBASky.render()` draws the birds on the CPU the way the graphics card blends them, and `node tools/render.cjs check` compares the two in six scenes with birds: within 1.3 of 255. Without a graphics card that same code draws them.
- **What runs when nothing else moves.** While birds are in the picture `TBASkyGL.background()` redraws 30 times a second, as it does for the stars. When it is too dark for them, or where the device asks for reduced motion, nothing is redrawn for them.
- **Not in the app yet.** The Flutter form has no birds. The flock is a few hundred lines of plain arithmetic in `src/sky-core.js` that would port to Dart as they stand, and the list it gives can be drawn by a `CustomPainter` over the sky. None of that is written.

### Using them

```html
<script>
  var look = TBASky.merge(TBASky.LOOKS.tba, { birds: 40 });
  view.draw(TBASky.frame({ hour: 8, time: 12.5, look: look, view: { compass: 90 } }, canvas.width, canvas.height));
</script>
```

```bash
node tools/render.cjs still --size post --hour 8 --facing E --birds 40 --time 12
```

```bash
node tools/render.cjs video --size story --hold --hour 17.6 --seconds 12 --birds 60
```

```bash
node tools/check-birds.cjs --engine --pictures
```

- `--birds`, `--bird-size`, `--bird-activity` and `--bird-seed` set the look's four numbers. `--time` and `--loop` set the moment of a still: with `--time 3 --loop 12` it shows the flock of the frame three seconds into a 12-second `--hold` video with the same settings.
- `TBASkyGL.background(canvas, {scene})` with birds in the scene's look keeps them flying on the page's clock.
- In the demo: the Birds section. A saved still shows the birds as they are on screen, and "Copy these settings" carries that moment. A saved video flies a round of its own that closes with the loop.
- `TBASky.frame()` returns them as `birds`: 24 numbers a bird (seven points, six half-widths, colour, strength).
- After changing the flock: `node tools/check-birds.cjs` (half a minute or so), and `--thorough` for nine times as many flocks (nine minutes).

### Limits

- One flock of one kind of bird. It does not split, land or leave the frame.
- The closing of a loop is a correction, as said above. A loop under about 11 seconds flies faster than the flock otherwise would, and one under 4 seconds does not close.
- **A flock has to fit its frame.** The frame must hold the flock beside the narrowest wheel it flies, or the flock can only mill on the spot. So a flock that is too large for that is laid out as large as the frame allows, and its birds are drawn larger in it: closer together than they would fly, and never more than twice as large as their places allow. In a post that starts at `birdSize` 1.5 for 40 birds, 1.2 for 150 and 1.0 for 400, and from 3.0, 2.4 and 2.0 the birds grow no further.
- Up to 400 birds. With hundreds, a moment asked for with nothing known takes seconds (see the table).
- Without a loop the flight repeats every four minutes.
- Another shape of frame, or another setting, is another flight: the birds do not carry over from one to the next. Moving the horizon line by a hundredth of the height is another shape.
- A preview shows its frame's flight only while both are given the same shape of room. That holds for the usual formats; a frame of unusual proportions that lies within a hundredth of a step of the ladder may show another flight in a small preview. `TBASky.flockShape(width, height)` says which shape a frame is given.
- The app's form has no birds yet.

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
| `tools/check-birds.cjs` | The birds: the same moment gives the same flock, loops close, flocks hold together and stay in the frame, what a moment costs (`--engine`, `--pictures`, `--thorough`) |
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
- The birds were judged from single frames, sheets of frames and numbers (how far apart they keep, how far they fly the same way, how fast, how steeply they bank), not by watching them fly. Whether the flight feels calm over a minute behind real text is for a person to say; `birdActivity` is the setting to turn.
- The birds were drawn in Chrome on one Mac. Their cost on a phone has not been measured.
