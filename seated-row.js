/**
 * Silver HYROX Home Challenge - Station 2: 30s SLED PULL (SIDE VIEW)
 *
 * REPURPOSED (v1.1): this file used to hold the Seated Row station. To keep
 * the frozen data contract (state keys `seatedRow` / `seatedRowResults`,
 * file names, script order and the SeatedRowStation class name) the Sled Pull
 * station lives here. Config comes from CONFIG.sledPull.
 *
 * MOVEMENT: seated upright, SIDE-ON to the camera. Hand-over-hand rope pull:
 * one arm reaches forward FULLY STRAIGHT at about chest/shoulder height, then
 * pulls back to the body while the other arm reaches. One good-form pull by
 * either hand = 1 rep (reps = left pulls + right pulls).
 *
 * DETECTION (per arm, L and R independent): READY -> EXTENDED -> counted -> READY
 *  - EXTENDED (held extendHoldMs): reachNorm >= minReachNorm AND
 *    elbowAngle >= extThreshold AND the wrist is in the "rope zone".
 *  - Pull completes when reachNorm <= pulledReachNorm OR elbowAngle <= flexAngle.
 *  - Partial pull: arm passed 0.5 reachNorm, never reached EXTENDED, came back
 *    -> not counted, "REACH FULLY!" cue on that side.
 *  - Crossing guard: wrists within 0.08 x torso2D freeze transitions that frame.
 *
 * Near arm = dominant side (2D pixel-space elbow angle). Far arm = other side
 * (3D world elbow angle, visibility >= 0.3 accepted).
 */

class SeatedRowStation {
    constructor() {
        this.bio = new SledPullBiomech();
        this.reset();
    }

    reset() {
        this.state = 'READY';
        this.isCalibrating = false;
        this.calibrationComplete = false;
        this.calibStartTime = null;
        this.calib = null;

        this.nearKey = 'L';
        this.facing = 1;
        this.torso2D = null;

        this.arms = {
            L: this._newArm(), R: this._newArm()
        };

        // Detection
        this.repCount = 0;
        this.armCounts = { L: 0, R: 0 };
        this.partialPulls = 0;
        this.repTimes = [];
        this.reachDistances = [];
        this.currentRepStartTime = null;
        this.lastCountedArm = null;
        this.cues = { L: null, R: null };

        // Timer
        this.testStartTime = null;
        this.testElapsed = 0;
        this.testRunning = false;
        this.testDuration = CONFIG.sledPull.durationSeconds * 1000;

        this.debugData = {};
        this.bio.reset();
    }

    _newArm() {
        return {
            state: 'READY', calibMaxReach: null, maxElbow: null, extThr: CONFIG.sledPull.minExtensionAngle,
            candSince: null, wentPast: false, armed: true, lastPullT: -Infinity, peakReachPx: 0,
            reachNorm: 0, elbow: null, valid: false
        };
    }

    static get ARM() {
        return {
            L: { s: 11, e: 13, w: 15, h: 23 },
            R: { s: 12, e: 14, w: 16, h: 24 }
        };
    }

    // ---------------------------------------------------------------- calibration
    startCalibration() {
        this.isCalibrating = true;
        this.calibrationComplete = false;
        this.calibStartTime = null;
        this.calib = { facing: [], torso: [], L: { dx: [], elbow: [] }, R: { dx: [], elbow: [] } };
        this.bio.reset();
    }

    /** Elbow / shoulder-flexion for one arm. Near arm: 2D pixel angle. Far arm: 3D world angle. */
    _angles(key, lm, world) {
        const d = SeatedRowStation.ARM[key];
        const near = key === this.nearKey;
        if (!near && world && world[d.s] && world[d.e] && world[d.w] && world[d.h]) {
            return {
                elbow: PoseUtils.calculateAngle3D(world[d.s], world[d.e], world[d.w]),
                flex: PoseUtils.calculateAngle3D(world[d.h], world[d.s], world[d.e]),
                mode: '3D'
            };
        }
        return {
            elbow: PoseUtils.anglePx(lm[d.s], lm[d.e], lm[d.w]),
            flex: PoseUtils.anglePx(lm[d.h], lm[d.s], lm[d.e]),
            mode: '2D'
        };
    }

    _armVisible(key, lm) {
        const d = SeatedRowStation.ARM[key];
        const min = key === this.nearKey ? 0.5 : 0.3;
        return lm[d.s] && lm[d.e] && lm[d.w] &&
            lm[d.s].visibility >= min && lm[d.e].visibility >= min && lm[d.w].visibility >= min;
    }

    processCalibrationFrame(sideLandmarks, lm, world, t, dominant) {
        if (!this.isCalibrating) return false;
        if (!sideLandmarks || !sideLandmarks.shoulder || !sideLandmarks.hip || !lm) return false;
        const now = t || performance.now();
        if (this.calibStartTime === null) this.calibStartTime = now;
        this.nearKey = (dominant || 'left') === 'left' ? 'L' : 'R';

        const midX = (lm[11].x + lm[12].x) / 2;
        this.calib.facing.push(lm[0].x - midX);
        this.calib.torso.push(PoseUtils.distancePx(sideLandmarks.shoulder, sideLandmarks.hip));

        for (const key of ['L', 'R']) {
            if (!this._armVisible(key, lm)) continue;
            const d = SeatedRowStation.ARM[key];
            const ang = this._angles(key, lm, world);
            if (ang.elbow === null) continue;
            this.calib[key].dx.push((lm[d.w].x - lm[d.s].x) * PoseUtils.vw);
            this.calib[key].elbow.push(ang.elbow);
        }

        if (world) {
            const nd = SeatedRowStation.ARM[this.nearKey];
            this.bio.addCalibrationFrame(lm[nd.s], lm[nd.h], world[nd.s], world[nd.h]);
        }

        const n = Math.max(this.calib.L.dx.length, this.calib.R.dx.length);
        if (now - this.calibStartTime >= CONFIG.sledPull.calibrationDurationMs && this.calib.torso.length >= 10 && n >= 0) {
            this.finalizeCalibration();
            return true;
        }
        return false;
    }

    static _p90(arr) {
        const a = arr.slice().sort((x, y) => x - y);
        return a[Math.floor(0.9 * (a.length - 1))];
    }

    finalizeCalibration() {
        const cfg = CONFIG.sledPull, c = this.calib;
        this.torso2D = c.torso.reduce((s, v) => s + v, 0) / c.torso.length;

        // Facing direction (fixed for the whole station)
        let fm = c.facing.reduce((s, v) => s + v, 0) / c.facing.length;
        if (Math.abs(fm) < 0.005) {
            const all = c.L.dx.concat(c.R.dx);
            fm = all.length ? all.reduce((s, v) => s + v, 0) / all.length : 1;
        }
        this.facing = fm >= 0 ? 1 : -1;

        const stats = {};
        for (const key of ['L', 'R']) {
            const n = c[key].dx.length;
            stats[key] = n >= 5
                ? { reach: SeatedRowStation._p90(c[key].dx.map(v => v * this.facing)), elbow: SeatedRowStation._p90(c[key].elbow) }
                : null;
        }
        const defaults = { reach: this.torso2D, elbow: cfg.minExtensionAngle + 15 };
        const haveAny = stats.L || stats.R;
        for (const key of ['L', 'R']) {
            const src = stats[key] || stats[key === 'L' ? 'R' : 'L'] || defaults;
            const a = this.arms[key];
            a.calibMaxReach = Math.max(src.reach, cfg.minCalibReachTorsoRatio * this.torso2D);
            a.maxElbow = src.elbow;
            a.extThr = haveAny
                ? Math.min(170, Math.max(cfg.minExtensionAngle, src.elbow - 15))
                : cfg.minExtensionAngle;
        }

        this.bio.finalizeCalibration(this.torso2D);
        this.isCalibrating = false;
        this.calibrationComplete = true;
        this.state = 'READY';
    }

    // ---------------------------------------------------------------- test
    startTest() {
        this.testStartTime = performance.now();
        this.testRunning = true;
        this.repCount = 0;
        this.armCounts = { L: 0, R: 0 };
        this.partialPulls = 0;
        this.repTimes = [];
        this.reachDistances = [];
        this.lastCountedArm = null;
        this.currentRepStartTime = performance.now();
        for (const k of ['L', 'R']) {
            const a = this.arms[k];
            a.state = 'READY'; a.candSince = null; a.wentPast = false; a.armed = true; a.lastPullT = -Infinity;
        }
        this.state = 'READY';
    }

    stopTest() {
        this.testRunning = false;
        this.testElapsed = performance.now() - this.testStartTime;
    }

    _armData(key, lm, world) {
        const d = SeatedRowStation.ARM[key];
        const a = this.arms[key];
        const valid = !!this._armVisible(key, lm);
        if (!valid) return { valid: false };
        const s = lm[d.s], w = lm[d.w], h = lm[d.h];
        const reachPx = (w.x - s.x) * PoseUtils.vw * this.facing;
        const ang = this._angles(key, lm, world);
        const rope = (w.y - s.y) * PoseUtils.vh >= -0.3 * this.torso2D && w.y <= h.y;
        return {
            valid: ang.elbow !== null,
            reachPx, reachNorm: reachPx / a.calibMaxReach,
            elbow: ang.elbow, flex: ang.flex, mode: ang.mode, rope
        };
    }

    processFrame(sideLandmarks, lm, world, t, dominant) {
        if (!this.testRunning) return;
        if (!sideLandmarks || !lm) return;

        const now = performance.now();
        this.testElapsed = now - this.testStartTime;
        if (this.testElapsed >= this.testDuration) { this.stopTest(); return; }

        const data = { L: this._armData('L', lm, world), R: this._armData('R', lm, world) };

        // Trunk sway (lean-back compensation)
        if (sideLandmarks.shoulder && sideLandmarks.hip) {
            this.bio.trunkSample(PoseUtils.angleFromVertical(
                PoseUtils.toPx(sideLandmarks.shoulder), PoseUtils.toPx(sideLandmarks.hip)));
        }

        // Crossing guard
        const wl = lm[15], wr = lm[16];
        const crossing = wl && wr && wl.visibility > 0.3 && wr.visibility > 0.3 &&
            PoseUtils.distancePx(wl, wr) < 0.08 * this.torso2D;

        for (const key of ['L', 'R']) this._updateArm(key, data[key], now, crossing);

        const nk = this.nearKey, fk = nk === 'L' ? 'R' : 'L';
        const fmt = (k) => {
            const a = this.arms[k], d = data[k];
            return d.valid
                ? `${a.state[0]} r=${d.reachNorm.toFixed(2)} e=${d.elbow.toFixed(0)}(${d.mode}) thr=${a.extThr.toFixed(0)}`
                : `${a.state[0]} (not visible)`;
        };
        this.debugData = {
            near: `${nk}: ${fmt(nk)}`,
            far: `${fk}: ${fmt(fk)}`,
            L_R: `${this.armCounts.L} | ${this.armCounts.R}`,
            partialPulls: this.partialPulls,
            facing: this.facing,
            velocity_mps: this.bio.last ? this.bio.last.vMean.toFixed(2) : '-',
            mPerPx: this.bio.mPerPx ? this.bio.mPerPx.toFixed(5) : '-'
        };
    }

    _updateArm(key, d, now, crossing) {
        const cfg = CONFIG.sledPull;
        const a = this.arms[key];
        a.valid = d.valid;
        if (!d.valid) { a.candSince = null; return; }
        a.reachNorm = d.reachNorm;
        a.elbow = d.elbow;
        if (crossing) return; // freeze transitions while wrists overlap

        if (a.state === 'READY') {
            const ext = d.reachNorm >= cfg.minReachNorm && d.elbow >= a.extThr && d.rope;
            if (ext) {
                if (a.candSince === null) a.candSince = now;
                if (now - a.candSince >= cfg.extendHoldMs) {
                    a.state = 'EXTENDED';
                    a.candSince = null;
                    a.wentPast = false;
                    a.peakReachPx = d.reachPx;
                    return;
                }
            } else {
                a.candSince = null;
            }

            // Partial pull detection
            if (!a.armed) {
                if (d.reachNorm <= cfg.pulledReachNorm) a.armed = true;
            } else {
                if (d.reachNorm > 0.5) a.wentPast = true;
                if (a.wentPast && d.reachNorm <= cfg.pulledReachNorm) {
                    a.wentPast = false;
                    this.partialPulls++;
                    this.bio.partialPull(key);
                    this.cues[key] = { text: 'REACH FULLY!', until: now + 1000 };
                }
            }
        } else if (a.state === 'EXTENDED') {
            if (d.reachPx > a.peakReachPx) a.peakReachPx = d.reachPx;
            this.bio.armFrame(key, now, { reachPx: d.reachPx, elbow: d.elbow, flex: d.flex });

            if (d.reachNorm <= cfg.pulledReachNorm || d.elbow <= cfg.flexAngle) {
                const intervalOk = now - a.lastPullT >= cfg.minPullIntervalMs;
                const altOk = !cfg.requireAlternation || this.lastCountedArm !== key;
                if (intervalOk && altOk) {
                    this.repCount++;
                    this.armCounts[key]++;
                    this.repTimes.push(now - this.currentRepStartTime);
                    this.currentRepStartTime = now;
                    this.reachDistances.push(a.peakReachPx / this.torso2D);
                    this.lastCountedArm = key;
                    a.lastPullT = now;
                    this.bio.pullDone(key, now, true);
                } else {
                    this.bio.pullDone(key, now, false);
                }
                a.state = 'READY';
                a.armed = false;
                a.wentPast = false;
                a.candSince = null;
            }
        }
    }

    // ----- Live feedback -----
    getCues(now) {
        const out = [];
        for (const k of ['L', 'R']) {
            if (this.cues[k] && now < this.cues[k].until) out.push({ side: k, text: this.cues[k].text });
        }
        return out;
    }

    getHud() {
        const cfg = CONFIG.sledPull;
        const out = {};
        for (const k of ['L', 'R']) {
            const a = this.arms[k];
            let progress = 0;
            if (a.valid && a.elbow !== null) {
                progress = Math.max(0, Math.min(1, Math.min(a.reachNorm / cfg.minReachNorm, a.elbow / a.extThr)));
            }
            out[k] = { state: a.state, progress, count: this.armCounts[k] };
        }
        return out;
    }

    getHighlight() {
        const segments = [], joints = [];
        if (this.arms.L.state === 'EXTENDED') { segments.push([11, 13], [13, 15]); joints.push(13, 15); }
        if (this.arms.R.state === 'EXTENDED') { segments.push([12, 14], [14, 16]); joints.push(14, 16); }
        return segments.length ? { segments, joints } : null;
    }

    drawOverlay() { /* nothing extra for Sled Pull */ }

    getResults() {
        const elapsed = this.testElapsed / 1000;
        const reps = this.repCount;
        const avgRepTime = this.repTimes.length > 0 ? this.repTimes.reduce((a,b) => a+b, 0) / this.repTimes.length / 1000 : 0;
        const fastestRep = this.repTimes.length > 0 ? Math.min(...this.repTimes) / 1000 : 0;
        const slowestRep = this.repTimes.length > 0 ? Math.max(...this.repTimes) / 1000 : 0;

        let consistency = 'N/A';
        if (this.repTimes.length >= 3) {
            const mean = this.repTimes.reduce((a,b) => a+b, 0) / this.repTimes.length;
            const variance = this.repTimes.reduce((sum, t) => sum + (t-mean)**2, 0) / this.repTimes.length;
            const cv = Math.sqrt(variance) / mean;
            consistency = cv < 0.15 ? 'Excellent' : cv < 0.30 ? 'Good' : 'Variable';
        }

        const avgReach = this.reachDistances.length > 0
            ? this.reachDistances.reduce((a,b) => a+b, 0) / this.reachDistances.length : 0;

        return {
            completed: true, reps, elapsedTime: elapsed.toFixed(1),
            averageRepTime: avgRepTime.toFixed(2), fastestRep: fastestRep.toFixed(2),
            slowestRep: slowestRep.toFixed(2), consistency,
            averageReach: avgReach.toFixed(2),
            manualStop: this.testElapsed < this.testDuration
        };
    }

    getTimeRemaining() {
        if (!this.testRunning) return 0;
        return Math.max(0, (this.testDuration - this.testElapsed) / 1000);
    }

    isComplete() {
        return !this.testRunning && this.testElapsed >= this.testDuration;
    }
}
