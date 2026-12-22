# TBA Sky Gradient

The clear, cloudless sky through a whole day and night, with the night's stars and, where you ask for them, the polar lights and a flock of birds, as one model. Give it a time and a place (or just the sun's height) and it gives the gradient. The same model draws the live demo, the background of a page, the stills and video for marketing, and the Flutter form for the app.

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

A scene is plain data: `{hour, latitude, dayOfYear, look, view}`, plus four fields that only the stars, the polar lights and the birds read (see The stars).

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
- **Seven settings in the look.** `aurora` 0 to 1: how intense they are (0 = none, the default; 0.5 is a clear display, 1 a bright one). `auroraActivity` 0 to 1: shape, from one quiet, even arc to folded, rayed bands with a second curtain behind (default 0.4). `auroraHeight` 0 to 1: where they stand, from low over the horizon to overhead (default 0.5). `auroraFringe` 0 to 1: the red above the green and the pink under it (default 0.5; 0 = green only). `auroraShift`: km along the arc, which brings another stretch of the folds into view (default 0). `auroraPace`: how fast they move (default 1). `auroraAt`: a place on the frame for them (default `null`: towards the pole).
- **A place on the frame.** `auroraAt: [across, down]` puts them where the picture needs them: two shares of the frame, from its left edge and from its top (`[0.5, 0.4]` is the middle, a little above half way up). The display is turned to stand in the direction that point looks in, whichever way the frame faces, and its main arc is moved until the curtain's lower edge passes through the point. So the place stays where it is when the frame turns, and `auroraHeight` is not read. Two limits: the lower edge goes no higher than about half way up the sky (a point above that gets the nearest arc there is, whose rays reach the zenith), and no lower than a few degrees over the horizon. In the dome the place is a point of the disc.
- **Movement.** They move on the scene's `time`, the clock the stars shimmer on. At pace 1 they move as in nature, which is slow: rays drift, the brightness swells and fades over tens of seconds, and the folds hardly move in the seconds a person looks. That is right behind an interface. A higher `auroraPace` is a time-lapse: at 40 the curtain sways visibly in a loop of ten seconds. Nothing is driven past about half a turn a second, so a quick pace does not flicker. With `timeLoop` the movement closes: every wave makes a whole number of turns or sways out and back, and the frame after the last is the first. With reduced motion, a held frame or `auroraPace: 0` they are one still picture.

They are drawn as a third pass over the sky and the stars, by a shader of their own; the sky's shader is unchanged. With `aurora: 0` every picture is byte for byte what it was before they existed. `TBASky.frame()` returns them as `aurora` (null when they are off or could not be seen), and `TBASky.auroraPixel()` is the reference for one pixel. Without a graphics card they are drawn by the CPU as a still picture. The Flutter form has them too, with the same shader and another last step: see `flutter/README.md`.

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
- `--lights 0.7` turns the polar lights on. `--activity`, `--lights-height`, `--fringe` and `--lights-shift` shape them, `--lights-at 0.5,0.4` gives them a place on the frame, `--top` and `--compass` frame them, `--stars` sets how bright the stars are. With `--hold` they move and the loop closes; `--lights-pace 40` makes that movement visible in a short loop.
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

See `flutter/README.md`. In short: a Dart port of the model, the same shaders as Flutter fragment shaders, and two ways of drawing the sky: the shader (the exact picture) or a plain gradient (costs next to nothing). The stars, the polar lights and the birds are layers over either, with the same settings as here: a look's `aurora` and `auroraAt` say how intense the lights are and where they stand, `birdAt` and `birdRange` where the flock flies.

Two things are drawn another way there than on the web, and each has a tool that measures the difference in JavaScript:

- **The lights' last step.** The web screens the lights over the picture; the Flutter shader gives a colour with an alpha, worked out against the sky the model expects under them, which costs a canvas nothing extra. `node tools/flutter-lights.cjs` draws both ways in twelve scenes. At night they are the same to one step of 255 except on the stars; on a star they differ by under one step on average and by up to 29 at a single pixel; in twilight, in a frame turned from the glow, by up to 7.
- **The birds as triangles.** The web works out a bird's strokes pixel by pixel; a canvas draws triangles. `tools/flutter-birds.cjs` is that mesh (76 corners and 102 triangles a bird), line for line what the Dart does, and `node tools/flutter-birds.cjs` fills the triangles as a GPU does and holds them to the web's picture in eight flocks: the same ink within 2%, and a mean difference of 1 to 3.6 steps of 255 over the pixels a flock touches. `--pictures` writes both, magnified, into `out/`.

None of the Dart has been compiled or run: see Not verified.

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
- **Same picture everywhere.** `node tools/render.cjs check` compares the graphics card with the JavaScript reference pixel by pixel, stars, polar lights and birds included, in 38 scenes, of which 11 have the lights, 11 the birds and one both: within 1.3 of 255, and within 1 where the lights are.

## Room for clouds

Nothing is built, but the model leaves these openings:

- **Where they go.** Before the tone curve, in the same exposed scene-linear units as the sky (in the shader: after the contrast step, before the grade). Light added there behaves like light: it rolls off to white with the sky.
- **What lights them.** `prepare()` returns `sunColor` (direct sunlight after the atmosphere, already reddened at low sun) and the table holds the sky's own colour in every direction for the fill light.
- **How.** A cloud layer is a second input to the same shader (a noise field or a texture) with its own coverage and lighting. The sky under it does not change.

## The birds

A flock of birds over the sky: far away, small, dark against the sky's own light. Off by default. Setting `birds` in the look switches it on.

- **One flowing body.** The flock is flown as a mass of particles that pours along a track, the way a murmuration moves, or a school of fish. With a few dozen birds you see birds; with hundreds you see one body that stretches, bends through its turns and rolls: pale when you see it flat on, a dark band when you see it edge on.
- **Loose, not one blob.** A flock that kept the shape it is laid out in would be one blob, so it is let go of, by as much as `birdChaos` says (0 to 1; 0.5 by default). Over a round it draws out along its track into a ribbon and gathers again. It has more room and less: with little it is a small dense body, with much a large sparse one. Its outline swells, narrows and bends. And now and then it breaks in two across its track: a waist forms and gives, the two parts fly a stretch apart, one behind the other, and close up again. Its birds are more restless too, and the wave down the stream is higher. At 0 none of that runs: the flock is one body that only bends and rolls.
- **What makes it flow.** Three things. The flock follows a track through the sky part of the frame, and every bird steers by the piece of track nearest to it, so the head of the flock is already in a turn that its tail has yet to reach: the body bends. Each bird goes by the birds near it, as in the flocking simulation Craig Reynolds described in 1987 ("boids"): keep apart, fly the same way. And each goes by how crowded it is: where birds are closer than they like they press apart, where they are sparser they draw together, as a liquid does. So the flock can be squeezed and stretched, and it holds together. A wave runs down it from head to tail, every bird has its own speed, its own gusts and its own measure of room, and they bank into their turns and beat their wings or glide.
- **It turns both ways.** The track is made of figures of eight where the round is long enough and the frame has the room, so the flock wheels left, then right. Where they do not fit (a short loop, a flock made too near for its frame) it flies wheels, always the same way round.
- **Seen through a camera of their own.** The frame is their window, whatever stretch of sky it takes in. A bird that is farther off is smaller and paler, a level wheel is seen as a flat ellipse, and each bird is drawn from the side it shows: five soft strokes, a body and two wings of two parts each, as wide as a wing seen from there is.
- **More birds are smaller birds.** A flock takes up the same part of the frame whatever its number: about an eighth of the frame's shorter side across and twice that long, at `birdSize: 1`. So a wingspan is 17 pixels of a 1080 post for up to 16 birds, 13 for 40, 9 for 150, 5.5 for 800 and 4 for 2,000. Why a flock cannot be much larger in its frame is under Limits.
- **Their tone is the sky's.** A bird takes the colour of the sky behind it, much darker and greyer, with a little of the air's light over it by distance. So it is a dark shape against a bright sky, not a black cut-out. As the sky darkens the birds go with it: whole until the sun is about 6° below the horizon, gone by 10°, which is when the stars come out.
- **In the sky part of the frame only.** The track keeps far enough from the edges and from the horizon for the whole flock, as the camera sees it, to stay inside them: a near bird is seen farther out than a far one, and in a tall frame the near side of a high flock rides well above its middle. So the flock is led, and the edges themselves, which turn a bird back, seldom have to. `check-birds` flies 556 flocks of 12 to 2,000 birds through their whole rounds (4,962 with `--thorough`) and looks at every bird: none is outside its frame or below the horizon. It flies 139 more that are given a place (2,481 with `--thorough`), held to the same; over its round the middle of such a flock is within half of its room's reach of the middle of that room. Nothing is drawn below the horizon or outside the disc. The sky itself does not change.
- **Seven settings in the look.** `birds`: how many (0 = none, the default; up to 2,000). `birdSize`: how near they are (default 1; 0.25 to 4; see Limits for a flock too near for its frame). `birdActivity` 0 to 1: how lively (default 0.4). More of it is faster flight, a stronger wave, wider swings through the turns, stronger gusts and more wing beats; at 0 it is a calm body that mostly glides. `birdChaos` 0 to 1: how loose (default 0.5). More of it draws the flock out further, thins and fills it more, breaks it deeper and more often, and makes its birds more restless; half way up the setting is about two thirds of all of it, and at 0 the flock keeps its shape. `birdSeed`: which flock (another whole number is another flight). `birdAt` and `birdRange`: where in the frame it flies (see the next point).
- **Where it flies.** By default the flock has the whole sky part of the frame. `birdAt: [across, down]` gives it a place: two shares of the frame, from its left edge and from its top. The flock is then led through a room round that place, as it is otherwise led through the whole sky: it still wheels, draws out and breaks, only there. `birdRange` 0 to 1 says how far it roams from its place: 1 (the default) is as far as the frame lets it on every side of the place, 0 as near as a flock can keep. With no place, a `birdRange` under 1 keeps it nearer the middle of the sky. In a post of 1080×1350 a flock with the whole sky is seen from 18% to 82% of the width and from 33% to 69% of the height; at `[0.5, 0.4]` with `birdRange: 0` from 30% to 70% and from 30% to 48%. A place is where the flock mostly is, not a fence: the room is where it is led, and only the frame's edges and the horizon turn a bird back.
- **Two scene fields.** `time` (seconds: the moment of the flight) and `timeLoop` (seconds: the length of the loop that moment belongs to; 0 = none). They are the fields the stars shimmer by, read the same way.
- **Off means off.** With `birds: 0` nothing of this runs, and every picture is what it was before the layer existed: stills drawn before and after are the same files, byte for byte.

### It holds together

A flock that is led through a turn tighter than it can follow comes apart: its inner birds cut across the turn and its outer ones are flung wide. Everything in the flight is built round that.

- **One measure of time and one of force.** Every pull on a bird is so much of how fast the flock's heading swings in its tightest turn, or of how hard that turn is. So a flock of forty and one of two thousand, a slow one and a fast one, fly the same flight, only larger or smaller, faster or slower.
- **No turn tighter than the flock can follow.** Tried on many flocks, the line is at a turn of about one and a half times the flock's half-width: wider than that it stays one body, tighter and it sheds birds. The track is laid out so that no turn is tighter, and where a frame has no room for such a track the flock is laid out smaller until it has.
- **Loose by where a bird is asked to be.** Everything a loose flock does is done by moving the place along the stream that each bird is asked to keep, and by letting the stream be narrower than it is laid out, never wider. The birds still fly the same track, so a loose flock stays inside the frame as a tight one does.
- **Falling back, not catching up.** A bird that has to catch up through a turn is flung out of it: that is what the first loose flocks did. So the stream is drawn out by its tail falling back, and gathers by its head falling back to the tail. A break opens by the rear part falling back, and closes by the part ahead falling back to it. What the whole flock has fallen back by it regains slowly, 8% faster than it flies. Beyond that only the tips of the stream are ever asked to hurry, by about a fifth of their speed at the most: the foremost sixth of the birds while it is drawn out, the rearmost twelfth while it gathers.
- **Each bird turns by its own speed.** The parts of a loose flock fly at different speeds, one falling back while another regains its place, and a turn costs by the speed, squared. A slow bird given a fast one's turn cuts inside it, and a fast one given a slow one's is carried out of it. So each bird makes its share of the track's turn by its own speed.
- **Less loose where the track presses.** In a turn near the tightest the flock can follow, and when the flock sits far behind its point, it has no speed and no turn to spare. Then it closes up, for as long as that lasts, and flies as the flock that is not loose does. Of 556 flocks flown at the default looseness, 473 are as loose as asked for nine tenths of their rounds or more, 73 for part of them, and 10 hardly at all: flocks of 12 to 150 birds on one fast wheel in the dome view, nine of them in 4-second loops and one in an 8-second loop, where the track presses them all the way round. (In the long sweep: 3,562, 386 and 22 of 3,970.)
- **What the check measures.** Two birds within reach of each other belong to one body, and so on from bird to bird; the birds not in the largest body are "away". A flock that is not loose is held to staying one body. Flown that way (`--chaos=0`), no bird is away at any moment in 552 of the 556 flocks, and in 4,953 of the 4,962 of the long sweep. In the worst of the 556 (forty lively birds in an 8-second loop, in the dome view) 13% are away at its worst moment and 2.7% over its round; in the long sweep a flock of eight has three of its birds apart from the other five for a quarter of a second. No bird is ever more than 9 wingspans from its nearest, which is at most one and a half half-widths of its flock. The headings are not all alike and are not meant to be: in a turn a body's head and tail point different ways (alike to 0.60 at the worst moment of the worst flock, where 1 is all the same way).
- **A loose flock is meant to part, so it is measured by its breaks.** Each break is set apart, with the time the flock takes to fly its own length after it. At the default looseness (`--chaos=0.5`), 250 of the 556 flocks have breaks in their rounds, 1,232 in all, and in 112 of them the parts are seen as two bodies (a small flock parts by less: a waist, not a gap). There are never more than two bodies, and at the most 12 birds of 2,000 in neither part. When a break is over the parts are one body again at once: within a fifth of the time the flock takes to fly half its length for nine breaks in ten, and within that time for all. Outside its breaks no bird is away at any moment in 555 of the 556. At the strongest setting (`--chaos=1`): 260 flocks break, 1,171 times in all, 162 are seen in two, at the most 20 birds of 2,000 are in neither part, the parts are one body again within 1.1 times that time, and no bird is away outside the breaks in 555 of the 556. At either setting no bird is more than 11 wingspans from its nearest, which again is at most one and a half half-widths of its flock. Without `--chaos` the check flies its flocks at 0.5, at 1 and at 0 in turn. So does the long sweep: 3,970 of its 4,962 flocks are loose, 1,603 of them break, 5,788 times in all, never into more than two bodies, with at the most 24 birds of 2,000 in neither part. Outside their breaks no bird is away at any moment in 3,967 of them, and never more than a twentieth of the birds in the other three. The farthest a bird gets from its nearest there is 18 wingspans in a flock of 2,000 (a little over a half-width of it) and 2.2 half-widths in a flock of eight (7 wingspans): both of them single birds between the two parts of a break, at the strongest setting.
- **Where the check draws the line.** A flock counts as split when more than a quarter of its birds, and more than four of them, are away at once, or one bird in thirty over its round; when a bird is three half-widths of the flock from any other; when the birds fly every way (alike under 0.5); and when any bird is outside the frame or under the horizon. A loose flock is held to the same outside its breaks, and to four things more: no third body (five birds or more beside the two parts; up to four are stragglers) for longer than the flock takes to fly its own length, and never a fourth; no more than a tenth of its birds, if that is more than four, in neither part of a break; one body again before its next break or the end of its round; and birds that are near each other flying the same way (a bird and the birds within its reach alike under 0.6, on average over the flock; the least found is 0.83 in the 556 and 0.73 in the long sweep). The lines are drawn just past the worst flock found: they guard against the flight getting worse, and are not a standard the flight was built to.
- **The birds near a bird** are found by sorting all of them into cells, so the cost grows with the number of birds and not with its square.

### The same picture for the same moment

Drawing does not move the flock. Its state is worked out from the frame's shape, the settings and the time alone: fixed steps of a fifteenth of a second from a fixed start, and a moment between two steps is their mix. (A straight mix: at 30 pictures a second a bird's body is off an even path by a few hundredths of a pixel on average and half a pixel at most.)

- **A still of time T is frame T of a video**, at any frame rate, and going back in time gives the same pictures again. `node tools/check-birds.cjs` reaches the same eleven moments of five flocks (two of them at the strongest looseness, one with none) six ways (asked for with nothing known, walked to at 24, 30 and 60 pictures a second, backwards, in a jumble) and gets the same flock to the last bit, and the same again whole rounds later. With `--pictures` it draws stills and the frames of a run in Chrome, with the frame's own noise off: the same files, byte for byte, and a run at 60 a second agrees with one at 30.
- **The same in every engine.** The steps use additions, multiplications, divisions and square roots only, and the flock has a sine of its own, because a flock magnifies the smallest difference between two machines. The order in which a bird's neighbours are added up is fixed by where the birds are, not by how an engine happens to sort. `--engine` flies six flocks of 40 to 800 birds, loose and not, in a second JavaScript engine (V8 and JavaScriptCore): the same flock, bit for bit. The drawing of it is ordinary arithmetic like the sky's, so a pixel may differ by a step between graphics cards, as the sky's does.
- **One flight for one shape of frame, at any size.** The flight depends on the frame's proportions, its horizon line, and whether it is a window or the disc; not on its size in pixels. A small preview is a pixel or so off its frame's proportions, and a flock magnifies the smallest difference, so the proportions are not taken to the pixel. The flock's room is the frame with its longer side taken down to a step of a ladder of shapes: 1, then 1.0265, then each step 7.5% longer. That leaves a strip of up to 7% of the longer side without birds, at the top of an upright frame and shared between the two sides of a wide one. The steps are placed so that the usual formats are a hundredth or more away from one. `check-birds` goes through 13 formats (the sizes the tools know, 4:3, 3:2, 16:10, 2:1, 1.91:1 and 20:9) and every preview of them from 100 pixels on the shorter side up: each gets the flock of its frame. A post and a story show different flights, and so do two settings of any of the five numbers.
- **What a moment costs.** The flight is a round of fixed length: the scene's `timeLoop` when it has one (a longer loop is cut into equal rounds of at most 240 seconds), and 240 seconds when it has none. The time is taken within the round. So a moment costs at most one pass over a round, however large its time: nothing grows with the hours a page has been open. Without a loop the flight repeats every four minutes.

| Birds | The first moment | Any moment, with nothing known, at worst | Each picture that follows the last |
|---|---|---|---|
| 40 | 60 ms | 0.3 s | 0.2 ms |
| 150 | 0.13 s | 0.8 s | 0.35 ms |
| 800 | 0.37 s | 4.0 s | 1.0 ms |
| 2,000 | 0.95 s | 11 s | 2.5 ms |

At the default looseness, measured in Node on an Apple M5 by `check-birds`, and rounded: two runs differ by a tenth, and for the small flocks by more. The Mac was busy with other work that day; the same code measured about a fifth less on a quieter one. A phone is several times slower and **has not been measured**. A flock that is not loose costs less (`--only=cost --chaos=0`: 30 ms, 0.14 s and 0.09 ms for 40 birds; 0.75 s, 10 s and 2.1 ms for 2,000). Most of what the looseness adds is worked out once a step for the whole stream, which is read further back along its track and given its shape piece by piece, so a small flock costs about twice as much loose and a large one about a tenth more. The first moment is the flock being made and flying its lead-in (21 seconds of flight, 313 steps). The worst is the last moment of a four-minute round asked for with nothing known: 4,245 steps. A page that keeps its clock running pays the first once and then one step every other picture. States are kept every ten seconds of the round, so going back within a round that has been flown is cheap.

A page's own clock runs on for as long as the page is open, so a flock that is new to it (another number of birds, another shape of frame) would be asked for late in a round with nothing known: the worst case. `TBASky.flockClock()` is for that, and the demo and `TBASkyGL.background()` use it: a flock new to the page starts at the start of its round, and the flight does not run on while the page draws nothing (a hidden tab). So neither costs more than the first moment. In the demo, on a page that had been open for twenty seconds, moving "How many" to 2,000 held the page for 0.8 seconds, and to 600 for 0.2.

### Loops

With `timeLoop` set the flight closes: the frame after the last is the first, to the last bit, and the step across the seam is like any other step of the round. The renderer sets it for `--hold` and for a run through the whole day, and so does the demo's saved video.

- **How it closes, said plainly.** A flock does not come back to where it was of its own accord, so two things are done. What drives it repeats with the round: the track, the wave, each bird's gusts, its wing beats. And over the last fifth of the round (no less than 6 seconds and no more than 12; all of a shorter round) the flock is eased into the flock that began the round. The birds of a body that flows change places all the time, so a bird is not eased back to its own old place: that would draw the whole flock through itself. Each bird is paired with the bird nearest to it in the flock that began the round, one to one, and eased to that bird's place, size and wing beat. At the seam every bird has become its partner, so the picture is the round's first, bird for bird.
- **That easing is a correction laid over the simulation**, not something the flight produces. While it lasts a bird's path is a blend of two flights of the same flock. In the eleven rounds `check-birds` flies (loops of 4 seconds to 10 minutes, the round without a loop, and 800 birds in loops of 20 and 30 seconds; six at the default looseness, three at the strongest, two with none) it moves a bird by 1.4 to 5.4 wingspans on average and 20 at most, at a sixth to a third of the flying speed where it is fastest. The most is 800 birds at the strongest looseness in a 30-second loop. The rule that keeps birds apart is not enforced on the blend, so for those seconds the spacing is a little less even: a bird is on average as far from its nearest as in the rest of the round (within an eighth), but the nearest two come within 0.2 wingspans of each other. In the rest of a round they stay 0.7 or more apart in a flock that is not loose, and 0.3 or more in a loose one, which is dense at times. In sheets of frames it does not show.
- **The seam.** The flock moves in straight lines between its steps, so every step shows as a slight bend in a bird's path. `check-birds` holds the seam against 24 other steps of the same round, in the flock's own space and in the picture: it is no different (in the picture a drawn point is off an even step by 0.7 to 1.5 pixels at most at the seam, and by up to 0.9 to 2.3 elsewhere, most of it the wing beat).
- **A loop is a whole number of figures.** A closed track has to turn right round at least once, and no turn may be tighter than the flock can follow. A figure of eight takes a loop of 13 seconds or more at the default liveliness (20 for the calmest flock, 9 for the liveliest). To make a whole number of eights fit a loop, the flock flies up to half as fast again as it otherwise would on more of them, or down to three fifths of its pace on fewer and larger ones: whichever is nearer its own pace.
- **A short loop flies one wheel, and under about 9 seconds flies it faster**: for forty birds 7.3 wingspans a second in a loop of 8 seconds, 9.8 in one of 6 and 14.5 in one of 4, against the 6.6 they fly otherwise. A loop under 6 seconds is not advised: the birds race.
- **Under 4 seconds a loop does not close.** A shorter loop is flown as if there were none: the flight is the flock's own, and the birds jump where the loop starts again.
- **A run that is not a loop** (dawn, dusk, `--from` and `--to`) has no `timeLoop`: the flock flies on freely through it.

### Where they are drawn, and why not in the sky's shader

The last pass, after the sky, the stars and the polar lights: one small rectangle a bird, its strokes worked out in that pass's own fragment shader. The sky's shader is unchanged, and so is the Flutter one. (In the Flutter form the birds are triangles: see In the app.)

- **Why a layer.** A flock has a memory: where a bird is depends on where it was. A fragment shader has none and works in single precision, and it would have to test every pixel of the sky against every bird for something that covers a few hundred pixels. As a layer the flock costs nothing where there is no bird.
- **What it costs to draw.** At 1170×2532 on a Mac's graphics card (Apple M5), a day's run with the flock moving on in every frame: 1.25 ms a frame without birds, 1.35 with 40, 1.51 with 150, 2.02 with 600, 2.31 with 800 and 3.92 with 2,000. Of what a large flock adds, about three quarters is arithmetic before drawing (the flock's steps, and each bird's shape and tone) and the rest the drawing itself; of what a small one adds, a third to a half. Measured with `node tools/render.cjs speed --birds 800`. With the birds off the sky costs what it did before the layer.
- **The reference.** `TBASky.render()` draws the birds on the CPU the way the graphics card blends them, and `node tools/render.cjs check` compares the two in twelve scenes with birds, among them 1,200 birds in the closing stretch of a loop, 800 at the strongest looseness, a flock kept to a corner of its frame, and a flock in front of the polar lights in deep twilight: within 1.3 of 255. Without a graphics card that same code draws them.
- **What runs when nothing else moves.** While birds are in the picture `TBASkyGL.background()` redraws 30 times a second, as it does for the stars. When it is too dark for them, or where the device asks for reduced motion, nothing is redrawn for them.
- **In the app's form too.** `flutter/lib/sky/sky_flock.dart` is the flight in Dart, line for line, and a painter draws the list as triangles. It is written and not yet compiled: see `flutter/README.md`.

### Using them

```html
<script>
  var look = TBASky.merge(TBASky.LOOKS.tba, { birds: 600 });
  view.draw(TBASky.frame({ hour: 18.3, time: 12.5, look: look, view: { compass: 270 } }, canvas.width, canvas.height));
</script>
```

```bash
node tools/render.cjs still --size post --hour 18.3 --facing W --birds 800 --time 12
```

```bash
node tools/render.cjs video --size post --hold --hour 18.3 --facing W --seconds 30 --birds 800 --bird-activity 0.6
```

```bash
node tools/check-birds.cjs --engine --pictures
```

- `--birds`, `--bird-size`, `--bird-activity`, `--bird-chaos` and `--bird-seed` set the look's five numbers, `--bird-at 0.3,0.25` and `--bird-range 0.4` its place. `--time` and `--loop` set the moment of a still: with `--time 3 --loop 12` it shows the flock of the frame three seconds into a 12-second `--hold` video with the same settings.
- `TBASkyGL.background(canvas, {scene})` with birds in the scene's look keeps them flying on the page's clock, each new flock from the start of its round. A page that draws by itself gets the same from `TBASky.flockClock()`: `var clock = TBASky.flockClock();` once, then `scene.time = clock(scene, canvas.width, canvas.height, performance.now() / 1000)` before each picture.
- In the demo: the Birds section. A saved still shows the birds as they are on screen, and "Copy these settings" carries that moment. A saved video flies a round of its own that closes with the loop.
- `TBASky.frame()` returns them as `birds`: 24 numbers a bird (seven points, six half-widths, colour, strength).
- In the demo "How many" steps from 5 birds to 2,000, "How chaotic" is `birdChaos`, the two "Where" sliders are `birdAt` and "How far it roams" is `birdRange`; "Give it the whole sky" takes the place away again. The polar lights have the same two "Where" sliders (`auroraAt`) and "Towards the pole".
- After changing the flock: `node tools/check-birds.cjs` (two minutes or so; `--only=loop` and the like for one part of it, `--chaos=1` to fly every flock at one looseness), and `--thorough` for nine times as many flocks (ten minutes or so).

### Limits

- One flock of one kind of bird. It parts in two and closes up again, and that is all the parting it does: it does not scatter, split for good, land or leave the frame.
- **Its looseness is led, not found.** When the flock is drawn out, when it thins and when it breaks is laid down for the round beforehand, and a break is always across the track, into two parts one behind the other. So it does not tear sideways, shed a swarm or turn inside out, as a murmuration under a falcon does: what reads as chaos is a slow change of shape laid over one stream. And where its track presses it hard a flock is less loose, down to not at all on one fast wheel (see It holds together).
- **A break needs time**: to open, to stay open, to close, and for the flock to regain its place before the round closes. A loop under 15 seconds has none (the flock still draws out, thins and swells); from 18 seconds a loop has one, a waist more than a gap at first and a clear gap from about 30 seconds at the default settings; a minute has two or three. A flock under eight birds does not break.
- **At the strongest setting a few birds can fly between the two parts of a break**, in neither of them: 24 of 2,000 at the most in the flocks checked. In one flock of forty, three birds kept to themselves for five seconds, and in one of eight a single bird trailed two half-widths of the flock behind the others.
- **A flock is a small thing in its frame.** A flock comes apart in a turn tighter than about one and a half times its half-width, and its whole track has to stay inside the frame. Together those cap how much of the frame a flock can take up: in a post or a story, about an eighth of the shorter side across at `birdSize: 1`, and a sixth at most. A murmuration that fills the picture would need a track that leaves the frame, which this one never does.
- **`birdSize` past what the frame allows draws the birds larger, not the flock.** In a post, up to about 1.05 the flock flies figures of eight. From there to 1.4 it is laid out larger and flies wheels: always the same way round, a stiffer look. Past 1.4 the flock is laid out no larger and its birds are drawn larger in it, closer together than they would fly, and from 2.8 they grow no further (twice their size).
- **A short loop flies one way round**: under 13 seconds at the default liveliness the track is a wheel, not an eight. Under about 9 seconds it is flown faster than the flock otherwise would, and a loop under 4 seconds does not close.
- The closing of a loop is a correction, as said above: for its 6 to 12 seconds the spacing between birds is less even.
- **At its liveliest a small flock can shed a few birds for a moment** on a tight track (the dome view, a short loop): they stay near and rejoin. The worst found is forty lively birds in an 8-second loop in the dome, flown with no looseness: five of them away at its worst moment, 2.7% of the birds over its round.
- Up to 2,000 birds. A moment asked for with nothing known, late in a four-minute round, takes seconds with a large flock (see the table): a still at `--time 200` of 2,000 birds is some ten seconds of flying before it is drawn.
- Without a loop the flight repeats every four minutes.
- Another shape of frame, or another setting, is another flight: the birds do not carry over from one to the next. Moving the horizon line by a hundredth of the height is another shape.
- A preview shows its frame's flight only while both are given the same shape of room. That holds for the usual formats; a frame of unusual proportions that lies within a hundredth of a step of the ladder may show another flight in a small preview. `TBASky.flockShape(width, height)` says which shape a frame is given, and `TBASky.flockName(scene, width, height)` names the flight a scene shows in a frame: two frames with the same name show the same birds.
- **A placed flock needs a room of its own size.** A flock cannot be led through a room smaller than its turns, so at `birdRange: 0` it still roams: in a post about two fifths of the width across and a fifth of the height, whatever the number of birds. Between 0 and about 0.5 the setting changes little there. A place nearer to an edge than that room allows is pulled inward: asked for at `[0.2, 0.25]`, the flock is seen about `[0.33, 0.28]`. And in a narrow room a flock can be laid out smaller, by up to a quarter in the frames tried, with its birds drawn larger to keep their size.
- A flock with a place is another flight than the one without, and every place is its own.
- **A frame with no width or no height has no birds**, and no flock is made for it: a canvas that is folded away. A loop length without an end is taken as no loop. (As first published, the model never came back from a frame with no height when the look had birds; `check-birds` now asks for sixteen such frames and scenes.)
- In the app's form the birds are triangles, not these strokes: see In the app (Flutter).

## Files

| Path | What |
|---|---|
| `src/sky-core.js` | The model. No DOM. Browser, Node, and the reference for every other form |
| `src/sky-gl.js` | The shader (one body for WebGL and Flutter) and the WebGL drawing |
| `src/sky-export.js` | PNG and MP4 in the browser |
| `src/demo.html` | The live demo |
| `src/background.html` | An example: the sky and its stars as the background of a page |
| `src/sky-table.js`, `data/` | The baked table |
| `dist/` | Built: `tba-sky.js` (the library, 356 KB), `index.html` (the demo), `background.html` (the example page), `tba-sky-demo.html` (the demo as one self-contained file, to send or open anywhere), `render.html` |
| `index.html` | Sends the GitHub Pages address on to `dist/` |
| `flutter/` | The app's form: Dart model, flight and widgets, the two shaders, table, test |
| `tools/bake.cjs` | Bakes the table (`--haze`, `--alpha`, `--ozone`) |
| `tools/build.cjs` | Builds `dist/` and `flutter/` from `src/`. Run it after any change |
| `tools/flutter-lights.cjs` | The polar lights as the Flutter form puts them over the picture, measured against the web's way (`--pictures`) |
| `tools/flutter-birds.cjs` | The birds as the triangles the Flutter form draws, and that mesh measured against the web's picture (`--pictures`) |
| `tools/render.cjs` | Stills, kit, video, frames, screenshots, `check`, `speed` |
| `tools/check-smooth.cjs` | Steps and jumps in the animation (`--scan`, `--rate`, `--stars`, `--lights`) |
| `tools/gif.cjs` | A looping GIF from numbered frames |
| `tools/contrast.cjs` | How well text would read on a picture, in a chosen part of it |
| `tools/verify-video.cjs` | Plays a video back and compares it with the source |
| `tools/sheet.cjs`, `tools/contact.cjs` | Contact sheets for judging by eye |
| `tools/check-birds.cjs` | The birds: the same moment gives the same flock, loops close, flocks hold together and stay in the frame, what a moment costs, and that the model comes back from frames nobody would ask for (`--engine`, `--pictures`, `--thorough`, `--only=`, `--chaos=`) |
| `out/` | Where the tools write stills, video and check sheets. Not in the repository: make them with the commands above |

After changing anything in `src/`:

```bash
node tools/build.cjs && node tools/check-smooth.cjs --scan && node tools/check-smooth.cjs --stars && node tools/check-smooth.cjs --lights && node tools/render.cjs check
```

After changing the lights' shader or how a bird is drawn, also:

```bash
node tools/flutter-lights.cjs && node tools/flutter-birds.cjs
```

## Not verified

- Nothing was run on a real phone, in Safari or in Firefox. The demo and the example page were run in Chrome only (headless, at desktop size and at 390×844). What the polar lights cost on a phone has not been measured.
- The stars' shimmer was judged from single frames and from numbers (how much each star changes from frame to frame), not by watching it. How it feels over a minute behind real text is for a person to say; `twinkle` is the setting to turn.
- The polar lights were judged from still frames and contact sheets only: not side by side with photographs, and not by someone who has stood under them. Their movement was judged from frames a few seconds apart and from numbers (how much the picture changes from one frame to the next, whether a loop closes), not by watching it play.
- The GIFs that `tools/gif.cjs` writes were decoded in Chrome and compared with their frames. They were not opened in other viewers or uploaded anywhere.
- The Flutter code was not compiled or run: there was no Flutter SDK on the Mac it was written on. That holds for all of it, the polar lights, the flock's flight and the birds' triangles included: about 4,900 lines of Dart written against the JavaScript and read through. Its test compares the Dart with numbers the JavaScript wrote (the sky, the stars, the lights' shader inputs, the flight, the drawn birds, their triangles) and has not been run either. What the two tools above measure is the arithmetic in JavaScript, not what a phone draws. Two parts of the Dart were run after a fashion, each turned into JavaScript line by line by a script: the bird mesh gave the tools' mesh bit for bit for 5,470 birds in eight flocks, and the flight gave the web's flight in 59 flocks, 170 million numbers with none different (a handful of its branches were met by none of those flocks). That shows their arithmetic was carried over, not that the Dart compiles.
- Video was played back in Chrome and read by macOS. It was not uploaded to any social platform, which re-encodes.
- The birds were built from single frames, sheets of frames, real-size crops and numbers (how many are away from the body, how far apart they keep, how far they fly the same way, how fast, how steeply they bank), which do not show motion. The flowing flight was then watched as video by a person, and approved. The looseness added after that (`birdChaos`) has been judged from frames, sheets and numbers only (how many bodies, how many birds in neither part, how soon the parts are one again): whether it reads as a flock coming apart and together, and how much of it is right, is for a person to say, and `birdChaos` is the setting to turn. Whether the flight feels calm over a minute behind real text is for a person to say too; `birdActivity` is the setting for that.
- The birds were drawn in Chrome on one Mac. Their cost on a phone has not been measured.
