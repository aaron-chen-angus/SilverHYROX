/**
 * Silver HYROX Home Challenge - Station 2: 30s SLED PULL (front-facing, v1.2)
 *
 * REPURPOSED: this file keeps its name, class name (SeatedRowStation) and the
 * app-state key `seatedRow` so the data contract is unchanged. It now holds Sled Pull.
 * Config comes from CONFIG.sledPull.
 *
 * SETUP: same phone position as Station 1 - upright, in front, participant faces the camera.
 *
 * MOVEMENT: hand-over-hand rope pull. Each hand reaches FORWARD (towards the camera, chest
 * height) and pulls BACK (to the hip/waist). One pull = one hand FORWARD -> BACK. A hand must
 * reset FORWARD before it can count again. Hands must ALTERNATE; both hands together do not count.
 *
 * Per-hand position signal s (1 = forward, 0 = back) is a weighted fusion of:
 *   heightCue (wrist height between hip and calibrated forward wrist height),
 *   depthCue  (world-z depth of the wrist in front of the shoulder),
 *   sizeCue   (apparent hand size: closer to the camera = bigger).
 * Cues whose landmarks are not visible are dropped and the weights renormalised.
 */

class SeatedRowStation {
    constructor() {
        this.bio = new SledPullBiomech();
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
        this.calibFailed = false;
        this.calibMsg = '';
        this.calibPhase = 'IDLE';
        this._cb = null;
        this._prog = 0;

        this.refs = { L: null, R: null };   // adaptive references
        this.refs0 = { L: null, R: null };  // calibrated references
        this.torso3D = 0.5;

        const oe = CONFIG.tracking.oneEuro;
        this.filters = { L: new OneEuroFilter(oe.minCutoff, oe.beta, oe.dCutoff), R: new OneEuroFilter(oe.minCutoff, oe.beta, oe.dCutoff) };
        this.hands = { L: this._newHand(), R: this._newHand() };
        this.pending = null;

        this.repCount = 0;
        this.armCounts = { L: 0, R: 0 };
        this.simultaneousRejects = 0;
        this.sameHandRejects = 0;
        this.repTimes = [];
        this.reachDistances = [];
        this.currentRepStartTime = null;
        this.lastCountedArm = null;
        this.cues = { L: null, R: null };

        this.testStartTime = null;
        this.testElapsed = 0;
        this.testRunning = false;
        this.testDuration = CONFIG.sledPull.durationSeconds * 1000;

        this.debugData = {};
        this.bio.reset();
    }

    _newHand() {
        return {
            state: 'UNKNOWN', pend: null, pendT: 0, s: 0, valid: false, lastCountT: -Infinity,
            fwdEnterT: null, leaveT: null,
            peak: { wristY: 1, depth: 0, size: 0 },
            cues: { h: null, d: null, z: null }
        };
    }

    // ------------------------------------------------------------ calibration
    startCalibration() {
        this.isCalibrating = true;
        this.calibrationComplete = false;
        this.calibFailed = false;
        this.calibMsg = '';
        this.calibPhase = 'WAIT';
        this._prog = 0;
        this._cb = {
            t0: null, visSince: null, recStart: null,
            L: { y: [], depth: [], size: [], arm: [] }, R: { y: [], depth: [], size: [], arm: [] },
            torso: []
        };
        this.bio.reset();
    }

    retryCalibration() { this.startCalibration(); }

    getCalibPrompt() {
        if (this.calibFailed) return this.calibMsg;
        return 'Reach both arms forward at chest height, palms facing the camera. Hold…';
    }

    getCalibProgress() { return this._prog; }

    _fail(msg) { this.calibFailed = true; this.calibMsg = msg; this.isCalibrating = false; return false; }

    _handSize(lm, d) {
        const w = lm[d.w], i = lm[d.i], p = lm[d.p];
        if (!w || !i || !p || i.visibility < 0.4 || p.visibility < 0.4) return null;
        return PoseUtils.distancePx(w, i) + PoseUtils.distancePx(w, p);
    }

    /** Returns true when calibration is complete. */
    processCalibrationFrame(lm, world, t) {
        if (!this.isCalibrating) return false;
        const cfg = CONFIG.sledPull, cb = this._cb, A = SeatedRowStation.ARM;
        if (cb.t0 === null) cb.t0 = t;
        if (this.calibPhase === 'WAIT' && t - cb.t0 > cfg.calibTimeoutMs) {
            return this._fail('Show BOTH hands to the camera');
        }
        if (!lm) { cb.visSince = null; return false; }

        const bothVis = lm[15].visibility > 0.5 && lm[16].visibility > 0.5 && lm[11].visibility > 0.5 && lm[12].visibility > 0.5;

        if (this.calibPhase === 'WAIT') {
            if (bothVis) {
                if (cb.visSince === null) cb.visSince = t;
                this._prog = Math.min(1, (t - cb.visSince) / 500) * 0.3;
                if (t - cb.visSince >= 500) { this.calibPhase = 'RECORD'; cb.recStart = t; }
            } else {
                cb.visSince = null;
                this._prog = 0;
            }
            return false;
        }

        // RECORD
        if (bothVis) {
            for (const k of ['L', 'R']) {
                const d = A[k];
                cb[k].y.push(lm[d.w].y);
                if (world) {
                    cb[k].depth.push(world[d.s].z - world[d.w].z);
                    cb[k].arm.push(PoseUtils.distance3D(world[d.s], world[d.e]) + PoseUtils.distance3D(world[d.e], world[d.w]));
                }
                const sz = this._handSize(lm, d);
                if (sz !== null) cb[k].size.push(sz);
            }
            if (world) {
                const sm = { x: (world[11].x + world[12].x) / 2, y: (world[11].y + world[12].y) / 2, z: (world[11].z + world[12].z) / 2 };
                const hm = { x: (world[23].x + world[24].x) / 2, y: (world[23].y + world[24].y) / 2, z: (world[23].z + world[24].z) / 2 };
                cb.torso.push(PoseUtils.distance3D(sm, hm));
            }
            this.bio.addCalibrationFrame(lm, world);
        }
        this._prog = 0.3 + 0.7 * Math.min(1, (t - cb.recStart) / cfg.calibHoldMs);
        if (t - cb.recStart >= cfg.calibHoldMs && cb.L.y.length >= 8 && cb.R.y.length >= 8) {
            for (const k of ['L', 'R']) {
                this.refs0[k] = {
                    wristY: BioMath.median(cb[k].y),
                    depth: cb[k].depth.length ? BioMath.median(cb[k].depth) : 0,
                    size: cb[k].size.length >= 5 ? BioMath.median(cb[k].size) : null,
                    arm: cb[k].arm.length ? BioMath.median(cb[k].arm) : null
                };
                this.refs[k] = { ...this.refs0[k] };
            }
            if (cb.torso.length) this.torso3D = BioMath.median(cb.torso);
            this.bio.finalizeCalibration();
            this.isCalibrating = false;
            this.calibrationComplete = true;
            this.calibPhase = 'DONE';
            this._prog = 1;
            return true;
        }
        return false;
    }

    // ------------------------------------------------------------ test
    startTest() {
        this.testStartTime = performance.now();
        this.testRunning = true;
        this.repCount = 0;
        this.armCounts = { L: 0, R: 0 };
        this.simultaneousRejects = 0;
        this.sameHandRejects = 0;
        this.repTimes = [];
        this.reachDistances = [];
        this.lastCountedArm = null;
        this.pending = null;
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

    /** Fused position signal for one hand. Returns null if no cue is usable. */
    _signal(key, lm, world, now) {
        const cfg = CONFIG.sledPull, W = cfg.cueWeights, d = SeatedRowStation.ARM[key], ref = this.refs[key];
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const sh = lm[d.s], wr = lm[d.w], hp = lm[d.h];
        let sum = 0, wsum = 0;
        const cues = { h: null, d: null, z: null };
        let depthRaw = null, sizeRaw = null;

        if (wr.visibility >= 0.4 && hp.visibility >= 0.4) {
            const den = hp.y - ref.wristY;
            if (den > 0.02) { cues.h = clamp((hp.y - wr.y) / den, 0, 1.2); sum += W.height * cues.h; wsum += W.height; }
        }
        if (world && wr.visibility >= 0.4 && sh.visibility >= 0.4) {
            depthRaw = world[d.s].z - world[d.w].z;
            if (ref.depth >= 0.05) { cues.d = clamp(depthRaw / ref.depth, 0, 1.2); sum += W.depth * cues.d; wsum += W.depth; }
        }
        sizeRaw = this._handSize(lm, d);
        if (sizeRaw !== null && ref.size) {
            const r = cfg.sizeBackRatio;
            cues.z = clamp((sizeRaw / ref.size - r) / (1 - r), 0, 1.2);
            sum += W.size * cues.z; wsum += W.size;
        }
        if (!wsum) return null;
        const raw = sum / wsum;
        const s = this.filters[key].filter(raw * 100, now) / 100;
        return { s: Math.max(0, Math.min(1.2, s)), cues, depthRaw, sizeRaw, wristY: wr.y };
    }

    processFrame(lm, world, t) {
        if (!this.testRunning || !lm) return;
        const now = performance.now();
        this.testElapsed = now - this.testStartTime;
        if (this.testElapsed >= this.testDuration) { this.stopTest(); return; }

        const sig = { L: this._signal('L', lm, world, now), R: this._signal('R', lm, world, now) };
        for (const k of ['L', 'R']) {
            const h = this.hands[k];
            h.valid = !!sig[k];
            if (sig[k]) { h.s = sig[k].s; h.cues = sig[k].cues; }
        }
        this.bio.sample(now, lm, world, { sL: this.hands.L.valid ? this.hands.L.s : null, sR: this.hands.R.valid ? this.hands.R.s : null });

        for (const k of ['L', 'R']) if (sig[k]) this._updateHand(k, sig[k], now);

        // Resolve a pending pull once the "both hands together" window has passed
        if (this.pending && now - this.pending.t >= CONFIG.sledPull.simultaneousWindowMs) {
            const p = this.pending;
            this.pending = null;
            this._resolve(p);
        }

        const f = (k) => { const h = this.hands[k]; return `${h.state[0]} s=${h.s.toFixed(2)} (h=${h.cues.h === null ? '-' : h.cues.h.toFixed(2)} d=${h.cues.d === null ? '-' : h.cues.d.toFixed(2)} z=${h.cues.z === null ? '-' : h.cues.z.toFixed(2)})`; };
        this.debugData = {
            L: f('L'), R: f('R'), counts: `${this.armCounts.L} | ${this.armCounts.R}`,
            rejects: `simul ${this.simultaneousRejects} / same-hand ${this.sameHandRejects}`
        };
    }

    _updateHand(key, sg, now) {
        const cfg = CONFIG.sledPull;
        const h = this.hands[key];
        if (h.state === 'FORWARD') {
            const pk = h.peak;
            pk.wristY = Math.min(pk.wristY, sg.wristY);
            if (sg.depthRaw !== null) pk.depth = Math.max(pk.depth, sg.depthRaw);
            if (sg.sizeRaw !== null) pk.size = Math.max(pk.size, sg.sizeRaw);
            if (h.s < cfg.forwardThresh) { if (h.leaveT === null) h.leaveT = now; } else h.leaveT = null;
        }
        let desired = h.state;
        if (h.s >= cfg.forwardThresh) desired = 'FORWARD';
        else if (h.s <= cfg.backThresh) desired = 'BACK';
        if (desired !== h.state) {
            if (h.pend === desired) {
                if (now - h.pendT >= cfg.holdMs) { h.pend = null; this._transition(key, desired, now); }
            } else { h.pend = desired; h.pendT = now; }
        } else {
            h.pend = null;
        }
    }

    _transition(key, to, now) {
        const h = this.hands[key];
        const prev = h.state;
        h.state = to;
        if (to === 'FORWARD') {
            h.fwdEnterT = now;
            h.leaveT = null;
            h.peak = { wristY: 1, depth: 0, size: 0 };
            this.bio.fwd(now, key);
        } else if (to === 'BACK' && prev === 'FORWARD') {
            this._candidate(key, now);
        }
    }

    _candidate(key, now) {
        const cfg = CONFIG.sledPull;
        const h = this.hands[key], other = key === 'L' ? 'R' : 'L', oh = this.hands[other];
        const cand = {
            arm: key, t: now, tStart: h.leaveT !== null ? h.leaveT : now - 300, tFwd: h.fwdEnterT,
            otherOk: oh.s >= cfg.otherHandMin || oh.state === 'FORWARD',
            peak: { ...h.peak }
        };
        const p = this.pending;
        if (p && p.arm !== key && now - p.t <= cfg.simultaneousWindowMs) {
            // Both hands pulled back together
            this.pending = null;
            this._reject('simultaneous', now, ['L', 'R']);
            return;
        }
        if (p) { this.pending = null; this._resolve(p); }
        this.pending = cand;
    }

    _reject(type, now, sides) {
        if (type === 'simultaneous') { this.simultaneousRejects++; } else { this.sameHandRejects++; }
        const text = type === 'simultaneous' ? 'ONE HAND AT A TIME' : 'SWITCH HANDS';
        for (const s of sides) this.cues[s] = { text, until: now + 1000 };
        this.bio.reject(now, type, sides.length === 1 ? sides[0] : null);
    }

    _resolve(c) {
        const cfg = CONFIG.sledPull;
        const h = this.hands[c.arm];
        if (!c.otherOk) { this._reject('simultaneous', c.t, [c.arm]); return; }
        if (cfg.requireAlternation && this.lastCountedArm === c.arm) { this._reject('sameHand', c.t, [c.arm]); return; }
        if (c.t - h.lastCountT < cfg.minPullIntervalMs) return;

        this.repCount++;
        this.armCounts[c.arm]++;
        this.repTimes.push(c.t - this.currentRepStartTime);
        this.currentRepStartTime = c.t;
        this.lastCountedArm = c.arm;
        h.lastCountT = c.t;
        this.reachDistances.push(c.peak.depth / (this.torso3D || 0.5));
        this.bio.pull({ arm: c.arm, tStart: c.tStart, tEnd: c.t, tFwd: c.tFwd });

        // Auto-adapt this hand's references toward the observed peak (clamped to the calibration)
        if (cfg.adaptRefs) {
            const a = cfg.adaptAlpha, cl = cfg.adaptClamp;
            const ref = this.refs[c.arm], r0 = this.refs0[c.arm];
            const mix = (cur, obs, base) => Math.max(base * (1 - cl), Math.min(base * (1 + cl), cur * (1 - a) + obs * a));
            if (c.peak.wristY < 1) ref.wristY = mix(ref.wristY, c.peak.wristY, r0.wristY);
            if (r0.depth >= 0.05 && c.peak.depth > 0) ref.depth = mix(ref.depth, c.peak.depth, r0.depth);
            if (r0.size && c.peak.size > 0) ref.size = mix(ref.size, c.peak.size, r0.size);
        }
    }

    // ------------------------------------------------------------ live feedback
    getCues(now) {
        const out = [];
        for (const k of ['L', 'R']) {
            if (this.cues[k] && now < this.cues[k].until) out.push({ side: k, text: this.cues[k].text });
        }
        return out;
    }

    getHud() {
        const out = {};
        for (const k of ['L', 'R']) {
            const h = this.hands[k];
            out[k] = { state: h.state, s: Math.max(0, Math.min(1, h.valid ? h.s : 0)), count: this.armCounts[k] };
        }
        return out;
    }

    getHighlight() {
        const joints = [];
        if (this.hands.L.state === 'FORWARD') joints.push(15);
        if (this.hands.R.state === 'FORWARD') joints.push(16);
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
