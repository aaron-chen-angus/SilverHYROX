/**
 * Silver HYROX Home Challenge - Station 2: 30s SLED PULL (front-facing, v1.3)
 *
 * REPURPOSED: this file keeps its name, class name (SeatedRowStation) and the
 * app-state key `seatedRow` so the data contract is unchanged. It now holds Sled Pull.
 * Config comes from CONFIG.sledPull.
 *
 * RULE: every pull by the LEFT hand = 1 rep, every pull by the RIGHT hand = 1 rep.
 * A pull = the hand moving back toward the body and then forward again, whatever the range of motion.
 * No alternation rule, no simultaneity rejection, no pose calibration.
 *
 * SETUP: phone upright in front of the participant, who faces the camera with both arms visible.
 * A 1-second "arms check" replaces calibration (it only records scale for the biomechanics report).
 *
 * MOTION SIGNAL (self-normalising per hand, no calibration). Larger raw cue = more pulled back:
 *   c1 upper-arm length  dist(shoulder, elbow) / SW      (foreshortened when pointing at the camera)
 *   c2 wrist depth       -(shoulder.z - wrist.z) world   (wrist moves away from the camera)
 *   c3 hand size         -(handSize / SW)                (hand looks smaller when further away)
 *   c4 wrist drop        (wrist.y - shoulder.y) / SW     (hand drops toward the hip)
 * Each cue is rescaled to 0..1 over a rolling window; p = weighted mean of the cues that moved enough.
 *
 * COUNTER (hysteresis): ARMED --(p >= backThresh, with visible movement)--> COUNT, BACK
 *                       BACK  --(p <= forwardThresh)--> ARMED
 */

class SeatedRowStation {
    constructor() {
        this.bio = new SledPullBiomech();
        this.logEnabled = false;
        this.reset();
    }

    static get ARM() {
        return {
            L: { s: 11, e: 13, w: 15, i: 19, p: 17, h: 23 },
            R: { s: 12, e: 14, w: 16, i: 20, p: 18, h: 24 }
        };
    }

    reset() {
        this.isCalibrating = false;
        this.calibrationComplete = false;
        this.calibFailed = false;      // never set in v1.3 (arms check always proceeds)
        this.calibMsg = '';
        this.calibWarning = false;
        this.calibPhase = 'IDLE';
        this._cb = null;
        this._prog = 0;
        this.SW = null;                // shoulder width px (median, arms check)
        this.torso3D = 0.5;
        this.lastLm = null;

        const oe = CONFIG.tracking.oneEuro;
        this.filters = { L: new OneEuroFilter(oe.minCutoff, oe.beta, oe.dCutoff), R: new OneEuroFilter(oe.minCutoff, oe.beta, oe.dCutoff) };
        this.hands = { L: this._newHand(), R: this._newHand() };

        this.repCount = 0;
        this.armCounts = { L: 0, R: 0 };
        this.repTimes = [];
        this.reachDistances = [];
        this.currentRepStartTime = null;

        this.testStartTime = null;
        this.testElapsed = 0;
        this.testRunning = false;
        this.testDuration = CONFIG.sledPull.durationSeconds * 1000;

        this.debugData = {};
        this.frameLog = [];
        this._lastLogT = 0;
        this.bio.reset();
    }

    _newHand() {
        return {
            state: 'ARMED', p: 0, idle: true, pendT: null, backPendT: null, lastCountT: -Infinity,
            armedSince: null, lastLowT: null, flashUntil: 0, count: 0,
            win: { upperArm: [], depth: [], size: [], drop: [], wrist: [], depthF: [] },
            raw: [null, null, null, null], n: [null, null, null, null]
        };
    }

    // ------------------------------------------------------------ arms check (replaces calibration)
    startCalibration() {
        this.isCalibrating = true;
        this.calibrationComplete = false;
        this.calibWarning = false;
        this.calibPhase = 'CHECK';
        this._prog = 0;
        this._cb = { t0: null, log: [], sw: [], torso: [] };
        this.frameLog = [];
        this.bio.reset();
    }

    retryCalibration() { this.startCalibration(); }

    getCalibStep() { return 0; }
    getCalibCount() { return null; }
    getCalibPrompt() {
        return 'Sit facing the camera — show both arms (shoulders, elbows, hands)' +
            (this.calibWarning ? '\nSome joints not clearly visible — counting may be less accurate' : '');
    }
    getCalibProgress() { return this._prog; }

    /** Returns true when the arms check is done. */
    processCalibrationFrame(lm, world, t) {
        if (!this.isCalibrating) return false;
        const cfg = CONFIG.sledPull, cb = this._cb;
        if (cb.t0 === null) cb.t0 = t;
        this.lastLm = lm;
        const ok = !!lm && [11, 12, 13, 14, 15, 16].every(i => lm[i].visibility >= 0.5);
        cb.log.push({ t, ok });
        if (lm) {
            const sw = PoseUtils.distancePx(lm[11], lm[12]);
            if (sw > 20) cb.sw.push(sw);
            if (world) {
                this.bio.addCalibrationFrame(lm, world);
                const sm = bioMid(world[11], world[12]), hm = bioMid(world[23], world[24]);
                const tl = PoseUtils.distance3D(sm, hm);
                if (tl > 0.15) cb.torso.push(tl);
            }
        }
        const win = cb.log.filter(f => f.t >= t - cfg.armsCheckMs);
        const frac = win.length ? win.filter(f => f.ok).length / win.length : 0;
        const el = t - cb.t0;
        this._prog = Math.min(1, el / cfg.armsCheckMs) * Math.min(1, frac / cfg.armsCheckPass);
        if (el >= cfg.armsCheckMs && frac >= cfg.armsCheckPass) return this._finishCheck(false);
        if (el >= cfg.armsCheckMaxMs) return this._finishCheck(true);
        return false;
    }

    _finishCheck(warn) {
        const cb = this._cb;
        this.calibWarning = warn;
        this.SW = BioMath.median(cb.sw) || (0.25 * PoseUtils.vw);
        if (cb.torso.length) this.torso3D = BioMath.median(cb.torso);
        this.bio.finalizeCalibration();
        this.isCalibrating = false;
        this.calibrationComplete = true;
        this.calibPhase = 'DONE';
        this._prog = 1;
        return true;
    }

    /** Green ticks on each detected joint during the arms check. */
    drawCalibOverlay(ctx, engine) {
        const lm = this.lastLm;
        if (!lm) return;
        ctx.save();
        ctx.lineWidth = 3;
        for (const i of [11, 12, 13, 14, 15, 16]) {
            if (lm[i].visibility < 0.5) continue;
            const p = engine.toScreen(lm[i]);
            ctx.strokeStyle = '#4cdf7c'; ctx.shadowColor = '#4cdf7c'; ctx.shadowBlur = 10;
            ctx.beginPath(); ctx.arc(p.x, p.y, 15, 0, 2 * Math.PI); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(p.x - 6, p.y); ctx.lineTo(p.x - 1, p.y + 5); ctx.lineTo(p.x + 7, p.y - 6); ctx.stroke();
        }
        ctx.restore();
    }

    // ------------------------------------------------------------ test
    startTest() {
        this.testStartTime = performance.now();
        this.testRunning = true;
        this.repCount = 0;
        this.armCounts = { L: 0, R: 0 };
        this.repTimes = [];
        this.reachDistances = [];
        this.currentRepStartTime = this.testStartTime;
        this.hands = { L: this._newHand(), R: this._newHand() };
        const oe = CONFIG.tracking.oneEuro;
        this.filters = { L: new OneEuroFilter(oe.minCutoff, oe.beta, oe.dCutoff), R: new OneEuroFilter(oe.minCutoff, oe.beta, oe.dCutoff) };
        this.bio.startTest(this.testStartTime);
    }

    stopTest() {
        this.testRunning = false;
        this.testElapsed = performance.now() - this.testStartTime;
    }

    _handSize(lm, d) {
        const w = lm[d.w], i = lm[d.i], p = lm[d.p];
        if (!w || !i || !p || i.visibility < CONFIG.sledPull.cueMinVis || p.visibility < CONFIG.sledPull.cueMinVis) return null;
        return PoseUtils.distancePx(w, i) + PoseUtils.distancePx(w, p);
    }

    /** Raw cues [upperArm, depth, size, drop] (larger = more pulled back) plus wrist px and forward depth. */
    _rawCues(key, lm, world) {
        const d = SeatedRowStation.ARM[key], minV = CONFIG.sledPull.cueMinVis, SW = this.SW;
        const sh = lm[d.s], el = lm[d.e], wr = lm[d.w];
        const out = { c: [null, null, null, null], wrist: null, depthF: null };
        if (sh.visibility >= minV && el.visibility >= minV) out.c[0] = PoseUtils.distancePx(sh, el) / SW;
        if (world && sh.visibility >= minV && wr.visibility >= minV) {
            const fwd = world[d.s].z - world[d.w].z; // positive = hand towards the camera
            out.c[1] = -fwd;
            out.depthF = fwd;
        }
        const size = (wr.visibility >= minV) ? this._handSize(lm, d) : null;
        if (size !== null) out.c[2] = -(size / SW);
        if (sh.visibility >= minV && wr.visibility >= minV) {
            out.c[3] = (wr.y - sh.y) * PoseUtils.vh / SW;
            out.wrist = { x: wr.x * PoseUtils.vw, y: wr.y * PoseUtils.vh };
        }
        return out;
    }

    processFrame(lm, world, t) {
        if (!this.testRunning || !lm) return;
        const now = performance.now();
        this.testElapsed = now - this.testStartTime;
        if (this.testElapsed >= this.testDuration) { this.stopTest(); return; }
        this.lastLm = lm;

        for (const k of ['L', 'R']) this._updateHand(k, lm, world, now);
        const L = this.hands.L, R = this.hands.R;
        this.bio.sample(now, lm, world, { sL: L.idle && !L.everActive ? null : 1 - L.p, sR: R.idle && !R.everActive ? null : 1 - R.p });

        const f = (h) => `${h.state[0]} p=${h.p.toFixed(2)}${h.idle ? ' idle' : ''} n=[${h.n.map(v => v === null ? '-' : v.toFixed(2)).join(' ')}] #${h.count}`;
        this.debugData = { L: f(L), R: f(R), total: this.repCount, SW: this.SW ? this.SW.toFixed(0) : '-' };
        this._log(now);
    }

    _updateHand(key, lm, world, now) {
        const cfg = CONFIG.sledPull, h = this.hands[key];
        const W = cfg.cueWeights, MR = cfg.cueMinRange;
        const names = ['upperArm', 'depth', 'size', 'drop'];
        const rc = this._rawCues(key, lm, world);
        h.raw = rc.c;

        const trim = (arr) => { while (arr.length && arr[0].t < now - cfg.normWindowMs) arr.shift(); };
        if (rc.wrist) h.win.wrist.push({ t: now, x: rc.wrist.x, y: rc.wrist.y });
        if (rc.depthF !== null) h.win.depthF.push({ t: now, v: rc.depthF });
        trim(h.win.wrist); trim(h.win.depthF);

        let num = 0, den = 0;
        names.forEach((nm, i) => {
            const w = h.win[nm], v = rc.c[i];
            if (v !== null) w.push({ t: now, v });
            trim(w);
            h.n[i] = null;
            if (v === null || w.length < 3) return;
            let mn = Infinity, mx = -Infinity;
            for (const s of w) { if (s.v < mn) mn = s.v; if (s.v > mx) mx = s.v; }
            if (mx - mn >= MR[nm]) {
                h.n[i] = (v - mn) / (mx - mn);
                num += W[nm] * h.n[i];
                den += W[nm];
            }
        });

        if (den <= 0) { h.idle = true; h.pendT = null; h.backPendT = null; return; } // hand idle: hold p, nothing counts
        h.idle = false;
        h.everActive = true;
        h.p = Math.max(0, Math.min(1, this.filters[key].filter(num / den * 100, now) / 100));

        if (h.state === 'ARMED') {
            if (h.p <= cfg.forwardThresh || h.lastLowT === null) h.lastLowT = now;
            if (h.p >= cfg.backThresh) {
                if (h.pendT === null) h.pendT = now;
                if (now - h.pendT >= cfg.holdMs && this._moved(h) && now - h.lastCountT >= cfg.minPullIntervalMs) {
                    this._count(key, h, now);
                }
            } else {
                h.pendT = null;
            }
        } else { // BACK
            if (h.p <= cfg.forwardThresh) {
                if (h.backPendT === null) h.backPendT = now;
                if (now - h.backPendT >= cfg.holdMs) {
                    h.state = 'ARMED';
                    h.backPendT = null;
                    h.pendT = null;
                    h.armedSince = now;
                    h.lastLowT = now;
                    this.bio.fwd(now, key);
                }
            } else {
                h.backPendT = null;
            }
        }
    }

    /** Cycle amplitude gate (deliberately small): any visible pulling action passes. */
    _moved(h) {
        const cfg = CONFIG.sledPull, SW = this.SW;
        const rng = (arr, k) => { if (arr.length < 2) return 0; let mn = Infinity, mx = -Infinity; for (const s of arr) { if (s[k] < mn) mn = s[k]; if (s[k] > mx) mx = s[k]; } return mx - mn; };
        const wr = h.win.wrist;
        const wristMove = Math.hypot(rng(wr, 'x'), rng(wr, 'y')) / SW;
        const depthMove = rng(h.win.depth, 'v');
        const armMove = rng(h.win.upperArm, 'v');
        return wristMove >= cfg.minWristMove || depthMove >= cfg.minDepthMove || armMove >= cfg.minUpperArmMove;
    }

    _count(key, h, now) {
        this.repCount++;
        this.armCounts[key]++;
        h.count++;
        this.repTimes.push(now - this.currentRepStartTime);
        this.currentRepStartTime = now;
        const peakFwd = h.win.depthF.length ? Math.max(0, ...h.win.depthF.map(s => s.v)) : 0;
        this.reachDistances.push(peakFwd / (this.torso3D || 0.5));
        this.bio.pull({ arm: key, tStart: h.lastLowT !== null ? h.lastLowT : now - 400, tEnd: now, tFwd: h.armedSince });
        h.lastCountT = now;
        h.flashUntil = now + 300;
        h.state = 'BACK';
        h.pendT = null;
        h.backPendT = null;
    }

    _log(now) {
        if (!this.logEnabled || now - this._lastLogT < 33) return;
        this._lastLogT = now;
        const row = [now.toFixed(0)];
        for (const k of ['L', 'R']) {
            const h = this.hands[k];
            h.raw.forEach(v => row.push(v === null ? '' : v.toFixed(4)));
            h.n.forEach(v => row.push(v === null ? '' : v.toFixed(3)));
            row.push(h.p.toFixed(3), h.state, h.count);
        }
        this.frameLog.push(row);
    }

    getFrameLogCSV() {
        const h = ['t_ms'];
        for (const k of ['L', 'R']) h.push(`${k}_c1`, `${k}_c2`, `${k}_c3`, `${k}_c4`, `${k}_n1`, `${k}_n2`, `${k}_n3`, `${k}_n4`, `${k}_p`, `${k}_state`, `${k}_count`);
        return h.join(',') + '\n' + this.frameLog.map(r => r.join(',')).join('\n');
    }

    // ------------------------------------------------------------ live feedback
    getCues() { return []; }   // no rejection cues in v1.3

    getHud(now = performance.now()) {
        const out = {};
        for (const k of ['L', 'R']) {
            const h = this.hands[k];
            out[k] = { state: h.state, s: Math.max(0, Math.min(1, 1 - h.p)), count: h.count, flash: now < h.flashUntil };
        }
        return out;
    }

    /** Wrist markers: green while ARMED (forward), coral (default) while BACK. */
    getHighlight() {
        const joints = [];
        if (this.hands.L.state === 'ARMED') joints.push(15);
        if (this.hands.R.state === 'ARMED') joints.push(16);
        return joints.length ? { segments: [], joints } : null;
    }

    drawOverlay() { /* nothing extra */ }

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
