# BeatTrack (app name: TrackBeat)

Live feedback for a conductor: the phone's selfie camera tracks the beat hand, a built-in metronome sets the
tempo, and every beat gets a score for how well the hand's **position** over time (plus, in the score only, its
speed) follows an ideal curve. The live chart shows position only.

## The ideal movement

A frictionless ball oscillating in a parabolic bowl $y = kx^2$. Energy conservation gives the speed along the path,

$$ v = \sqrt{2gk\,(A^2 - x^2)}, $$

so the ball is fastest at the bottom and stops at the turning points. Each bottom passage is placed on a
metronome click. In the small-swing limit the speed in time is

$$ \frac{v(t)}{v_{\max}} = \left|\cos\!\left(\frac{\pi\,(t - t_\text{click})}{T_\text{beat}}\right)\right|. $$

`analysis/ideal_movement.py` integrates the exact equation of motion and draws `analysis/ideal_movement.png`
(steeper bowls only sharpen the peak at the click; speed vs. position is the same semicircle for every bowl).

## Ideal shapes

Beat phase $\varphi = (t - t_\text{click})/T$, click at $\varphi = 0$. Each shape is an ideal **position** curve
$f(\varphi)$ for one coordinate; its matching speed profile is $|f'|/\max|f'|$.
Every beat is scored against **all** shapes for **both** hands; the live view and the analysis only choose which one to show.

| Shape | Physical picture | Coordinate | Ideal position $f(\varphi)$ | Speed $\lvert f'\rvert$ (normalised) |
|---|---|---|---|---|
| Swing | ball rolling in a bowl | sideways | $\sin \pi\varphi$ (2-beat period, direction free) | $\lvert\cos \pi\varphi\rvert$ |
| Bounce | ball bouncing on the beat point under gravity | height | $4\lvert\varphi\rvert(1-\lvert\varphi\rvert)$, sharp bottom on the click | $1 - 2\lvert\varphi\rvert$ |
| Down-up | harmonic down-up stroke | height | $(1-\cos 2\pi\varphi)/2$, rounded bottom on the click | $\lvert\sin 2\pi\varphi\rvert$ |

## Scoring (per beat)

Hand position = mean of wrist, index, pinky and thumb landmarks (MediaPipe Pose), in shoulder widths, smoothed
(EMA, 20 ms). Everything is **relative**: amplitude and offset of the hand's movement never enter the score.

1. **Position match** $= 100\,r^2$ (0 if $r<0$), where $r$ is the correlation between the measured coordinate and
   $f$ over the window (1 beat, 2 beats for swing), after removing a straight line in time from both, so slow
   drift of the hand is not penalised. It is the share of the hand's movement that the ideal curve explains.
2. **Speed match** $= 100 \cdot \max(0,\ 1 - \text{RMS}(v/v_\max - |f'|)/\text{RMS}(1 - |f'|))$ over the one-beat
   window (speed EMA 35 ms on top).
3. **Match %** $= 0.5\,\cdot$ position match $+ 0.5\,\cdot$ speed match (`CFG.wPos`). The CSV has all three.
4. **Timing** = the lag (within ±T/4, 10 ms steps) that maximises the position correlation (+ = late). Sample
   times are shifted back by the filter delay first; in live mode frame times are the camera's capture timestamps
   where the browser reports them.
5. A beat where the hand moves less than 0.12 shoulder widths both up-down and sideways is "no movement".
6. **Analysis summary**: in every stretch of continuous movement the first 2 beats (warm-up) and the last 3 beats
   (stopping) are left out of the averages; they are drawn dashed in the per-beat chart.
7. The live score appears one beat after each click (swing needs the following half beat).

Both hands are tracked and scored on every beat. The top-bar button picks what the live display and the
summary use: right (default) → left → both (average of the two). The CSV export always has both hands.

## Using it

* **Live**: *Start camera* → set the tempo with − / + → conduct. The ring shows the average match over the last
  8 beats, the chart shows the ideal position (teal: height, or sideways for swing) against your hand, each scaled to its own range, over the last 3 beats.
* **Record**: the red button records the camera and all tracking data; stopping opens the analysis: match per
  beat, timing per beat, beat detail, and the recording. Tap a bar to jump to that beat. *Export CSV* saves the
  per-beat table.
* **Ideal shape**: the *Ideal* button in the top bar switches swing → bounce → down-up at any time, also while
  recording. The analysis shows the average match for every shape side by side; tap one to see its per-beat bars.
* **Analyze a video**: load an existing recording that has an audible metronome. The clicks are detected from
  the audio track (onset detection + least-squares fit of a regular grid), then the same analysis runs.

URL options: `?model=full` (larger, more accurate pose model; default is the fast lite model), `?delegate=cpu`, `?bpm=72`, `?rate=0.5` (playback rate for
video analysis).

## Running it

The app is static files in `web/` (`@mediapipe/tasks-vision` npm package (version 1.4.0 as installed), WASM and the pose model are vendored,
no internet needed after loading). The camera needs a secure context:

* **Mac**: `cd web && python3 -m http.server 8000`, then open <http://localhost:8000> in Chrome or Safari.
* **iPhone**: open https://jonathanrenusch.github.io/BeatTrack/ (GitHub Pages, deployed by `.github/workflows/pages.yml` on every push to main) in **Safari**, allow the camera, then Share → *Add to Home Screen*.
  The icon then launches it full-screen like an app. If the click is silent, switch the iPhone out of
  silent mode and turn the volume up.

## Layout

```
web/        the app (index.html, style.css, app.js, vendor/)
analysis/   ideal-movement model and figure
test/       headless-Chrome end-to-end test on a sample video
```
