/**
 * Silver HYROX Home Challenge - Station 1: 30s WALL BALLS (front-facing, v1.2)
 *
 * REPURPOSED: this file keeps its name, class name (SitToStandStation) and the
 * app-state key `sitToStand` so the data contract is unchanged. It now holds Wall Balls.
 * Config comes from CONFIG.wallBalls.
 *
 * SETUP: phone upright, directly IN FRONT of the participant; participant faces the camera.
 *
 * PRINCIPLE: a rep is the HEAD going from seated height (or lower) to standing
 * height (or higher). Both heights are measured on the participant during a
 * guided calibration (sit -> stand tall -> sit). There is no arms-up gate and no
 * joint-angle gate.
 *
 * Coordinates: headY is a normalised image y (0 = top, 1 = bottom), so standing = SMALLER y.
 *
 * COUNTING (lenient, tolerance bands):
 *   topLine    = standing + topTolerance    * range   (reach 85% of standing height)
 *   bottomLine = seated   - bottomTolerance * range
 *   UNKNOWN -> DOWN when y >= bottomLine
 *   DOWN    -> UP   when y <= topLine   (REP COUNTED on reaching UP)
 *   UP      -> DOWN when y >= bottomLine (re-arms)
 *   Partial rise (past 50%, back to DOWN without reaching topLine) = "STAND TALL" cue, not counted.
 */

class SitToStandStation {
    constructor() {
        this.bio = new WallBallsBiomech();
        this.reset();
    }

    reset() {
        this.state = 'UNKNOWN'; // UNKNOWN, DOWN, UP
        this.isCalibrating = false;
        this.calibrationComplete = false;
        this.calibFailed = false;
        this.calibMsg = '';
        this.calibPhase = 'IDLE';
        this._cb = null;
        this._prog = 0;

        this.eyeOffset = 0.02;      // nose.y - mean(eyes/ears).y (for the head fallback)
        this.shoulderOffset = 0.45; // (shoulderMid.y - head.y) / torso (for the last-resort fallback)
        this.cal = null;
        this.seatedHeadY = null;    // current (adaptive) values
        this.standingHeadY = null;
        this.topLine = null; this.bottomLine = null; this.midLine = null;

        this.repCount = 0;
        this.partialCount = 0;
        this.repTimes = [];
        this.currentRepStartTime = null;
        this.lastCountT = -Infinity;
        this.lastUpCounted = false;
        this.passedHalf = false;
        this.downMax = null;
        this.upMin = null;
        this.prevDownMax = null;

        this.pendingState = null;
        this.pendingStateTime = 0;

        this.cue = null;
        this.flashUntil = 0;
        this.lastLm = null;
        this.lastHead = null;

        this.testStartTime = null;
        this.testElapsed = 0;
        this.testRunning = false;
        this.testDuration = CONFIG.wallBalls.durationSeconds * 1000;

        this.debugData = {};
        this.bio.reset();
    }

    // ------------------------------------------------------------ head point
    _head(lm) {
        const n = lm[0];
        if (n && n.visibility > 0.5) return n.y;
        let s = 0, c = 0;
        for (let i = 1; i <= 8; i++) { if (lm[i] && lm[i].visibility > 0.5) { s += lm[i].y; c++; } }
        if (c) return s / c + this.eyeOffset;
        const shy = (lm[11].y + lm[12].y) / 2, hy = (lm[23].y + lm[24].y) / 2;
        return shy - this.shoulderOffset * Math.max(0.05, hy - shy);
    }

    _updateLines() {
        const c = CONFIG.wallBalls;
        const range = this.seatedHeadY - this.standingHeadY;
        this.topLine = this.standingHeadY + c.topTolerance * range;
        this.bottomLine = this.seatedHeadY - c.bottomTolerance * range;
        this.midLine = this.seatedHeadY - 0.5 * range;
    }

    // ------------------------------------------------------------ calibration
    startCalibration() {
        this.isCalibrating = true;
        this.calibrationComplete = false;
        this.calibFailed = false;
        this.calibMsg = '';
        this.calibPhase = 'SEATED';
        this._prog = 0;
        this._cb = { t0: null, seated: [], buf: [], standStart: null, holdStart: null, standS: [], sitStart: null, sitOkSince: null };
        this.bio.reset();
    }

    retryCalibration() { this.startCalibration(); }

    getCalibPrompt() {
        if (this.calibFailed) return this.calibMsg;
        switch (this.calibPhase) {
            case 'SEATED': return 'SIT BACK — hold still';
            case 'STAND_WAIT':
            case 'STAND_HOLD': return 'NOW STAND UP TALL — hold';
            case 'SIT_BACK': return 'SIT BACK DOWN';
            default: return '';
        }
    }

    getCalibProgress() { return this._prog; }

    _fail(msg) {
        this.calibFailed = true;
        this.calibMsg = msg;
        this.isCalibrating = false;
        return false;
    }

    _complete() {
        this.isCalibrating = false;
        this.calibrationComplete = true;
        this.calibPhase = 'DONE';
        this._prog = 1;
        this.state = 'UNKNOWN';
        return true;
    }

    /** Returns true when the whole guided calibration (sit, stand, sit back) is complete. */
    processCalibrationFrame(lm, world, t) {
        if (!this.isCalibrating) return false;
        const cfg = CONFIG.wallBalls, cb = this._cb;

        // Timeout while waiting for the stand
        if ((this.calibPhase === 'STAND_WAIT' || this.calibPhase === 'STAND_HOLD') &&
            t - cb.standStart > cfg.calibTimeoutMs) {
            return this._fail("Couldn't see you stand — try again");
        }
        if (!lm) return false;
        const head = this._head(lm);

        if (this.calibPhase === 'SEATED') {
            if (cb.t0 === null) cb.t0 = t;
            const n = lm[0];
            let es = 0, ec = 0;
            for (let i = 1; i <= 8; i++) { if (lm[i].visibility > 0.5) { es += lm[i].y; ec++; } }
            cb.seated.push({
                head, nose: n.visibility > 0.5 ? n.y : null, eyes: ec ? es / ec : null,
                sh: (lm[11].y + lm[12].y) / 2, hy: (lm[23].y + lm[24].y) / 2
            });
            this.bio.addCalibrationFrame(lm, world);
            this._prog = Math.min(1, (t - cb.t0) / cfg.seatedHoldMs) * 0.33;
            if (t - cb.t0 >= cfg.seatedHoldMs && cb.seated.length >= 10) {
                const S = cb.seated;
                const both = S.filter(s => s.nose !== null && s.eyes !== null);
                if (both.length >= 5) this.eyeOffset = BioMath.median(both.map(s => s.nose - s.eyes));
                const wn = S.filter(s => s.nose !== null);
                if (wn.length >= 5) this.shoulderOffset = BioMath.median(wn.map(s => (s.sh - s.nose) / Math.max(0.05, s.hy - s.sh)));
                this.seatedHeadY = BioMath.median((wn.length >= 5 ? wn.map(s => s.nose) : S.map(s => s.head)));
                this.calibPhase = 'STAND_WAIT';
                cb.standStart = t;
                cb.buf = [];
            }
            return false;
        }

        if (this.calibPhase === 'STAND_WAIT') {
            const rise = this.seatedHeadY - head;
            cb.buf.push({ t, y: head });
            while (cb.buf.length && cb.buf[0].t < t - 600) cb.buf.shift();
            this._prog = 0.33 + 0.17 * Math.max(0, Math.min(1, rise / cfg.standDetectFrac));
            const span = cb.buf[cb.buf.length - 1].t - cb.buf[0].t;
            if (rise >= cfg.standDetectFrac && span >= 550 && BioMath.std(cb.buf.map(b => b.y)) < cfg.standStableStd) {
                this.calibPhase = 'STAND_HOLD';
                cb.holdStart = t;
                cb.standS = [];
            }
            return false;
        }

        if (this.calibPhase === 'STAND_HOLD') {
            if (this.seatedHeadY - head < cfg.standDetectFrac * 0.6) { // dropped back down
                this.calibPhase = 'STAND_WAIT';
                cb.buf = [];
                return false;
            }
            cb.standS.push(head);
            this._prog = 0.5 + 0.35 * Math.min(1, (t - cb.holdStart) / cfg.standHoldMs);
            if (t - cb.holdStart >= cfg.standHoldMs) {
                this.standingHeadY = BioMath.median(cb.standS);
                const range = this.seatedHeadY - this.standingHeadY;
                if (range < cfg.minRangeFrac) {
                    return this._fail('Stand up fully / step back so your head stays in view');
                }
                this.cal = { seated: this.seatedHeadY, standing: this.standingHeadY };
                this._updateLines();
                this.bio.finalizeCalibration({ seated: this.seatedHeadY, standing: this.standingHeadY, top: this.topLine, bottom: this.bottomLine });
                this.calibPhase = 'SIT_BACK';
                cb.sitStart = t;
            }
            return false;
        }

        if (this.calibPhase === 'SIT_BACK') {
            this._prog = 0.9;
            if (head >= this.bottomLine) {
                if (cb.sitOkSince === null) cb.sitOkSince = t;
                if (t - cb.sitOkSince >= 400) return this._complete();
            } else {
                cb.sitOkSince = null;
            }
            if (t - cb.sitStart > 6000) return this._complete();
        }
        return false;
    }

    // ------------------------------------------------------------ test
    startTest() {
        this.testStartTime = performance.now();
        this.testRunning = true;
        this.repCount = 0;
        this.partialCount = 0;
        this.repTimes = [];
        this.currentRepStartTime = this.testStartTime;
        this.lastCountT = -Infinity;
        this.state = 'UNKNOWN';
        this.pendingState = null;
        this.passedHalf = false;
        this.downMax = null;
        this.upMin = null;
        this.bio.startTest(this.testStartTime);
    }

    stopTest() {
        this.testRunning = false;
        this.testElapsed = performance.now() - this.testStartTime;
    }

    processFrame(lm, world, t) {
        if (!this.testRunning || !lm) return;
        const now = performance.now();
        this.testElapsed = now - this.testStartTime;
        if (this.testElapsed >= this.testDuration) { this.stopTest(); return; }

        const cfg = CONFIG.wallBalls;
        const y = this._head(lm);
        this.lastLm = lm;
        this.lastHead = y;
        this.bio.sample(now, lm, world, { head: y, state: this.state });

        // Partial rise tracking (feedback only)
        if (this.state === 'DOWN') {
            this.downMax = this.downMax === null ? y : Math.max(this.downMax, y);
            if (y <= this.midLine) this.passedHalf = true;
            else if (y >= this.bottomLine && this.passedHalf) {
                this.passedHalf = false;
                this.partialCount++;
                this.cue = { text: 'STAND TALL', until: now + 1000 };
                this.bio.partial(now);
            }
        } else if (this.state === 'UP') {
            this.upMin = this.upMin === null ? y : Math.min(this.upMin, y);
        }

        // State machine with persistence
        let desired = this.state;
        if (this.state === 'UNKNOWN') { if (y >= this.bottomLine) desired = 'DOWN'; }
        else if (this.state === 'DOWN') { if (y <= this.topLine) desired = 'UP'; }
        else if (this.state === 'UP') { if (y >= this.bottomLine) desired = 'DOWN'; }

        if (desired !== this.state) {
            if (this.pendingState === desired) {
                if (now - this.pendingStateTime >= cfg.statePersistenceMs) {
                    this._applyState(desired, y, now);
                    this.pendingState = null;
                }
            } else {
                this.pendingState = desired;
                this.pendingStateTime = now;
            }
        } else {
            this.pendingState = null;
        }

        this.debugData = {
            headY: y.toFixed(3),
            seated: this.seatedHeadY.toFixed(3), standing: this.standingHeadY.toFixed(3),
            topLine: this.topLine.toFixed(3), bottomLine: this.bottomLine.toFixed(3),
            state: this.state, reps: this.repCount, partials: this.partialCount
        };
    }

    _applyState(next, y, now) {
        const cfg = CONFIG.wallBalls;
        const prev = this.state;
        this.state = next;
        if (prev === 'UNKNOWN') { this.downMax = y; return; }
        if (prev === 'DOWN' && next === 'UP') {
            this.passedHalf = false;
            this.upMin = y;
            this.prevDownMax = this.downMax;
            let counted = false;
            if (now - this.lastCountT >= cfg.minRepIntervalMs) {
                counted = true;
                this.repCount++;
                this.repTimes.push(now - this.currentRepStartTime);
                this.currentRepStartTime = now;
                this.lastCountT = now;
                this.flashUntil = now + 400;
            }
            this.lastUpCounted = counted;
            this.bio.event(now, 'up', counted);
        } else if (prev === 'UP' && next === 'DOWN') {
            if (cfg.adaptLines && this.lastUpCounted && this.upMin !== null && this.prevDownMax !== null) {
                const a = cfg.adaptAlpha, c = cfg.adaptClamp;
                const r0 = this.cal.seated - this.cal.standing;
                const clamp = (v, base) => Math.max(base - c * r0, Math.min(base + c * r0, v));
                const st = clamp(this.standingHeadY * (1 - a) + this.upMin * a, this.cal.standing);
                const se = clamp(this.seatedHeadY * (1 - a) + this.prevDownMax * a, this.cal.seated);
                if (se - st >= 0.5 * r0) { this.standingHeadY = st; this.seatedHeadY = se; this._updateLines(); }
            }
            this.downMax = y;
            this.bio.event(now, 'down', false);
        }
    }

    // ------------------------------------------------------------ live feedback
    getCue(now) { return this.cue && now < this.cue.until ? this.cue.text : null; }

    getHighlight() { return null; }

    getGauge(now) {
        if (this.topLine === null || this.lastHead === null) return null;
        return { head: this.lastHead, top: this.topLine, bottom: this.bottomLine, flash: now < this.flashUntil };
    }

    drawOverlay(ctx, engine) {
        if (this.topLine === null) return;
        engine.drawDashedHLine(ctx, this.topLine, '#4cdf7c');
        engine.drawDashedHLine(ctx, this.bottomLine, '#00e5ff');
        const a = engine.toScreen({ x: 0.05, y: this.topLine });
        const b = engine.toScreen({ x: 0.05, y: this.bottomLine });
        ctx.save();
        ctx.font = '700 12px Orbitron, sans-serif';
        ctx.fillStyle = '#4cdf7c'; ctx.fillText('STAND', a.x + 4, a.y - 6);
        ctx.fillStyle = '#00e5ff'; ctx.fillText('SIT', b.x + 4, b.y - 6);
        if (this.lastLm && this.lastHead !== null) {
            const lm = this.lastLm;
            const x = lm[0].visibility > 0.5 ? lm[0].x : (lm[11].x + lm[12].x) / 2;
            const p = engine.toScreen({ x, y: this.lastHead });
            const flash = performance.now() < this.flashUntil;
            ctx.shadowColor = flash ? '#4cdf7c' : '#00e5ff';
            ctx.shadowBlur = flash ? 28 : 16;
            ctx.beginPath();
            ctx.arc(p.x, p.y, flash ? 14 : 10, 0, 2 * Math.PI);
            ctx.fillStyle = flash ? '#4cdf7c' : 'rgba(0,229,255,0.35)';
            ctx.fill();
            ctx.lineWidth = 3; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        }
        ctx.restore();
    }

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

        return {
            completed: true, reps, elapsedTime: elapsed.toFixed(1),
            averageRepTime: avgRepTime.toFixed(2), fastestRep: fastestRep.toFixed(2),
            slowestRep: slowestRep.toFixed(2), consistency,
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
