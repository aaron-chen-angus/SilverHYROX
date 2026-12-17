# Silver HYROX Home Challenge: Scientific and Technical Manual

**Version 1.4.0** · Camera-based, 60-second, two-station seated functional-fitness challenge with biomechanical analysis and a live analytics dashboard.

**An independent senior fitness challenge. Not affiliated with HYROX.**

> **Silver HYROX is a computer-vision-assisted fitness and functional-performance application. It is not a medical device and is not a diagnostic tool.** All outputs are automated movement counts and derived estimates intended for fitness, wellness, engagement, education and research-support use. They have **not** been clinically validated.

| Resource | Link |
|---|---|
| Application (GitHub Pages) | https://aaron-chen-angus.github.io/SilverHYROX/ |
| Source repository | https://github.com/aaron-chen-angus/SilverHYROX |
| R Shiny dashboard (legacy, reads the first sheet tab) | https://intellicare.shinyapps.io/SilverHyroxDashboard/ |
| Live results sheet | https://docs.google.com/spreadsheets/d/1P-09DEozBacsb7OGXcxDaReKPsnWeIlWjnaUUzjlMvE/ |

---

## Contents

1. [Overview](#1-overview)
2. [Release history](#2-release-history)
3. [System architecture](#3-system-architecture)
4. [Deployment and setup](#4-deployment-and-setup)
5. [Participant and operator protocol](#5-participant-and-operator-protocol)
6. [Computer-vision pipeline](#6-computer-vision-pipeline)
7. [Station 1: Wall Balls](#7-station-1-wall-balls)
8. [Station 2: Sled Pull](#8-station-2-sled-pull)
9. [Biomechanical analysis](#9-biomechanical-analysis)
10. [Scoring, fitness profile and the Performance Report](#10-scoring-fitness-profile-and-the-performance-report)
11. [Data model and data dictionary](#11-data-model-and-data-dictionary)
12. [Google Sheets integration and Apps Script](#12-google-sheets-integration-and-apps-script)
13. [Analytics dashboard (Dashboard tab)](#13-analytics-dashboard-dashboard-tab)
14. [Statistical analysis guidance](#14-statistical-analysis-guidance)
15. [R and R Shiny integration](#15-r-and-r-shiny-integration)
16. [Configuration and tuning reference](#16-configuration-and-tuning-reference)
17. [Diagnostics and debug mode](#17-diagnostics-and-debug-mode)
18. [Scientific considerations and limitations](#18-scientific-considerations-and-limitations)
19. [Validation roadmap](#19-validation-roadmap)
20. [Data quality](#20-data-quality)
21. [Privacy and ethics](#21-privacy-and-ethics)
22. [Troubleshooting](#22-troubleshooting)
23. [References](#23-references)

---

## 1. Overview

### 1.1 Purpose
Silver HYROX Home Challenge gives older adults and community fitness programmes an engaging, low-equipment challenge in which repetitions are counted automatically from a phone or tablet camera, removing the need for manual counting. A single front-facing camera also yields a set of biomechanical estimates (power, joint range of motion, symmetry, fatigue) that are reported to the participant and, since v1.4, exported to a shared sheet for population-level analytics.

### 1.2 Intended users
- Older adults and active-ageing programmes
- Community health, fitness-engagement and research-support initiatives
- Screening and demonstration events; teaching of applied computer vision

An **operator** runs the session; the **participant** performs the exercises. The operator never needs to touch the phone once the session has started.

### 1.3 The two stations

| | Station 1: **Wall Balls** | Station 2: **Sled Pull** |
|---|---|---|
| Movement | Seated, imaginary ball at the chest. Stand up while pushing the ball up, sit back down. | Seated, imaginary rope tied to a heavy sled. Pull it towards you hand over hand. |
| What counts as 1 rep | Head rises from the participant's own calibrated seated height to about 65% of the way up to their calibrated standing height. | Each pull by the left hand and each pull by the right hand: the hand moves back toward the body and then forward again, whatever the range of motion. |
| Duration | 30 s | 30 s |
| Calibration | 3 guided steps (sit, stand, sit) | 1-second arms check, no pose calibration |
| Camera | Front-facing, portrait, 1.5 to 2 m | Same position, nobody moves the phone |

`totalScore = Wall Balls reps + Sled Pull reps`.

### 1.4 Design principles
1. **Personal calibration, lenient counting.** Thresholds are measured on each participant rather than fixed, and the counting rules are deliberately tolerant so that genuine effort is counted.
2. **Analysis is separated from counting.** Biomechanical metrics are reported only; they never gate a rep.
3. **Local processing.** Pose estimation runs on the device. Video is never recorded or uploaded.
4. **Backward-compatible data.** The original 18 exported fields are unchanged. New data are added as additional columns.

### 1.5 Operator-visible features
Portrait stream negotiation, FIT/FILL and WIDE camera controls, a lenient positional check with a live checklist, a guided calibration, a 3-2-1-GO countdown, a live HUD (timer ring, repetition counter, Wall Balls height gauge, Sled Pull L/R meters), a minimal interstitial between stations, a printable and downloadable Performance Report, and a Google Sheets Dashboard.

---

## 2. Release history

| Version | Summary |
|---|---|
| 1.0.0 | Side-on Sit-to-Stand and Seated Row. Moving-average smoothing. Results to localStorage and Google Sheets (18 fields). |
| 1.1.0 | Wall Balls and Sled Pull (side-on). Video/canvas coordinate mapping fixed, One-Euro filtering, single-subject lock, positional check, biomechanics panel, TRON UI. |
| 1.2.0 | **Front-facing** setup for both stations. Head-height counting calibrated per participant. Two-sided Sled Pull. 3D-landmark biomechanics. End-of-challenge Performance Report with charts, insights, print and JSON export. |
| 1.3.0 | Portrait camera stream negotiation. Three-step visible Wall Balls calibration with lenient counting (65% of the way up). Calibration-free Sled Pull with independent per-hand counting. Debug frame log. |
| 1.4.0 | **Google Sheets extension**: 69 additional columns (app version and biomechanics). Apps Script webhook that preserves columns A to R. New **Dashboard** tab. Reference list and manual rewritten. |

Names retained for backward compatibility: file names `sit-to-stand.js` (Wall Balls) and `seated-row.js` (Sled Pull); state keys `sitToStand` / `seatedRow`; export prefixes `sts*` (Wall Balls) and `row*` (Sled Pull).

> **Comparability warning.** The movements and counting rules changed between releases. Counts from v1.0, v1.1, v1.2 and v1.3+ are **not directly comparable**. Filter by the `appVersion` column (blank = legacy) before analysing.

---

## 3. System architecture

### 3.1 Data pipeline

```
Participant (seated, facing the camera)
      │
      ▼
Phone / tablet camera ── getUserMedia (rear camera, portrait negotiated) ── on-device only
      │  raw frames, never stored or uploaded
      ▼
MediaPipe Tasks Vision PoseLandmarker (VIDEO mode, 2 poses, GPU/WASM, "lite" or "full")
      │  33 image landmarks (normalised x, y, z, visibility) + 33 world landmarks (metres)
      ▼
pose-engine.js: frame-synchronised processing
      │  subject lock · One-Euro filtering · contain/cover coordinate mapping · skeleton overlay
      ▼
Station logic (sit-to-stand.js / seated-row.js)
      │  calibration · state machines · repetition counting · live HUD
      ▼
biomech.js: per-frame samples → per-rep and per-session metrics
      │
      ├──► Station results {reps, elapsed, timing, consistency}  ──► results.js
      │                                                              ├─► localStorage  silverHyrox_results
      │                                                              └─► Google Sheets (18 base fields + biomech columns)
      └──► Biomechanics summary ──► Performance Report (screen / print / JSON)
                                    └─► localStorage silverHyrox_biomech_v2
Google Sheet ──► Apps Script (doPost, Dashboard) ──► Dashboard tab / R / R Shiny
```

### 3.2 Modules

| File | Responsibility |
|---|---|
| `index.html` | Entry point. Loads scripts in order with `?v=` cache-busters. |
| `config.js` | All thresholds, durations, model variant, positional-check limits, insight thresholds, webhook URL. |
| `pose-engine.js` | `OneEuroFilter`, `LandmarkSmoother`, `PoseEngine` (model, portrait stream negotiation, WIDE, coordinate mapping, subject lock, drawing), `PositionChecker`, `PoseUtils`. |
| `biomech.js` | `BioMath`, `WallBallsBiomech`, `SledPullBiomech`, `BiomechStore`, `BiomechExport` (flat Sheets columns), `BiomechInsights`, `BiomechView` (HTML and canvas charts). |
| `sit-to-stand.js` | `SitToStandStation`: Wall Balls calibration and counting. |
| `seated-row.js` | `SeatedRowStation`: Sled Pull arms check and counting. |
| `results.js` | Session object, localStorage history, fitness profile, Google Sheets payload. |
| `app.js` | UI controller (ES module): screens, live session, report, modals. |
| `styles.css` | TRON theme, responsive layout, print stylesheet. |
| `apps-script/Code.gs` | Google Apps Script: webhook, header management, Dashboard builder. |
| `assets/` | Station icons and home-page cover image. |

Scripts are loaded in this order: `config.js`, `pose-engine.js`, `biomech.js`, `sit-to-stand.js`, `seated-row.js`, `results.js`, then `app.js` (module). The first six are plain scripts that expose globals.

### 3.3 Where processing happens
Camera capture, pose inference, filtering, counting, biomechanics and the report all run in the browser on the participant's device. Only the flat numeric result (§11) leaves the device, and only when a webhook URL is configured.

---

## 4. Deployment and setup

### 4.1 Browser and device requirements
A modern browser with WebGL/GPU and WebAssembly (Chrome 90+, Safari 15+, Edge 90+), a camera, and **HTTPS or localhost** (required for camera access). A mid-range phone is sufficient with the `lite` model (≥ 20 fps target).

### 4.2 GitHub Pages
Push the repository contents. Settings, Pages, Deploy from branch, `main`, root. All paths are relative and there is no build step. Every script and stylesheet URL carries `?v=<version>` so a new release bypasses cached files.

### 4.3 Running locally
```bash
python -m http.server 8000      # or: npx serve .
```
Open `http://localhost:8000` on the same machine (camera access is allowed on localhost).

### 4.4 Camera placement (both stations; nobody moves the phone)

```
        participant, seated, FACING the camera
                    [chair, centred]
                          |
                    1.5 – 2.0 m   (about 1.0 – 1.3 m on WIDE)
                          |
                  [ phone, UPRIGHT (portrait) ]
         0.6 – 1.0 m off the floor, tilted to show the whole body
```
Station 1 needs the head and feet in frame while **standing**. Station 2 needs the head, both arms and both hands. A front-facing setup needs far less floor space than a side-on setup.

### 4.5 Release checklist
1. Update `CONFIG.app.version` and the `?v=` strings in `index.html`.
2. Commit and push; confirm the footer shows the new version.
3. If the export schema changed, update `apps-script/Code.gs` and create a **new deployment version** (§12.5).

---

## 5. Participant and operator protocol

1. **Details.** Name or nickname, gender, age. Optional, device-only: body weight (kg), height (cm), chair seat height (cm, default 45). These optional values enable power in watts and an equation-based power estimate, are kept in memory and in the on-device biomechanics store, and are **never sent to Google Sheets**.
2. **Safety check.** Stable chair with a backrest and no armrests, non-slip surface, clear space, camera operator clear of the exercise area.
3. **Instructions** for the selected station.
4. **Camera and positional check** (§5.1).
5. **Calibration** (§7.2 or §8.2) and **3-2-1-GO** countdown.
6. **30-second test.** The operator can press STOP (recorded as a manual stop).
7. **Interstitial** after station 1: rep count only (L and R for Sled Pull), buttons NEXT, Redo, Dashboard.
8. **Performance Report** after both stations (§10.3), then SAVE RESULTS.

Stations may be done in either order. Each can be redone from the dashboard or interstitial.

### 5.1 Positional check ("Face the camera")
Evaluated on the locked subject every frame. A checklist shows each item and one guidance message. START is enabled when all *block* checks pass in at least 70% of frames over a rolling 1.0 s window (with hysteresis). **Start anyway** appears after 6 s.

| Check | Wall Balls | Sled Pull | Type |
|---|---|---|---|
| Person detected | ✔ | ✔ | block |
| Key landmarks (visibility > 0.5) | nose, both shoulders, both hips, both knees (ankles optional) | both shoulders, elbows, wrists (hips optional) | block |
| Size | nose to lowest visible ankle/knee = 0.25 to 0.75 of frame height | nose to hip-mid ≥ 0.15 | block |
| Headroom (seated nose y) | ≥ 0.18 | ≥ 0.08 | block |
| Centred (hip-mid x) | 0.15 to 0.85 | 0.15 to 0.85 | block |
| Facing camera (shoulder width / torso length, px) | ≥ 0.40 | ≥ 0.40 | warn |
| Portrait picture | landscape-stream tip | landscape-stream tip | warn |
| Lighting (mean landmark visibility) | ≥ 0.6 | ≥ 0.6 | warn |

A dashed target box is drawn on the video. All limits are in `CONFIG.positioning`.

---

## 6. Computer-vision pipeline

### 6.1 Pose estimation
MediaPipe Tasks Vision `0.10.18` (WASM from jsDelivr) runs the BlazePose-family PoseLandmarker (Bazarevsky et al., 2020) in `VIDEO` mode with `numPoses = 2` and detection, presence and tracking confidence 0.60. `modelVariant: 'lite'` (default) favours speed; `'full'` improves arm accuracy at lower frame rate. Each frame yields 33 **image landmarks** (normalised x, y; relative z; visibility) and 33 **world landmarks** (metres, origin at the hip midpoint, approximate depth).

### 6.2 Portrait stream negotiation
Browsers sometimes return a landscape 16:9 picture on a portrait phone, which leaves a thin strip with black bars and crops the head when standing. `_openBestStream()` tries, in order: 9:16 ideal, exact 9:16, 1080×1920, swapped 1280×720 (some Android builds read width/height in sensor orientation), 3:4, and finally 4:3 (taller than 16:9). It accepts the first stream whose orientation matches the screen and otherwise falls back to the tallest picture seen (5 s cap). WIDE uses the same routine. If only landscape is available a warn-only tip is shown. On the first START tap the app requests fullscreen and a portrait lock (Android; iOS ignores both). If the phone is rotated while positioning, the stream is renegotiated after 500 ms, never during calibration or a test.

### 6.3 Coordinate mapping and overlay accuracy
The canvas is sized to the container times `devicePixelRatio`. `syncCanvas()` computes the exact transform from normalised video coordinates to screen pixels for `contain` and `cover` fits, and `toScreen()` is the only path used for drawing. The CSS `object-fit` and the mapping are set by one function, so they cannot disagree. Detection and drawing occur inside the same `requestVideoFrameCallback`, so the overlay is always drawn on the frame it was computed from.

### 6.4 Temporal filtering
A **One-Euro filter** (Casiez et al., 2012) is applied per landmark and axis to image and world landmarks (`minCutoff 1.2`, `beta 0.08`, `dCutoff 1.0`). The filter has a speed-adaptive cut-off, so it removes jitter at rest without adding lag during fast movement. Image coordinates are filtered in pixel units and world coordinates in millimetres so that `beta` responds to real speed.

### 6.5 Single-subject lock
At calibration start the pose with the largest bounding box nearest the frame centre is locked. On each later frame the pose whose hip-midpoint is nearest the locked subject's last hip-midpoint is used (maximum jump 0.30 of the frame). Other people are ignored. Loss of the subject for longer than 750 ms shows "Tracking lost — stay in frame".

### 6.6 Metric scale
The metres-per-pixel scale `mPerPx` is the mean of the median `worldShoulderWidth / pixelShoulderWidth` and `worldHipWidth / pixelHipWidth` measured during the seated calibration (Wall Balls) or arms check (Sled Pull). Both widths lie in the frontal plane facing the camera. If world landmarks are unavailable a nominal fallback is used and the report flags the scale as estimated.

### 6.7 Geometry conventions
- 2D lengths and angles are computed in **pixel space** (`x·videoWidth`, `y·videoHeight`) so the 9:16 aspect ratio does not distort them.
- 3D angles use world landmarks.
- Image y increases downward, so **standing = smaller head y**.

---

## 7. Station 1: Wall Balls

### 7.1 Principle
A rep is the head rising from seated height to the vicinity of standing height. Both heights are measured on the participant. There is no arms-up gate and no joint-angle gate, so counting is robust to arm style and body size.

### 7.2 Calibration (three visible steps)
Each step is a large card ("STEP n OF 3") with a progress ring, a beep and an optional spoken prompt (`CONFIG.voicePrompts`).

| Step | Prompt | Rule |
|---|---|---|
| 1 | **SIT BACK & HOLD STILL** with a visible 3-2-1 | At least 3.0 s. `seatedHeadY` and seated shoulder-mid y are the medians of the last 1.5 s. Extends to 8 s until the head is detected in ≥ 60% of frames. |
| 2 | **STAND UP TALL** | Stand detected when head y rises ≥ 0.04 of frame height. Then 1.0 s is recorded and `standingHeadY` is the 20th percentile of head y (the highest values). No stability requirement. Timeout 12 s: if a rise ≥ 0.04 was seen the highest point reached is used, otherwise RETRY. |
| 3 | **SIT BACK DOWN** | Completes when the head is back in the seated band (or after 4 s). |

If `seated − standing < 0.04` the app shows "Stand up fully — make sure your head stays in view" with RETRY.

### 7.3 Head signal
`nose.y` when nose visibility ≥ 0.4. Otherwise shoulder-mid y is mapped into head space using the calibrated seated and standing shoulder positions: `headEq = seatedHead − (seatedSh − sh) · (range / (seatedSh − standingSh))`. Otherwise the last value is held. A rep therefore still counts if the head leaves the top of the frame.

### 7.4 Counting
With `range = seatedHeadY − standingHeadY`:
- `topLine = standingHeadY + 0.35 · range` (65% of the way up counts)
- `bottomLine = seatedHeadY − 0.30 · range` (re-arm in the lower 30% band)

State machine (persistence 100 ms, minimum 600 ms between reps): `UNKNOWN → DOWN` (head ≥ bottomLine) `→ UP` (head ≤ topLine, **rep counted**) `→ DOWN` (head ≥ bottomLine).

Partial rises are logged for the report only; there is no on-screen cue.

**Adaptation in the easier direction only.** After each counted rep the seated and standing lines may blend toward the observed extremes (α 0.2). If two consecutive rises peak within 50% of the range below `topLine` without reaching it, the standing line is lowered toward their mean peak (α 0.5). Total lowering is capped at 30% of the calibrated range and the top line never rises above the calibrated standing height.

### 7.5 Live feedback
STAND (green) and SIT (cyan) dashed lines, a glowing head marker, and a right-edge height gauge that flashes on each count.

---

## 8. Station 2: Sled Pull

### 8.1 Rule
Every pull by the left hand counts 1 and every pull by the right hand counts 1. A pull is the hand moving back toward the body and then forward again, regardless of range of motion. There is no alternation requirement and no rejection of simultaneous pulls (both hands together = 2 reps).

### 8.2 Arms check (replaces calibration)
"Sit facing the camera: show both arms (shoulders, elbows, hands)." Passes when both shoulders, elbows and wrists have visibility ≥ 0.5 in ≥ 70% of frames over 1.0 s, with a green tick on each detected joint. After 6 s it proceeds with a warning. No pose is required. The check only records shoulder width in pixels (`SW`), the biomechanics scale and the world torso length.

### 8.3 Self-normalising motion signal
For each hand, four raw cues are computed each frame where **larger = more pulled back**:

| Cue | Formula | Weight | Min range |
|---|---|---|---|
| `c1` upper-arm length | 2D distance (shoulder, elbow) / SW | 0.35 | 0.08 |
| `c2` wrist depth | −(world shoulder.z − world wrist.z) | 0.25 | 0.04 m |
| `c3` hand size | −(2D hand size / SW), hand size = wrist→index + wrist→pinky | 0.20 | 0.03 |
| `c4` wrist drop | (wrist.y − shoulder.y) / SW | 0.20 | 0.08 |

Front-on, an arm pointing at the camera is foreshortened (short upper arm), the hand is larger and nearer, and the wrist is high. Pulled back, the elbow drops beside the torso, the hand recedes and the wrist drops. Each cue is rescaled `n = (c − min)/(max − min)` over the last 2.5 s and participates only if its range is large enough and its landmarks have visibility ≥ 0.35. `p` is the weighted mean of the participating cues (weights renormalised) after One-Euro filtering. If no cue participates the hand is idle: `p` is held and nothing counts.

### 8.4 Per-hand counter (hysteresis)
```
ARMED  --( p ≥ 0.60 for ≥ 50 ms, with visible movement )-->  COUNT 1 pull, state = BACK
BACK   --( p ≤ 0.40 for ≥ 50 ms )-->                          ARMED   (reset forward)
```
A minimum of 300 ms separates counts for the same hand. The **movement gate** is deliberately small: within the rolling window the wrist moved ≥ 0.08·SW, or wrist depth changed ≥ 0.03 m, or upper-arm length changed ≥ 0.06·SW. This stops a resting hand that is only jittering from counting. `repCount = L + R`; repetition time is the interval between consecutive counts of either hand.

### 8.5 Live HUD
Big total, `L ▸ n | R ▸ n` (the counter flashes on each count), L/R meters showing `1 − p` (forward = full) with ticks at the thresholds, wrist markers green while ARMED and coral while BACK.

---

## 9. Biomechanical analysis

All metrics are **single-camera estimates**, reported only, and never used to gate counting. A per-rep metric is flagged **low confidence** (greyed with ⓘ) if the landmarks it uses had visibility below 0.5 in more than 30% of that rep's frames.

### 9.1 Wall Balls: per-rep metrics

| Metric | Definition |
|---|---|
| Rise, lower and cycle time (s) | Rise: hip leaves the seated zone to peak head height. Lower: peak to return. |
| Rise completeness (%) | `(seatedHead − minHead) / range · 100` relative to the calibrated standing height. |
| Sit depth (%) | How low the head returned relative to calibrated seated height. |
| Head displacement (m) | Head y excursion × `mPerPx`. |
| Hip rise Δh (m) | Range of hip-mid y during the rise × `mPerPx` (centre-of-mass proxy). |
| Mean and peak rise velocity (m/s) | `Δh / t_rise`; peak = central-difference maximum of upward hip velocity. |
| **Mean and peak rise power** | `0.9 · m · g · Δh / t_rise` and `0.9 · m · g · v_peak`, stored per kg (W/kg); watts shown only if body weight was entered. The factor 0.9 excludes shank and foot mass. |
| **Knee and hip ROM (°), L/R** | Range of the 3D hip-knee-ankle and shoulder-hip-knee angles within the rep. |
| Trunk forward lean (°) | Largest 3D angle of the shoulder-mid to hip-mid line from vertical during the rise. |
| **Knee FPPA (°), L/R** | Frontal plane projection angle: deviation of the knee from the hip-ankle line at peak knee flexion. **Positive = knee inward (valgus tendency).** Assumes un-mirrored video (participant's left limb on the image right). |
| Trunk lateral lean (°) | Largest tilt of the shoulder line from horizontal. |
| Weight shift and standing sway (cm) | Sideways drift of the hip midpoint relative to the ankles during the rise; sideways range of the hip midpoint while standing. |
| Smoothness | Number of upward-velocity peaks in the rise (1 = one smooth push, > 2 = hesitant). |

**Session values.** Mean, best and CV for each metric; **fatigue index** `(mean of first 3 reps − mean of last 3) / first 3 × 100` for power and velocity (needs ≥ 6 reps; positive = decline); rhythm CV of inter-rep intervals; reps per 10 s window; partial-rise count; L/R symmetry indices for knee ROM, hip ROM and FPPA `|L − R| / ((L + R)/2) × 100` (lower = more symmetrical).

**Equation-based mean power (optional).** If body weight and height were entered, the sit-to-stand power equation of Alcazar et al. (2018) adapted to the 30 s test is shown for comparison: `0.9 · m · g · (0.5 · height − chairHeight) / ((30 / reps) · 0.5)`.

### 9.2 Sled Pull: per-pull metrics

| Metric | Definition |
|---|---|
| Pull and reset time (s) | Pull: last time the signal was in the forward zone to the count. Reset: count to the next forward state. |
| Hand path (m) | 3D wrist path length relative to the shoulder during the pull. |
| Depth and vertical excursion (m) | Forward range (world z) and height range of the wrist. |
| **Pull amplitude (m)** | Peak-to-peak wrist travel: the largest 3D distance from the start position. |
| Mean and peak pull velocity (m/s) | Path / pull time; maximum 3D wrist speed relative to the shoulder. With no real load, **velocity is the power proxy**. |
| Elbow and shoulder ROM (°) | Range of the 3D elbow angle and of the angle at the shoulder between the trunk and the upper arm. |
| Trunk rotation (°) | Range of the shoulder-line yaw from the world depth of the left versus right shoulder. |
| Trunk lateral lean (°) | Tilt range of the shoulder line. |
| Power and work (optional) | If `CONFIG.sledPull.virtualResistanceN` is set: `P = F · v_mean` and `W = F · path`. |

**Session values.** Pulls L and R; **hand alternation (info)** = share of consecutive pulls made by opposite hands (informational only, never affects counting); cadence (pulls/min); rhythm CV; L→R versus R→L timing symmetry; symmetry indices for count, path, velocity, elbow and shoulder ROM; velocity and path fatigue; pulls per 10 s window.

### 9.3 Key insights
Up to six rule-based plain-language statements are generated from the session (for example fatigue, knee-alignment asymmetry, hand-path asymmetry). Thresholds are in `CONFIG.insights`. The wording is descriptive, not diagnostic.

---

## 10. Scoring, fitness profile and the Performance Report

### 10.1 Total score
`totalScore = sitToStand.reps + seatedRow.reps` (Wall Balls plus Sled Pull). An application-specific challenge score, **not a validated clinical scale**.

### 10.2 Application-generated fitness profile (display only, non-clinical)
`ResultsManager.getFitnessProfile()` derives three descriptive bands. The thresholds are engineering defaults carried over from v1.0 and have **not** been recalibrated for the v1.3 counting rules, so they should be treated as placeholders.

| Dimension | Bands |
|---|---|
| Lower-body | `stsReps ≥ 14` Strong; `≥ 10` Good; else Developing |
| Upper-body | `rowReps ≥ 22` Strong; `≥ 16` Good; else Developing |
| Consistency | both stations `Excellent` → Strong; neither `Variable` → Good; else Developing |

`config.js` keeps `ageBands` empty by design: no normative values are fabricated.

### 10.3 Performance Report
Shown only after both stations. Sections: summary (total score, per-station reps, profile, date and participant); key insights; Wall Balls analysis (KPI tiles, head-height trace with STAND/SIT lines and rep markers, per-rep power bars with trend, reps per 10 s, per-rep table); Sled Pull analysis (KPI tiles, L/R hand-position timeline with count markers, per-pull path and velocity charts, per-pull table); metric definitions and limitations. Actions: SAVE RESULTS, PRINT / SAVE PDF (print stylesheet, charts as images), DOWNLOAD DATA (JSON), NEW CHALLENGE.

---

## 11. Data model and data dictionary

### 11.1 Stored objects

| Store | Key | Content |
|---|---|---|
| localStorage | `silverHyrox_results` | Array of session objects (`participant`, `sitToStand`, `seatedRow`, `totalScore`, `timestamp`). |
| localStorage | `silverHyrox_settings` | `soundEnabled`, `fitMode`. |
| localStorage | `silverHyrox_biomech_v2` | Array of `{ timestamp, wallBalls, sledPull, anthropometrics }` biomechanics summaries (traces downsampled to 15 Hz). Legacy `silverHyrox_biomech_v1` is left untouched; History "Delete all" clears both. |
| Google Sheet | first tab | One row per saved session: 18 base columns (A to R) + 69 extension columns (S onward). |

### 11.2 Base columns A to R (unchanged since v1.0)

| Col | Field | Type | Unit / format | Definition |
|---|---|---|---|---|
| A | `timestamp` | datetime | ISO 8601 UTC | When the result object was built. |
| B | `nickname` | text | | Participant nickname or ID. |
| C | `gender` | category | male / female / other / prefer_not_to_say | As entered. |
| D | `age` | integer | years | As entered. |
| E | `totalScore` | integer | reps | Wall Balls reps + Sled Pull reps. |
| F | `stsReps` | integer | reps | **Wall Balls** repetitions. |
| G | `stsElapsed` | number | s | Wall Balls elapsed time (~30 unless stopped early). |
| H | `stsAvgRepTime` | number | s | Mean interval between counted reps. |
| I | `stsFastestRep` | number | s | Shortest interval. |
| J | `stsSlowestRep` | number | s | Longest interval. |
| K | `stsConsistency` | category | Excellent / Good / Variable / N/A | CV of rep times: < 0.15, < 0.30, else; N/A if < 3 reps. |
| L | `rowReps` | integer | reps | **Sled Pull** repetitions (left + right pulls). |
| M | `rowElapsed` | number | s | Sled Pull elapsed time. |
| N | `rowAvgRepTime` | number | s | Mean interval between consecutive counted pulls (either hand). |
| O | `rowFastestRep` | number | s | Shortest interval. |
| P | `rowSlowestRep` | number | s | Longest interval. |
| Q | `rowConsistency` | category | as K | CV band of pull intervals. |
| R | `rowAvgReach` | number | × torso length | Mean per-pull peak forward depth (world metres, shoulder→wrist) ÷ world torso length. 0 if depth unavailable. |

### 11.3 Extension columns S onward (v1.4.0)
Blank for rows saved by older app versions. Percentages are 0 to 100. "L" and "R" are the participant's left and right sides. Fatigue values are positive for a decline.

**General**

| Field | Unit | Definition |
|---|---|---|
| `appVersion` | text | App version that produced the row. Blank = legacy. |
| `schemaVersion` | int | Payload schema version (3). |
| `modelVariant` | text | `lite` or `full`. |
| `wbScaleMPerPx`, `spScaleMPerPx` | m/px | Metric scale used for each station (§6.6). |

**Wall Balls (`wb*`)**

| Field | Unit | Definition |
|---|---|---|
| `wbPartial` | count | Rises past 50% that did not count. |
| `wbCompletenessPct` | % | Mean rise completeness (100 = calibrated standing height). |
| `wbSitDepthPct` | % | Mean sit depth (100 = calibrated seated height). |
| `wbRiseTimeS`, `wbLowerTimeS`, `wbCycleTimeS` | s | Mean rise, lower and total cycle time. |
| `wbHeadDispM`, `wbHipRiseM` | m | Mean head displacement and hip-mid rise Δh. |
| `wbRiseVelMps`, `wbPeakVelMps` | m/s | Mean and peak rise velocity (mean over reps). |
| `wbPowerMeanWkg`, `wbPowerBestWkg`, `wbPowerPeakWkg` | W/kg | Mean rise power; best single-rep mean power; mean peak power. |
| `wbKneeRomL/R`, `wbHipRomL/R` | ° | Mean 3D knee and hip range of motion. |
| `wbTrunkLeanDeg`, `wbTrunkLatDeg` | ° | Mean trunk forward lean and lateral tilt. |
| `wbFppaL/R` | ° | Mean knee FPPA (+ = inward). |
| `wbShiftCm`, `wbSwayCm` | cm | Mean weight shift and standing sway. |
| `wbSmoothPeaks` | count | Mean velocity peaks per rise. |
| `wbFatiguePowerPct`, `wbFatigueVelPct` | % | Fatigue index (first 3 vs last 3 reps). Blank if < 6 reps. |
| `wbRhythmCvPct` | % | CV of inter-rep intervals. |
| `wbSymKneePct`, `wbSymHipPct`, `wbSymFppaPct` | % | L/R symmetry indices. |
| `wbReps0to10`, `wbReps10to20`, `wbReps20to30` | count | Reps in each 10 s window. |
| `wbEquationPowerW` | W | Equation-based mean power; blank unless body weight and height were entered. |

**Sled Pull (`sp*`)**

| Field | Unit | Definition |
|---|---|---|
| `spPullsL`, `spPullsR` | count | Counted pulls per hand (sum = `rowReps`). |
| `spAlternationPct` | % | Share of consecutive pulls by opposite hands (informational). |
| `spPullTimeS`, `spResetTimeS` | s | Mean pull and reset time. |
| `spPathM`, `spDepthExcM`, `spVertExcM`, `spAmplitudeM` | m | Mean hand path, depth excursion, vertical excursion, pull amplitude. |
| `spVelMps`, `spPeakVelMps` | m/s | Mean and peak pull velocity. |
| `spElbowRomL/R`, `spShoRomL/R` | ° | Mean elbow and shoulder range of motion per hand. |
| `spTrunkRotDeg`, `spTrunkLatDeg` | ° | Mean trunk rotation and lateral tilt. |
| `spCadencePpm` | pulls/min | Pulls divided by elapsed time. |
| `spRhythmCvPct`, `spTimingSymPct` | % | CV of inter-pull intervals; L→R vs R→L timing symmetry. |
| `spSymCountPct`, `spSymPathPct`, `spSymVelPct`, `spSymElbowPct`, `spSymShoPct` | % | L/R symmetry indices. |
| `spFatigueVelPct`, `spFatiguePathPct` | % | Fatigue index for velocity and path (≥ 6 pulls). |
| `spPulls0to10`, `spPulls10to20`, `spPulls20to30` | count | Pulls in each 10 s window. |

### 11.4 Never exported
Body weight, height and chair height; video or images; raw landmarks; per-frame traces; the fitness-profile labels; `manualStop` (use elapsed time as a proxy).

---

## 12. Google Sheets integration and Apps Script

### 12.1 Architecture
```
Silver HYROX (browser) → fetch POST (no-cors, JSON) → Apps Script Web App (doPost) → append row → refresh Dashboard tab
```
`results.js` builds the 18 base keys and merges the flat biomechanics object from `BiomechExport.flatten()`. The base keys are applied last so they can never be overridden. Because `mode: 'no-cors'` is required for Apps Script from a browser, the client cannot read the response.

### 12.2 What the v1.4 script does
- Keeps columns **A to R exactly as before** (same order, same defaults).
- Adds columns **S onward** and writes a header only into **empty** header cells; existing headers are never changed.
- Finds the data tab **by name** (not `getActiveSheet()`), so adding a Dashboard tab cannot misdirect rows. Leave `HYROX.DATA_SHEET_NAME` empty to use the first tab.
- Takes a script lock so simultaneous saves cannot interleave.
- Builds and refreshes the **Dashboard** tab. A dashboard error can never make a save fail.

### 12.3 Installing or updating the script
1. Open the results sheet. **Extensions, Apps Script.**
2. Replace the editor contents with `apps-script/Code.gs` from this repository. **Save.**
3. If your data tab is not the first tab, set `HYROX.DATA_SHEET_NAME` at the top of the script.
4. Select **`addMissingColumns`**, click **Run**, and authorise when prompted. Row 1 now has all 87 headers.
5. Select **`buildDashboard`**, click **Run**. A **Dashboard** tab appears directly after the data tab and a hidden `Dash_Calc` helper tab is created.
6. Reload the spreadsheet. A **Silver HYROX** menu appears.

### 12.4 Making the web app use the new code (required)
A web app serves the code of the **deployed version**, not the saved draft.
1. **Deploy, Manage deployments.**
2. Click the pencil (edit) on the existing Web app deployment.
3. **Version: New version.** Click **Deploy.**
4. The `/exec` URL is unchanged, so `CONFIG.googleSheetsWebhookUrl` needs no change.

(First-time deployment: Deploy, New deployment, Web app, Execute as **Me**, Who has access **Anyone**.)

### 12.5 Verification
1. **Script self-test.** Run `testAppendSampleRow`. A `TEST_SESSION` row appears with every column populated and the Dashboard refreshes. Delete the row afterwards.
2. **Endpoint.** Open the `/exec` URL in a browser; it should read "Silver HYROX webhook is active (v1.4.0)".
3. **End-to-end.** Complete both stations in the app and press SAVE RESULTS. A new row should appear within a few seconds with `appVersion = 1.4.0` and filled `wb*` / `sp*` columns.
4. **Executions log.** In Apps Script, Executions shows each `doPost` run; failures show the error text.

### 12.6 Compatibility notes
- **R Shiny and other readers.** They read the **first tab**. The Dashboard tab is deliberately placed after the data tab. Existing readers see 18 original columns plus extra columns; code that selects columns by name is unaffected.
- **Old rows** keep blank extension cells.
- **Column order matters.** `EXT_COLS` in `Code.gs` and `BIOMECH_EXPORT_KEYS` in `biomech.js` must stay in the same order. To add a metric, append to both lists, run `addMissingColumns`, and deploy a new version.
- **Timestamps.** Sheets may convert the ISO string to a date-time. The dashboard accepts both.

---

## 13. Analytics dashboard (Dashboard tab)

The **Dashboard** tab is built by Apps Script and recomputes after every saved row, when a filter cell is edited, and from **Silver HYROX, Refresh dashboard**. Calculations are performed in script (not cell formulas) and written to the hidden `Dash_Calc` tab, from which the native Sheets charts read. Charts are rebuilt on each refresh so their ranges always match the filtered data.

### 13.1 Filters (row 6)
From date, To date, Gender, Age band (`<65`, `65-74`, `75-84`, `85+`, `Unknown`), Participant, **App version** (use this to separate legacy v1.0 to v1.3 data from v1.4 data; blank version is shown as `legacy`).

### 13.2 KPI tiles
Sessions; participants; mean total score (SD, median); Wall Balls and Sled Pull mean reps (best, SD); best total score and who; mean rise power (W/kg); knee ROM L/R; mean pull velocity (peak); pull cadence (L and R means); rise-power fatigue; hand alternation (info).

### 13.3 Charts

| Section | Charts |
|---|---|
| Performance overview | Total-score histogram · mean reps by age band · mean reps by gender · mean score over time · age vs total score (linear trend, R²) · Wall Balls vs Sled Pull reps (trend) |
| Wall Balls biomechanics | Rise power vs reps (trend) · rise power by age band · joint ROM and knee alignment L vs R · rise-power fatigue histogram · reps per 10 s (both stations) · L/R symmetry indices |
| Sled Pull biomechanics | Pulls by hand and age band · pull velocity vs pulls (trend) · elbow and shoulder ROM L vs R · cadence histogram |
| Cohort and quality | Fitness-profile distribution (stacked) · rep-time consistency bands · sessions per day · pull-velocity fatigue histogram |

### 13.4 Statistical tables
- **Descriptive statistics** (n, mean, SD, median, min, P25, P75, max) for 27 variables.
- **Pearson correlations** for 12 pre-specified pairs with n, r, r² and a strength label (negligible < 0.1, weak < 0.3, moderate < 0.5, strong < 0.7, very strong). Pairs with n < 10 are flagged.
- **Leaderboard**: top 10 sessions by total score.
- **Selected participant vs cohort**: participant mean, cohort mean, difference and percentile rank (cohort = all sessions that match the other filters).
- **Data quality**: sessions with biomechanics data, missing age, zero-rep stations, possible duplicate saves (same name within 2 minutes) and sessions by app version.

### 13.5 Limits and good practice
- Native Sheets charts and a few thousand rows refresh in seconds. Very large sheets (tens of thousands of rows) should be archived by year.
- The participant drop-down lists up to 480 names.
- Correlations are descriptive and unadjusted; see §14 for appropriate inference.
- Do not type into the Dashboard tab other than the filter cells; the script overwrites it on refresh.

---

## 14. Statistical analysis guidance

Coerce text-typed numbers to numeric. Fields: `stsConsistency` / `rowConsistency` are categorical; counts are discrete; times are seconds.

**Descriptives.** Mean/SD or median/IQR depending on distribution; frequencies for gender and consistency bands.

**Group comparisons.** Reps by age group: one-way ANOVA or Kruskal–Wallis. Two groups: t-test or Mann–Whitney U. Categorical association: χ² (expected counts ≥ 5). Rep counts are often skewed, so check assumptions.

**Station comparison.** Wall Balls and Sled Pull reps are on different scales; standardise (z-scores) before comparing within a participant.

**Correlation.** Pearson for linear continuous pairs, Spearman otherwise. Average rep time and reps are mechanically related within a fixed 30 s window.

**Regression.** Linear models for continuous outcomes (for example `wbPowerMeanWkg ~ age + gender`); Poisson or negative-binomial models for counts; about 10 to 15 observations per predictor.

**Repeated measures.** There is no stable participant ID, only a free-text `nickname`. Link sessions only if nicknames are reliably unique. Then use change scores, paired tests or linear mixed-effects models (random intercept per participant). Account for **learning effects**.

**Reliability.** Test–retest reliability needs repeated sessions under standard conditions and reliable linkage (ICC, SEM, minimal detectable change). Do not state reliability that has not been measured (§19).

**Version control of data.** Always stratify or filter by `appVersion`. Biomechanics columns exist only from v1.4.0.

**Multiplicity.** Correct for multiple comparisons (Holm or Benjamini–Hochberg) when many metrics are tested.

---

## 15. R and R Shiny integration

Live Sheet ID: `1P-09DEozBacsb7OGXcxDaReKPsnWeIlWjnaUUzjlMvE`. Readers using the default tab receive the **data tab** (the Dashboard is placed after it).

### 15.1 CSV / GViz (public sheet)
```r
library(readr)
silver_data <- read_csv(
  "https://docs.google.com/spreadsheets/d/1P-09DEozBacsb7OGXcxDaReKPsnWeIlWjnaUUzjlMvE/gviz/tq?tqx=out:csv"
)
```
Works when the sheet is shared as "Anyone with the link can view". Add `&sheet=<tab name>` to select a tab explicitly.

### 15.2 googlesheets4
```r
library(googlesheets4)
gs4_deauth()   # public sheet; for a private sheet use gs4_auth()
silver_data <- read_sheet("https://docs.google.com/spreadsheets/d/1P-09DEozBacsb7OGXcxDaReKPsnWeIlWjnaUUzjlMvE/",
                          sheet = 1)
```

### 15.3 Example analyses with the new columns
```r
library(dplyr); library(ggplot2)
d <- silver_data |>
  mutate(across(c(age, totalScore, stsReps, rowReps, starts_with("wb"), starts_with("sp")), ~ suppressWarnings(as.numeric(.x)))) |>
  filter(appVersion == "1.4.0")

ggplot(d, aes(stsReps, wbPowerMeanWkg)) + geom_point() + geom_smooth(method = "lm") +
  labs(x = "Wall Balls reps", y = "Mean rise power (W/kg)")

ggplot(d, aes(spPullsL, spPullsR)) + geom_abline(slope = 1, linetype = 2) + geom_point() +
  labs(x = "Left pulls", y = "Right pulls")
```

### 15.4 Existing Shiny dashboard
The deployed Shiny app (`SilverHYROX_Dashboard.R`) was written for the 18 original fields and continues to work. The Google Sheets **Dashboard** tab now covers the same ground and the biomechanics. Retaining Shiny is optional (for example for mixed models or exports).

---

## 16. Configuration and tuning reference

All values are in `config.js` and are initial engineering defaults. **They require tuning with real participants.**

| Setting | Default | Description |
|---|---|---|
| `app.version` | `1.4.0` | Shown in the footer and exported as `appVersion`. |
| `voicePrompts` | true | Spoken calibration prompts (needs sound on and `speechSynthesis`). |
| `pose.detectionConfidence` / `presenceConfidence` / `trackingConfidence` | 0.60 | MediaPipe thresholds. |
| `pose.numPoses` | 2 | Poses detected (one is locked). |
| `pose.modelVariant` | `'lite'` | `'lite'` or `'full'`. |
| `wallBalls.durationSeconds` | 30 | Station duration. |
| `wallBalls.seatedMinMs` / `seatedRecordMs` / `seatedMaxMs` | 3000 / 1500 / 8000 | Step 1 minimum, recording window, maximum. |
| `wallBalls.standDetectFrac` | 0.04 | Head rise (frame height) that counts as "stood up". |
| `wallBalls.standRecordMs` / `standPercentile` | 1000 / 0.20 | Step 2 recording and percentile. |
| `wallBalls.calibTimeoutMs` / `sitBackMaxMs` | 12000 / 4000 | Step 2 timeout, step 3 maximum. |
| `wallBalls.minRangeFrac` | 0.04 | Minimum seated − standing head height. |
| `wallBalls.topTolerance` / `bottomTolerance` | 0.35 / 0.30 | Count at 65% of the way up; re-arm in the lower 30% band. |
| `wallBalls.statePersistenceMs` / `minRepIntervalMs` | 100 / 600 | Debounce and minimum rep spacing. |
| `wallBalls.adaptLines` / `adaptAlpha` | true / 0.2 | Blend lines toward observed extremes (easier direction only). |
| `wallBalls.nearMissLowering` / `nearMissAlpha` / `maxLoweringFrac` | true / 0.5 / 0.30 | Lower the standing line after two near-miss rises, capped at 30% of range. |
| `wallBalls.noseMinVis` | 0.4 | Nose visibility needed to use the nose (else shoulder fallback). |
| `sledPull.durationSeconds` | 30 | Station duration. |
| `sledPull.armsCheckMs` / `armsCheckPass` / `armsCheckMaxMs` | 1000 / 0.70 / 6000 | Arms check window, pass share, proceed-anyway time. |
| `sledPull.normWindowMs` | 2500 | Rolling normalisation window per hand per cue. |
| `sledPull.cueWeights` | 0.35 / 0.25 / 0.20 / 0.20 | upperArm / depth / size / drop. |
| `sledPull.cueMinRange` | 0.08 / 0.04 / 0.03 / 0.08 | Minimum range for a cue to take part. |
| `sledPull.cueMinVis` | 0.35 | Minimum landmark visibility for a cue. |
| `sledPull.backThresh` / `forwardThresh` | 0.60 / 0.40 | `p` thresholds for BACK (counts) and the forward reset. |
| `sledPull.holdMs` | 50 | Hold time for a state change. |
| `sledPull.minWristMove` / `minDepthMove` / `minUpperArmMove` | 0.08 SW / 0.03 m / 0.06 SW | Movement gate (any one passes). |
| `sledPull.minPullIntervalMs` | 300 | Minimum time between counts per hand. |
| `sledPull.virtualResistanceN` | null | Optional load for `P = F·v` and work. |
| `tracking.oneEuro` | 1.2 / 0.08 / 1.0 | minCutoff / beta / dCutoff. |
| `tracking.lostWarningMs` / `lostCriticalMs` | 750 / 2000 | Tracking-loss thresholds. |
| `tracking.lockMaxJump` | 0.30 | Maximum hip-midpoint jump when matching the locked subject. |
| `positioning.*` | see §5.1 | Window, pass fraction, start-anyway time, per-station limits. |
| `insights.*` | see file | Thresholds for the report's key insights. |
| `countdown.durationSeconds` | 3 | Pre-test countdown. |
| `ui.defaultFitMode` | `'contain'` | Default FIT mode. |
| `googleSheetsWebhookUrl` | (set) | Apps Script URL; empty string = local only. |

**Tuning workflow.** Enable debug mode, run representative sessions (different body sizes, chairs and lighting), download the frame logs and adjust one parameter at a time.

---

## 17. Diagnostics and debug mode

Enable with `#debug` in the URL or by triple-tapping the title. The live panel shows:
- the camera stream (`stream 720×1280 portrait (attempt 1)` or the fallback line), positional checks and fps;
- Wall Balls: headY, signal source (nose/shoulder), calibrated and current lines, state, reps, partials;
- Sled Pull: per-hand `p`, the normalised cues, state and counts.

With debug on, each station records a per-frame log (≤ 30 Hz) that the station interstitial offers as **Download frame log (CSV)**. Wall Balls: t, phase, headY, shoulderY, source, topLine, bottomLine, state, reps. Sled Pull: t and, per hand, c1 to c4 raw, n1 to n4, p, state, count.

---

## 18. Scientific considerations and limitations

### 18.1 What this is and is not
- The **30-second Chair Stand Test** (Jones et al., 1999) is a standardised protocol (arms folded, standard chair, full stands). Wall Balls is **not** that test: it counts rises of the head to about two thirds of calibrated standing height, with no chair standardisation and a different arm posture. **Do not apply published chair-stand norms to Wall Balls counts.**
- **Sled Pull** is a custom upper-body endurance task. The closest validated analogue is the arm-curl item of the Senior Fitness Test (Rikli & Jones, 1999), a different movement.
- The **total score** sums two movements on different scales and is not a validated clinical scale.
- Biomechanical estimates are **exploratory**. Their validity against marker-based motion capture or force-plate measures has not been established for this application.

### 18.2 Measurement limitations
- **Single camera, monocular depth.** World-landmark depth (z) is a model inference, not a measurement. Depth-based quantities (Sled Pull depth cues, trunk rotation, 3D angles, knee FPPA in the presence of rotation) can carry large errors. Markerless pose estimation shows joint-localisation errors of the order of centimetres relative to marker-based capture (Needham et al., 2021; Dill et al., 2024).
- **Frontal-plane scaling.** `mPerPx` assumes shoulder and hip widths in the image plane. A participant who is not square to the camera biases the scale and therefore all metric distances, velocities and powers.
- **Power is a proxy.** Rise power uses the hip midpoint as a centre-of-mass proxy and a 0.9 factor to exclude distal segment mass. It estimates relative mechanical output of the rise, not leg-extension power.
- **Rise velocity** is differentiated from filtered positions at the camera frame rate (≈ 15 to 30 Hz); peak values are smoothed.
- **FPPA sign convention** assumes un-mirrored video. Positive means knee inward, but a 2D projection cannot distinguish true valgus from tibial or femoral rotation.
- **Occlusion.** The far arm and the legs may be partially occluded; low-visibility metrics are greyed in the report.
- **Counting leniency is a design choice.** Lenient thresholds increase sensitivity (genuine effort is counted) and reduce specificity (small movements can count). Sled Pull counts any pulling action above a small movement gate and can over-count rapid small hand movements.
- **Self-normalisation.** Because Sled Pull cues are rescaled over a 2.5 s window, the signal is relative to recent movement. Slow drifts and very small movements may be amplified. The movement gate and minimum-range rules limit this.
- **Stationary calibration.** Wall Balls calibration assumes the participant does not move the chair between calibration and test.
- **Environment.** Lighting, clothing contrast, background clutter, camera height and device performance all affect landmark confidence.
- **Learning effects.** Repeat testing may improve through familiarisation rather than fitness.
- **Population.** Default thresholds were set for community-dwelling older adults and need re-checking in frailer groups and in other populations.

### 18.3 Interpretation
Treat outputs as functional-performance and engagement indicators. No outputs should be used for diagnosis, treatment decisions or clinical risk stratification.

---

## 19. Validation roadmap

The following study design is recommended before any claim of measurement validity.

| Aim | Design | Outcome measures |
|---|---|---|
| Counting accuracy | Concurrent human counting (video review by two blinded raters) against app counts, n ≥ 30 across body sizes, chairs, lighting and devices. | Mean difference and limits of agreement (Bland–Altman), ICC(2,1) for absolute agreement, percentage of sessions within ±1 rep, per-hand Sled Pull agreement. |
| Test–retest reliability | Two sessions 3 to 7 days apart under identical set-up. | ICC, standard error of measurement, minimal detectable change, CV. |
| Criterion validity of biomechanics | Simultaneous marker-based motion capture and force plate or linear transducer. | Pearson/Lin's CCC and Bland–Altman for knee/hip angle, hip displacement, rise velocity, power; RMSE for angles. |
| Construct validity | Association with established tests (30-s chair stand, timed up-and-go, grip strength, arm-curl). | Correlations, known-groups comparison by age band and function. |
| Threshold tuning | Use the frame-log CSVs to optimise `topTolerance`, `backThresh`, movement gates. | Sensitivity and specificity against human counts; avoid over-fitting with a held-out sample. |
| Usability and safety | Operator and participant feedback, adverse events. | Completion rate, calibration success rate, time to ready. |

Report results according to COSMIN and STROBE principles, and pre-register thresholds before confirmatory analysis.

---

## 20. Data quality

- **Skipped or failed stations** contribute 0 reps and blank string metrics; `totalScore` still computes.
- **Manual stops**: `stsElapsed` / `rowElapsed` below 30 indicate an early stop.
- **Tracking loss** frames are skipped while the timer runs, which can depress counts.
- **Duplicate submissions**: the `no-cors` POST cannot confirm success, so retries can duplicate rows. The Dashboard flags possible duplicates.
- **Participant linkage**: only a free-text `nickname` links sessions.
- **Version mixing**: counts and biomechanics differ across releases; filter by `appVersion`.
- **Blank biomechanics**: sessions with too few counted reps, or poor landmark visibility, have blank extension cells.
- **Implausible values**: screen for physiologically implausible power, velocity, or rep counts.
- **Timestamps**: ISO 8601 UTC; Sheets may convert them to date-times.
- **Interrupted sessions** are written only on SAVE.

Recommended cleaning: coerce types, flag zero or blank stations, flag elapsed < 30 s, de-duplicate on nickname plus near-identical timestamp, range-check age and counts, and stratify by `appVersion`.

---

## 21. Privacy and ethics

- **Collected from the participant:** nickname (a nickname or ID is sufficient), gender, age. Optional device-only body weight, height and chair height.
- **Video is never recorded or uploaded.** Frames are consumed live by the on-device model. Images are never transmitted.
- **Sent to Google Sheets:** the 18 base fields plus the 69 numeric biomechanical and version columns (§11). No raw landmarks, no images, no body weight, height or chair height.
- **Stored on the device:** results history, settings, and the biomechanics store. "Delete all" in History removes the results and biomechanics keys.
- **Sheet access.** Anyone with access to the sheet can view all rows. Restrict sharing, and avoid real names.
- **Consent.** For programme or research use, obtain informed consent that covers camera use, the derived data stored, where they are sent, retention and sharing. Obtain ethics review where required.
- **Safety.** Use a stable chair, supervise participants who are at risk of falls, and allow any participant to stop at any time.

---

## 22. Troubleshooting

**Application**

| Symptom | Likely cause and action |
|---|---|
| Video is a thin strip with black bars | Camera returned landscape. Step back, tap WIDE, or check the debug stream line. |
| Skeleton offset from the body | Toggle FIT/FILL; ensure the page is not zoomed; reload after rotating the phone. |
| READY never appears | Read the checklist: distance, headroom, centring. Use Start anyway if needed. |
| Wall Balls calibration fails | Stand fully tall with the head in frame; step back; retry. |
| Wall Balls under-counts | Lower `topTolerance`; check the head signal source in debug. |
| Sled Pull under- or over-counts | Download the frame log and adjust `backThresh`, `forwardThresh` or the movement gates. |
| Old version still showing | Hard-refresh; clear site data on iOS; check the footer version. |

**Google Sheets and Apps Script**

| Symptom | Likely cause and action |
|---|---|
| No new rows | Webhook URL empty or wrong; deployment access not **Anyone**; **new version** not deployed (§12.4). |
| New columns blank | Old deployment version still live, or the app version is < 1.4.0. |
| Headers missing in S onward | Run `addMissingColumns`. |
| Rows land in the wrong tab | Set `HYROX.DATA_SHEET_NAME`; do not rely on the active tab. |
| Dashboard empty or "No data yet" | Clear filters; confirm rows exist; run **Silver HYROX, Refresh dashboard**. |
| Dashboard not updating on filter edit | Run **Refresh dashboard** from the menu. |
| Authorisation prompt | Run any function once from the editor and grant access. |
| "Exceeded maximum execution time" | Archive old rows; the dashboard recalculates the whole sheet. |
| R Shiny shows the wrong data | Ensure the data tab is the first tab; Dashboard must stay after it. |

---

## 23. References

### Functional fitness and sit-to-stand
- Jones, C. J., Rikli, R. E., & Beam, W. C. (1999). A 30-s chair-stand test as a measure of lower body strength in community-residing older adults. *Research Quarterly for Exercise and Sport, 70*(2), 113–119. https://doi.org/10.1080/02701367.1999.10608028
- Rikli, R. E., & Jones, C. J. (1999). Development and validation of a functional fitness test for community-residing older adults. *Journal of Aging and Physical Activity, 7*(2), 129–161. https://doi.org/10.1123/japa.7.2.129
- Rikli, R. E., & Jones, C. J. (1999). Functional fitness normative scores for community-residing older adults, ages 60–94. *Journal of Aging and Physical Activity, 7*(2), 162–181. https://doi.org/10.1123/japa.7.2.162
- Rikli, R. E., & Jones, C. J. (2013). Development and validation of criterion-referenced clinically relevant fitness standards for maintaining physical independence in later years. *The Gerontologist, 53*(2), 255–267. https://doi.org/10.1093/geront/gns071
- Alcazar, J., Losa-Reyna, J., Rodriguez-Lopez, C., Alfaro-Acha, A., Rodriguez-Mañas, L., Ara, I., García-García, F. J., & Alegre, L. M. (2018). The sit-to-stand muscle power test: An easy, inexpensive and portable procedure to assess muscle power in older people. *Experimental Gerontology, 112*, 38–43. https://doi.org/10.1016/j.exger.2018.08.006
- Bohannon, R. W. (2015). Muscle strength: Clinical and prognostic value of hand-grip dynamometry. *Current Opinion in Clinical Nutrition and Metabolic Care, 18*(5), 465–470. https://doi.org/10.1097/MCO.0000000000000202

### Pose estimation, filtering and accuracy
- Bazarevsky, V., Grishchenko, I., Raveendran, K., Zhu, T., Zhang, F., & Grundmann, M. (2020). *BlazePose: On-device real-time body pose tracking* [Preprint]. arXiv. https://arxiv.org/abs/2006.10204
- Casiez, G., Roussel, N., & Vogel, D. (2012). 1€ filter: A simple speed-based low-pass filter for noisy input in interactive systems. In *Proceedings of the SIGCHI Conference on Human Factors in Computing Systems (CHI '12)* (pp. 2527–2530). ACM. https://doi.org/10.1145/2207676.2208639
- Dill, S., Ahmadi, A., Grimmer, M., Haufe, D., Rohr, M., Zhao, Y., Sharbafi, M., & Hoog Antink, C. (2024). Accuracy evaluation of 3D pose reconstruction algorithms through stereo camera information fusion for physical exercises with MediaPipe Pose. *Sensors, 24*(23), 7772. https://doi.org/10.3390/s24237772
- Needham, L., Evans, M., Cosker, D. P., Wade, L., McGuigan, P. M., Bilzon, J. L., & Colyer, S. L. (2021). The accuracy of several pose estimation methods for 3D joint centre localisation. *Scientific Reports, 11*, 20673. https://doi.org/10.1038/s41598-021-00212-x

> These references support the underlying constructs, signal-processing methods and measurement caveats. They do **not** validate the Silver HYROX application itself (§18, §19).

---

## License

MIT
