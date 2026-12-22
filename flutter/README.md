# TBA Sky in the app (Flutter)

The app's form of the sky model: the same table, the same shaders and a Dart port of the arithmetic. The night's stars, the polar lights and the flock of birds are all here.

**Not compiled, not run.** There is no Flutter or Dart SDK on the Mac this was written on. The Dart (about 4,900 lines) was written against the JavaScript and read through, nothing more. Expect the compiler to find things on the first build. The first step is to make it compile and run the tests, in this folder or in the app: they hold the Dart to numbers the JavaScript wrote, so they say where the port is wrong.

Nothing here has been copied into the app. Do that when the integration is wanted.

## What is here

| File | What |
|---|---|
| `lib/sky/sky_model.dart` | The model: `SkyModel`, `SkyLook`, `SkyView`, `SkyScene`, `SunPosition`, `SkyMoment`, `SkyUniforms`, `SkyStop`, `SkyStars`, `SkyAurora`, `SkyBirds`, `SkyFlockAsk`, `SkyFlockClock`, `skyBirdMesh` |
| `lib/sky/sky_flock.dart` | How the flock flies: `SkyFlock`. Plain arithmetic, no Flutter in it |
| `lib/sky/sky_view.dart` | Widgets and painters: `TbaSky`, `TbaSkyNow`, `SkyShaderPainter`, `SkyGradientPainter`, `SkyStarsPainter`, `SkyAuroraPainter`, `SkyBirdsPainter`, `paintSkyBirds` |
| `lib/sky/sky_table_meta.dart` | Generated: the table's sizes. Must come from the same build as the table |
| `shaders/sky.frag` | Generated: the sky's fragment shader |
| `shaders/aurora.frag` | Generated: the polar lights' fragment shader |
| `assets/sky/sky-table.bin` | Generated: the baked table, 108 KB |
| `test/sky_model_test.dart`, `test/sky_vectors.json` | Checks the Dart against numbers the JavaScript wrote |
| `test/sky_view_test.dart` | Builds and paints the painters and the widget once, and checks that each shader takes the numbers the model packs |
| `pubspec.yaml` | Only so that the tests can be run in this folder. The app does not use it |

The four generated files and the vectors come from `node tools/build.cjs` in the folder above. Always copy them together.

## Trying it here first

With Flutter installed, the tests run in this folder, before anything is copied:

```bash
cd flutter && flutter test
```

It runs two tests. `sky_model_test.dart` holds the Dart to the JavaScript's numbers: what it compares is listed under the next heading. `sky_view_test.dart` builds and paints every painter and the widget once in Flutter's test engine: that they run without an error, that the clock runs when something moves and stands still when nothing does, and that each shader takes exactly as many numbers as the model packs for it (a shader test is skipped where the test run has no shaders). Neither looks at a picture: that is for a device.

**That run is the first time any of this Dart meets a compiler.** What to expect, and how to work through it:

1. **Compile errors first.** Fix them where they are: the Dart is plain and needs nothing beyond Flutter itself. `sky_flock.dart` is the flight line for line from `src/sky-core.js`: correct a type there, but do not reorder or tidy its arithmetic.
2. **Then the numbers.** `sky_model_test.dart` names what differs: a sun position, float 137 of the lights' shader, bird 12 at 12.3 seconds. The JavaScript in `src/sky-core.js` is the reference and has the same parts under the same names (`aurora`, `birds`, `flockAt`, `flockMake`, `starsOf`): read the two side by side and correct the Dart. Never change `sky_vectors.json` by hand: `node tools/build.cjs` writes it, from the JavaScript.
3. **Then the drawing.** `sky_view_test.dart` paints everything once. If it fails where the code looks right, suspect the test: it was written without a compiler too.
4. **Then a device**: the list under To check on a device.

Whatever the first run corrects, correct it in this folder and copy from here, so that the app's copy is never the only right one. When the Dart has compiled and its tests have passed, take the "Not compiled, not run" paragraph above and the matching lines of the main README's Not verified down to what is still true.

Written from memory of Flutter's API, so the first places to look if something does not compile or draws wrong:

- `Canvas.drawVertices(vertices, BlendMode.dst, paint)` with a colour at every corner and no shader on the paint (the birds), and `ui.Vertices.raw` given `sublistView` slices of longer lists;
- the lights' shader reading `FlutterFragCoord()` on a canvas scaled by one over the device pixel ratio, and expecting device pixels of the frame from it;
- `compute` sending a `SkyFlockAsk` to another isolate and getting a whole `SkyFlock` back;
- in the tests: `tester.view`, `markTestSkipped`, and loading a shader inside `tester.runAsync`.

## Putting it in the app

1. Copy `lib/sky/` to the app's `lib/` (for example `lib/core/ui/sky/`), the two shaders to `shaders/`, `assets/sky/sky-table.bin` to `assets/sky/`, and the three files of `test/` to `test/`.
2. In `pubspec.yaml`, under `flutter:`, add the table to `assets:` and the shaders to `shaders:` (add that list if the app has none):

```yaml
flutter:
  assets:
    - assets/sky/sky-table.bin
  shaders:
    - shaders/sky.frag
    - shaders/aurora.frag
```

3. In the two test files, change the imports to the package path, for example `package:your_app/core/ui/sky/sky_model.dart`.
4. Run the tests from the app's root:

```bash
flutter test test/sky_model_test.dart test/sky_view_test.dart
```

The first compares, with the JavaScript:

- sun positions, prepared skies, packed shader inputs, pixels and gradient stops for 7 scenes;
- the stars' dots (how many, where, how large, what colour, how strong) for 8 frames at phone sizes and pixel ratios;
- every number the polar lights' shader takes, for 10 frames (windows and the disc, a loop, a time-lapse pace, a place on the frame, twilight, and a day that has none);
- the birds, for 10 frames: the flight itself at one to three moments (seven numbers a bird, to nine decimal places: the flock is the same numbers in both, or it is another flock), and what is drawn of it (24 numbers a bird);
- the triangles a bird is drawn with, for 12 birds from far and thin to near and wide.

If it fails, the Dart port has a mistake: the JavaScript is the reference. The app can drop a shader it does not use: without `shaders/aurora.frag` in the build there are no lights, and nothing else changes.

## Using it

```dart
final model = await SkyModel.load();                        // once, for example at start-up

TbaSky(model: model, hour: 18.3)                            // a moment of the design day (40° N, equinox)
TbaSky(model: model, hour: 6.2, view: const SkyView(compass: 90))   // looking east at sunrise
TbaSkyNow(model: model, latitude: 52.5, longitude: 13.4)    // the real sky of a place, following the clock
```

- Give the widget a size from outside (`Positioned.fill`, `SizedBox`, `Expanded`).
- `TbaSky` draws with the shader once it has loaded and with a plain gradient until then, or if the shader cannot load. `useShader: false` keeps the gradient.
- The plain gradient has no glow round the sun, and in dome mode it does not show which side the sun is on.
- `SkyLook.tba` is the default look. `SkyLook.measured` is the colour the physics gives. `copyWith` changes single values.
- To animate, change `hour` (or the `SunPosition` in `TbaSky.forSun`) each frame. The model's part costs a few microseconds; the shader's cost is per pixel.
- **Five layers.** The widget is a stack of five, the same five at every hour: the sky, the stars, the polar lights, the birds, the child. Each of the first four has its own `RepaintBoundary`, and a layer with nothing to show has no painter.
- **One clock.** A ticker in `TbaSky` moves the stars' shimmer and the lights at about 30 pictures a second, and the birds at every frame. It runs only while one of those layers has drawn something whose movement can be seen: each painter says so at every paint. It stands still when the device asks for less motion (`MediaQuery.disableAnimations`) and when the route is not showing (the ticker follows `TickerMode`). `shimmer: false` keeps the stars still, `moving: false` the lights and the birds.

## The stars

With the sun down, `TbaSky` and `TbaSkyNow` draw the stars by themselves: a layer of soft dots over the sky, made to sit behind an interface. The folder above explains what they are (a generated field that behaves like the real sky; not the real constellations).

- **Settings** are in the look: `stars` (how deep they go, 0 = none, default 0.7), `twinkle` (how much they shimmer, 0 = still, default 0.6) and `starSize` (the radius of a faint star in device pixels, default 1).

```dart
TbaSky(model: model, hour: 23, look: SkyLook.tba.copyWith(stars: 0.5, twinkle: 0.4))
```

- **A layer of their own**, so the shimmer repaints the dots and the child's repaints leave the sky alone. `SkyStarsPainter` draws every dot as the same small picture, scaled and tinted, in one `drawRawAtlas` call. It works over the shader and over the plain gradient.
- **The shimmer** runs only while there is a star to draw whose shimmer can be seen: not by day, not through bright twilight, and not with `shimmer: false` or `twinkle: 0`.
- **The device pixel ratio.** A star's size and how many stars a frame shows are a matter of device pixels. The widget reads `MediaQuery`'s `devicePixelRatio`; with `SkyModel.stars` or `SkyStarsPainter` used directly, pass it as `pixelRatio`.
- **Following the clock.** `TbaSkyNow` reads the clock every 30 seconds by day (`every`) and every 2 seconds with the sun down (`starEvery`): the stars cross a phone's screen at about a tenth of a pixel a second, so they drift instead of hopping.
- **A fast run.** If the app animates `hour`, pass `trail`: the hours of sky that go by in one frame. Each star is then drawn as a streak that long.
- **The model alone.** `model.starsOf(scene, width, height, pixelRatio: ...)` returns `SkyStars`: seven numbers a dot (x, y, radius, colour, strength). `SunPosition` from `sunPosition` or `sunAt` carries how far the star field has turned.

## The polar lights

Off by default. `aurora` in the look turns them on, and `TbaSky` then draws them over the sky and the stars whenever the sky is dark enough. The folder above explains what they are and how they behave.

```dart
TbaSky(
  model: model,
  hour: 22, latitude: 69, dayOfYear: 355,                    // a polar night
  view: const SkyView(compass: 0),                           // looking north
  look: SkyLook.tba.copyWith(aurora: 0.6),
)

// in a frame that looks anywhere: say where they are to stand
look: SkyLook.tba.copyWith(aurora: 0.8, auroraAt: const Offset(0.3, 0.4))
```

- **How intense: `aurora`**, 0 to 1. 0 is none (the default), 0.5 a clear display, 1 a bright one. The strength counts squared, so the lower half of the range is the gentle half.
- **Where: `auroraAt`**, an `Offset` of two shares of the frame, from its left edge and from its top (`Offset(0.5, 0.4)` is the middle, a little above half way up). The display is turned to stand in the direction that point looks in, whichever way the frame faces, and its main arc is moved until the curtain's lower edge passes through the point. With no place (`null`, the default) they stand towards the pole, so the frame has to look north (south below the equator), and `auroraHeight` says how high: 0 low over the horizon, 1 overhead. `copyWith(noAuroraAt: true)` takes a place away again.
- **The other settings**: `auroraActivity` 0 to 1 (shape, from one quiet arc to folded, rayed bands; default 0.4), `auroraFringe` 0 to 1 (the red above the green and the pink under it; default 0.5), `auroraShift` (km along the arc: another stretch of the folds), `auroraPace` (how fast they move; 1 is as in nature, which is slow; 40 is a time-lapse; 0 is a still).
- **Which pole** comes from the latitude: `TbaSky`'s own, or the one in the `SunPosition` given to `TbaSky.forSun`, which must come from `sunPosition` or `sunAt`.
- **A shader of their own**, `shaders/aurora.frag`, loaded the first time a look asks for them. `TbaSky.auroraShaderAsset` says where it is declared. If it does not load there are no lights, and a line in the debug log says so. There is no plain form of them: `useShader: false` changes the sky under them only.
- **In device pixels.** How fine their rays may be is a matter of pixels, so they are worked out for the frame times `devicePixelRatio` and drawn on a canvas scaled back by it. `SkyAuroraPainter` does that; with `model.aurora` used directly, pass `pixelRatio`.
- **Not the web's blend, and nearly its picture.** The web screens the lights over the picture. A Flutter canvas has that blend too, but pays for it with a copy of the picture every frame. So this shader ends in another step: it gives a colour with an alpha, worked out against the sky the model expects under the lights, which an ordinary `Paint` draws. Over that sky the two ways land on the same picture. `node tools/flutter-lights.cjs` in the folder above draws both in twelve scenes: at night they are the same to one step of 255 everywhere but on the stars; on a star, which this way dims by the lights' strongest colour, they differ by under one step on average and by up to 29 at a single pixel; in twilight, in a frame turned away from the glow, by up to 7, and by more than one step in one or two of a hundred lit pixels.
- **The model alone.** `model.auroraOf(scene, width, height, pixelRatio: ...)` returns `SkyAurora`; `pack()` is the 292 floats the shader takes, in its order.

## The birds

Off by default. `birds` in the look turns them on: a flock over the sky, far away, small, dark against the sky's own light, gone when it is too dark for them. The folder above explains the flight.

```dart
TbaSky(model: model, hour: 18.3, view: const SkyView(compass: 270), look: SkyLook.tba.copyWith(birds: 600))

// a flock kept to the upper left of the frame
look: SkyLook.tba.copyWith(birds: 300, birdAt: const Offset(0.3, 0.25), birdRange: 0.4)
```

- **Where: `birdAt` and `birdRange`.** `birdAt` is an `Offset` of two shares of the frame, from its left edge and from its top: the flock is led through a room round that place, where it still wheels, draws out and breaks. `birdRange` 0 to 1 says how far it roams from its place: 1 (the default) is as far as the frame lets it, 0 as near as a flock can keep. With no place (`null`, the default) it has the whole sky part of the frame, and a `birdRange` under 1 keeps it nearer the middle. A place is where the flock mostly is, not a fence. `copyWith(noBirdAt: true)` takes a place away again.
- **The other settings**: `birds` (how many; up to 2,000), `birdSize` (how near; default 1, 0.25 to 4), `birdActivity` 0 to 1 (how lively; default 0.4), `birdChaos` 0 to 1 (how loose: it thins, parts and closes up again; default 0.5), `birdSeed` (which flock: another whole number is another flight).
- **The flight is the web's, number for number.** `sky_flock.dart` is the JavaScript's flight line for line, in the same order of operations, with the flock's own sine and cosine: additions, multiplications, divisions and square roots only. So the same settings in the same shape of frame give the flock the demo shows. Do not tidy that file up: a flock magnifies the smallest difference. As far as that can be checked without a compiler, it has been: the file, turned into JavaScript line by line by a script that keeps Dart's rules for whole numbers, was flown against `src/sky-core.js` in 59 flocks (windows and the disc, none to 2,000 birds, loops and none, looseness 0, 0.5 and 1, flocks with a place): 170 million numbers, none different. A handful of its branches were met by none of those flocks (the disc's near and far walls, ties in the order of pairing, the rarer side of a few choices): those were read against the JavaScript only.
- **A flock is made once, off the UI's thread.** Making one flies its lead-in, which takes tenths of a second on a laptop and more on a phone. `TbaSky` does it with `compute` in another isolate and draws the birds when the flock is there; until then the layer is empty. A flock is made for each shape of frame, set of settings and length of round, and the last ones flown are kept (no more than eight, and no more than 4,000 birds in all).
- **Each picture after that is on the UI's thread**: the flock's steps since the last picture (fifteen a second) and each bird's shape and tone. In JavaScript on a Mac that is 0.2 ms for 40 birds, 1.0 ms for 800 and 2.5 ms for 2,000; the Dart has not been timed, and a phone is several times slower. Start with a few hundred birds.
- **A frame with no width or no height has no birds.** `SkyModel.flockAsk` gives null for it and no flock is made, so a sky that is folded away costs nothing; the web does the same. A loop length without an end is taken as no loop.
- **Its own clock.** A flock that is new to the widget starts at the start of its round, and the flight does not run on while none of it is drawn (`SkyFlockClock`). Without a loop a round is four minutes, then the flight repeats.
- **Drawn as triangles.** The web works out, for every pixel, how much of it a bird's five strokes cover. A canvas draws triangles whose corners carry a colour, so here a bird is 76 corners and 102 triangles (`skyBirdMesh`), laid out so that they cover what the strokes cover: edges that fade over a pixel, strokes thinner than a pixel drawn faint, the wings weakened where the body is under them. A whole flock goes to the GPU in one `drawVertices` call (three for 2,000 birds). `node tools/flutter-birds.cjs` in the folder above fills those triangles the way a GPU does and holds them to the web's picture in eight flocks: the same ink within 2%, and over the pixels a flock touches a mean difference of 1 to 3.6 steps of 255.
- **In device pixels**, like the lights: how thin a stroke may be is a matter of pixels. `SkyBirdsPainter` scales its canvas; with `model.birds` used directly, pass `pixelRatio` and draw with `paintSkyBirds` on a canvas scaled by one over it.
- **The model alone.** `model.birdsOf(scene, width, height, pixelRatio: ...)` returns `SkyBirds`: 24 numbers a bird (seven points, six half-widths, colour, strength) and where the horizon cuts them off. It makes the flock on the spot if there is none, which holds the caller up: `SkyModel.flockAsk`, `SkyFlockAsk.make` (in an isolate), `SkyModel.keepFlock`, `SkyModel.flockHeld` and `model.birdsFrom` are the pieces `TbaSky` uses instead.

## The app's rules

- **Colours from the app's palette.** The sky's colours are computed, so they do not come from the app's colour constants. One colour is fixed: the ground beyond the horizon, `SkyView.ground`, which defaults to `#1A1E23` as sRGB 0..1. When the horizon is inside the frame, pass the matching palette colour instead of relying on the default.
- **Existing gradients.** This does not replace the app's existing background gradients. Where it should be used is a design decision that has not been made.

## To check on a device

None of this has been on a device. In the order it will come up:

- **That the shaders compile for the app's renderers.** The sky's uses `for` loops with fixed bounds, a local array of 9 floats, and two uniform arrays (`u_sky[144]`, `u_mie[16]`): 688 floats in all, set in declaration order by `SkyUniforms.pack()`. The lights' uses fixed loops, `out` parameters and two uniform arrays (`u_under[16]`, `u_sheet[44]`) that are indexed with loop counters and constants only: 292 floats, set in declaration order by `SkyAurora.pack()`. Every uniform is read, because one that is never read may be dropped and shift the rest.
- **That the picture matches the demo**: same hour, same view, same look. The demo's "Copy these settings" gives the numbers.
- **The frame time while animating at full size.** On a Mac (Apple M5) the sky's shader takes 1.25 ms at 1170×2532 in WebGL; a phone is several times slower. If it is too much, use the gradient, or draw the shader smaller and scale it up.
- **The stars.** That the dots are soft points in the star's own colour: `drawRawAtlas` is used with `BlendMode.modulate`, a white dot picture times each star's colour and strength. That their size is right on the device's screen: the faintest are about one device pixel in radius. And what the shimmer costs. The star layer itself is light (about 770 dots on a phone; working them out takes about half a millisecond in JavaScript on a Mac, and the Dart has not been timed). But with Impeller the sky's full-screen shader under it may be run again for every star picture, 30 times a second. If that is too much on a phone, give the night the plain gradient (`useShader: false`: deep in the night it is nearly the same picture; in twilight it loses the side the sun went down on), or set `shimmer: false`.
- **The polar lights.** That they sit where the demo has them: the shader reads `FlutterFragCoord()` on a canvas scaled by one over the pixel ratio and expects device pixels of the frame from it. That they are light over the sky and not a dark or opaque sheet: the shader gives a colour already multiplied by its alpha, drawn with the default blend. And what they cost: their shader does more for a pixel than the sky's. In WebGL on the same Mac a polar night with the lights takes a little over twice as long as the night without them (5.4 ms a frame against 2.3 at 1170×2532). On a phone, at 30 pictures a second, that may be too much at full size; then set `auroraPace` to 0 or `moving: false`: a still, for which no clock runs.
- **The birds.** That they are small dark birds with soft edges, and nothing else: they are drawn with `Canvas.drawVertices` and `BlendMode.dst`, which with no shader on the paint takes each corner's own colour. That they are cut off at the horizon line where it is inside the frame. How long the first flock takes to appear, and what a frame costs with a few hundred birds and with 2,000: the flight's steps run on the UI's thread.
- **Deep twilight**, the one time lights and birds are in the picture together: the birds are drawn over the lights.

## Not ported

`dayEvents`, `phase`, `pacing`, the CPU picture, `pixelScale` (a small preview of a larger frame; here `pixelRatio` says how fine the screen is) and the page-background helper. The app does not need them to draw. `pacing` (the loop that slows down while the sky is changing) is about forty lines in `src/sky-core.js` if an animated run is wanted in the app.

A loop that closes (`timeLoop`) is in the model and the painters, for whoever exports a video from the app; `TbaSky` itself runs on without one.
