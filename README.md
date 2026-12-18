# BeatTrack (app name: TrackBeat)

Live feedback for a conductor: the phone's selfie camera tracks the beat hand, a built-in metronome sets the
tempo, and every beat gets a score for how well the hand's **speed** follows the ideal profile.

## The ideal movement

A frictionless ball oscillating in a parabolic bowl $y = kx^2$. Energy conservation gives the speed along the path,

$$ v = \sqrt{2gk\,(A^2 - x^2)}, $$

so the ball is fastest at the bottom and stops at the turning points. Each bottom passage is placed on a
metronome click. In the small-swing limit the speed in time is

$$ \frac{v(t)}{v_{\max}} = \left|\cos\!\left(\frac{\pi\,(t - t_\text{click})}{T_\text{beat}}\right)\right|. $$

`analysis/ideal_movement.py` integrates the exact equation of motion and draws `analysis/ideal_movement.png`
(steeper bowls only sharpen the peak at the click; speed vs. position is the same semicircle for every bowl).

## Ideal shapes

Speed / peak speed as a function of beat phase $\varphi = (t - t_\text{click})/T$ (period 1, click at $\varphi = 0$).
Every beat is scored against **all** shapes for **both** hands; the live view and the analysis only choose which one to show.

| Shape | Physical picture | Ideal speed |
|---|---|---|
| Swing | ball swinging through a parabolic bowl (small swing) | $\lvert\cos \pi\varphi\rvert$, fastest on the click |
| Bounce | ball bouncing elastically on the beat point under gravity | $1 - 2\lvert\varphi\rvert$, sharp peak on the click |
| Down-up | harmonic down-up stroke, lowest point on the click | $\lvert\sin 2\pi\varphi\rvert$, at rest on the click, fastest between |

## Scoring (per beat)

For every click at $t_k$ with beat interval $T$, take the window $[t_k - T/2,\ t_k + T/2]$:

1. Hand position = mean of wrist, index, pinky and thumb landmarks (MediaPipe Pose), in shoulder widths,
   smoothed (EMA, 35 ms); speed = smoothed finite difference.
2. Normalise the speed by its maximum in the window.
3. **Match %** $= 100 \cdot \max(0,\ 1 - \text{RMS}(v/v_\max - f) / \text{RMS}(1 - f))$ for each shape $f$, locked to the
   click: 0 % means no better than moving at constant speed, 100 % a perfect match.
4. **Timing** = the lag (within ±T/4, 10 ms steps) that best aligns the shape with the measured speed (+ = late). The smoothing and the finite difference delay
   the speed signal by about posTau + speedTau + Δt/2; sample times are shifted back by that before comparing.
   In live mode frame times are the camera's capture timestamps where the browser reports them.
5. Beats whose peak speed is below 0.35 shoulder widths/s count as "no movement" and are not scored.
6. **Analysis summary**: in every stretch of continuous movement the first 2 beats (warm-up) and the last 3 beats
   (stopping) are left out of the averages; they are drawn dashed in the per-beat chart.

Both hands are tracked and scored on every beat. The top-bar button picks what the live display and the
summary use: right (default) → left → both (average of the two). The CSV export always has both hands.

## Using it

* **Live**: *Start camera* → set the tempo with − / + → conduct. The ring shows the average match over the last
  8 beats, the chart shows the ideal speed (teal) against your hand (amber) over the last 3 beats.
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
