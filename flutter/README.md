# TBA Sky in the app (Flutter)

The app's form of the sky model: the same table, the same shader and a Dart port of the arithmetic.

**Not compiled, not run.** There is no Flutter or Dart SDK on the Mac this was written on. The Dart was written against the JavaScript and read through, nothing more. The first step in the app is to run the test below.

Nothing here has been copied into the app. Do that when the integration is wanted.

## What is here

| File | What |
|---|---|
| `lib/sky/sky_model.dart` | The model: `SkyModel`, `SkyLook`, `SkyView`, `SkyScene`, `SunPosition`, `SkyMoment`, `SkyUniforms`, `SkyStop` |
| `lib/sky/sky_view.dart` | Widgets and painters: `TbaSky`, `TbaSkyNow`, `SkyShaderPainter`, `SkyGradientPainter` |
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

It compares sun positions, prepared skies, packed shader inputs, pixels and gradient stops for 7 scenes with the JavaScript. If it fails, the Dart port has a mistake: the JavaScript is the reference.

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

## The app's rules

- **Colours from the app's palette.** The sky's colours are computed, so they do not come from the app's colour constants. One colour is fixed: the ground beyond the horizon, `SkyView.ground`, which defaults to `#1A1E23` as sRGB 0..1. When the horizon is inside the frame, pass the matching palette colour instead of relying on the default.
- **Existing gradients.** This does not replace the app's existing background gradients. Where it should be used is a design decision that has not been made.

## To check on a device

- That the shader compiles for the app's renderers. It uses `for` loops with fixed bounds, a local array of 9 floats, and two uniform arrays (`u_sky[144]`, `u_mie[16]`): 688 floats in all, set in declaration order by `SkyUniforms.pack()`.
- The frame time while animating at full size. On a Mac (Apple M5) the same shader takes 1.25 ms at 1170×2532 in WebGL; a phone is several times slower. If it is too much, use the gradient, or draw the shader smaller and scale it up.
- That the picture matches the demo: same hour, same view, same look.

## Not ported

`dayEvents`, `phase`, `pacing` and the CPU picture. The app does not need them to draw. `pacing` (the loop that slows down while the sky is changing) is about forty lines in `src/sky-core.js` if an animated run is wanted in the app.
