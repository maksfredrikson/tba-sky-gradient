# TBA Sky in the app (Flutter)

The app's form of the sky model: the same table, the same shader and a Dart port of the arithmetic, the night's stars included.

**Not compiled, not run.** There is no Flutter or Dart SDK on the Mac this was written on. The Dart was written against the JavaScript and read through, nothing more. The first step in the app is to run the test below.

Nothing here has been copied into the app. Do that when the integration is wanted.

## What is here

| File | What |
|---|---|
| `lib/sky/sky_model.dart` | The model: `SkyModel`, `SkyLook`, `SkyView`, `SkyScene`, `SunPosition`, `SkyMoment`, `SkyUniforms`, `SkyStop`, `SkyStars` |
| `lib/sky/sky_view.dart` | Widgets and painters: `TbaSky`, `TbaSkyNow`, `SkyShaderPainter`, `SkyGradientPainter`, `SkyStarsPainter` |
| `lib/sky/sky_table_meta.dart` | Generated: the table's sizes. Must come from the same build as the table |
| `shaders/sky.frag` | Generated: the fragment shader |
| `assets/sky/sky-table.bin` | Generated: the baked table, 108 KB |
| `test/sky_model_test.dart`, `test/sky_vectors.json` | Checks the Dart against numbers the JavaScript wrote |

The three generated files and the vectors come from `node tools/build.cjs` in the folder above. Always copy them together.

## Putting it in the app

1. Copy `lib/sky/` to the app's `lib/` (for example `lib/core/ui/sky/`), `shaders/sky.frag` to `shaders/`, `assets/sky/sky-table.bin` to `assets/sky/`, and the two test files to `test/`.
2. In `pubspec.yaml`, under `flutter:`, add the table to `assets:` and the shader to `shaders:` (add that list if the app has none):

```yaml
flutter:
  assets:
    - assets/sky/sky-table.bin
  shaders:
    - shaders/sky.frag
```

3. In `test/sky_model_test.dart`, change the import to the package path, for example `package:your_app/core/ui/sky/sky_model.dart`.
4. Run the test from the app's root:

```bash
flutter test test/sky_model_test.dart
```

It compares sun positions, prepared skies, packed shader inputs, pixels and gradient stops for 7 scenes with the JavaScript, and the stars' dots (how many, where, how large, what colour, how strong) for 8 frames at phone sizes and pixel ratios. If it fails, the Dart port has a mistake: the JavaScript is the reference.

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

## The stars

With the sun down, `TbaSky` and `TbaSkyNow` draw the stars by themselves: a layer of soft dots over the sky, made to sit behind an interface. The folder above explains what they are (a generated field that behaves like the real sky; not the real constellations).

- **Settings** are in the look: `stars` (how deep they go, 0 = none, default 0.7), `twinkle` (how much they shimmer, 0 = still, default 0.6) and `starSize` (the radius of a faint star in device pixels, default 1).

```dart
TbaSky(model: model, hour: 23, look: SkyLook.tba.copyWith(stars: 0.5, twinkle: 0.4))
```

- **A layer of their own.** The widget is a stack of three: the sky, the stars, the child. Each of the first two has its own `RepaintBoundary`, so the shimmer repaints the dots and the child's repaints leave the sky alone. `SkyStarsPainter` draws every dot as the same small picture, scaled and tinted, in one `drawRawAtlas` call. It works over the shader and over the plain gradient.
- **The shimmer's clock.** A ticker in `TbaSky`, at about 30 pictures a second. It runs only while there is a star to draw whose shimmer can be seen: not by day, not through bright twilight. It also stands still with `shimmer: false`, with `twinkle: 0`, when the device asks for less motion (`MediaQuery.disableAnimations`), and when the route is not showing (the ticker follows `TickerMode`).
- **The device pixel ratio.** A star's size and how many stars a frame shows are a matter of device pixels. The widget reads `MediaQuery`'s `devicePixelRatio`; with `SkyModel.stars` or `SkyStarsPainter` used directly, pass it as `pixelRatio`.
- **Following the clock.** `TbaSkyNow` reads the clock every 30 seconds by day (`every`) and every 2 seconds with the sun down (`starEvery`): the stars cross a phone's screen at about a tenth of a pixel a second, so they drift instead of hopping.
- **A fast run.** If the app animates `hour`, pass `trail`: the hours of sky that go by in one frame. Each star is then drawn as a streak that long.
- **The model alone.** `model.starsOf(scene, width, height, pixelRatio: ...)` returns `SkyStars`: seven numbers a dot (x, y, radius, colour, strength). `SunPosition` from `sunPosition` or `sunAt` carries how far the star field has turned.

## The app's rules

- **Colours from the app's palette.** The sky's colours are computed, so they do not come from the app's colour constants. One colour is fixed: the ground beyond the horizon, `SkyView.ground`, which defaults to `#1A1E23` as sRGB 0..1. When the horizon is inside the frame, pass the matching palette colour instead of relying on the default.
- **Existing gradients.** This does not replace the app's existing background gradients. Where it should be used is a design decision that has not been made.

## To check on a device

- That the shader compiles for the app's renderers. It uses `for` loops with fixed bounds, a local array of 9 floats, and two uniform arrays (`u_sky[144]`, `u_mie[16]`): 688 floats in all, set in declaration order by `SkyUniforms.pack()`.
- The frame time while animating at full size. On a Mac (Apple M5) the same shader takes 1.25 ms at 1170×2532 in WebGL; a phone is several times slower. If it is too much, use the gradient, or draw the shader smaller and scale it up.
- That the picture matches the demo: same hour, same view, same look.
- The stars. That the dots are soft points in the star's own colour: `drawRawAtlas` is used with `BlendMode.modulate`, a white dot picture times each star's colour and strength. That their size is right on the device's screen: the faintest are about one device pixel in radius. And what the shimmer costs. The star layer itself is light (about 770 dots on a phone; working them out takes about half a millisecond in JavaScript on a Mac, and the Dart has not been timed). But with Impeller the sky's full-screen shader under it may be run again for every star picture, 30 times a second. If that is too much on a phone, give the night the plain gradient (`useShader: false`: deep in the night it is nearly the same picture; in twilight it loses the side the sun went down on), or set `shimmer: false`.

## Not ported

The polar lights: the look's `aurora` settings exist only on the web so far, and here the sky is drawn without them. They are a third pass with a shader of their own (`AURORA_SHADER` in `src/sky-gl.js`: plain GLSL with fixed loops, not yet tried as a Flutter fragment shader), fed by `aurora()` in `src/sky-core.js`.

`dayEvents`, `phase`, `pacing`, the CPU picture, `pixelScale` (a small preview of a larger frame; here `pixelRatio` says how fine the screen is) and the page-background helper. The app does not need them to draw. `pacing` (the loop that slows down while the sky is changing) is about forty lines in `src/sky-core.js` if an animated run is wanted in the app.

The birds: the look's `birds` settings exist only on the web so far, and here the sky is drawn without them. The flock is plain arithmetic in `src/sky-core.js` (`flockPath`, `flockMake`, `flockStep`, `flockPairs`, `flockAt`: additions, multiplications, divisions and square roots only, so Dart's doubles would give the same flock). `birds` turns it into what is drawn, 24 numbers a bird, which a painter can draw over the sky and the stars. See The birds in the folder above.
