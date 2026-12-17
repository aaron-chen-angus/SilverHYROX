/**
 * Silver HYROX Home Challenge - Station 1: 30s WALL BALLS (front-facing, v1.3)
 *
 * REPURPOSED: this file keeps its name, class name (SitToStandStation) and the
 * app-state key `sitToStand` so the data contract is unchanged. It now holds Wall Balls.
 * Config comes from CONFIG.wallBalls.
 *
 * SETUP: phone upright (portrait), directly IN FRONT of the participant; participant faces the camera.
 *
 * PRINCIPLE: a rep is the HEAD going from seated height up to the vicinity of standing height.
 * Both heights are measured on the participant in a 3-step guided calibration:
 *   STEP 1  SIT BACK & HOLD STILL   (>= 3 s, visible 3-2-1)
 *   STEP 2  STAND UP TALL
 *   STEP 3  SIT BACK DOWN
 *
 * Coordinates: headY is a normalised image y (0 = top), so standing = SMALLER y.
 *
 * COUNTING (lenient):
 *   topLine    = standing + topTolerance    * range   (65% of the way up counts)
 *   bottomLine = seated   - bottomTolerance * range   (re-arm in the lower 30% band)
 *   UNKNOWN -> DOWN (y >= bottomLine) -> UP (y <= topLine) = COUNT -> DOWN (y >= bottomLine)
 * Signal: nose when visible, otherwise shoulder-mid mapped into head space, otherwise hold.
 * Partial rises are logged for the report only. There is no on-screen cue.
 */

class SitToStandStation {
    constructor() {
        this.bio = new WallBallsBiomech();
        this.logEnabled = false;
        this.reset();
    }

    reset() {
        this.state = 'UNKNOWN'; // UNKNOWN, DOWN, UP
        this.isCalibrating = false;
        this.calibrationComplete = false;
        this.calibFailed = false;
        this.calibMsg = '';
        this.calibPhase = 'IDLE'; // SEATED, STAND_WAIT, STAND_REC, SIT_BACK, DONE
        this._cb = null;
        this._prog = 0;
        this._count = null;

        this.cal = null;            // {seated, standing, seatedSh, standingSh} as calibrated
        this.seatedHeadY = null;    // current (adaptive) values
        this.standingHeadY = null;
        this.seatedSh = null; this.standingSh = null;
        this.topLine = null; this.bottomLine = null; this.midLine = null;

        this.repCount = 0;
        this.partialCount = 0;
        this.repTimes = [];
        this.currentRepStartTime = null;
        this.lastCountT = -Infinity;
        this.lastUpCounted = false;
        this.downMax = null;
        this.upMin = null;
        this.prevDownMax = null;
        this.riseMin = null;
        this.nearMiss = [];

        this.pendingState = null;
        this.pendingStateTime = 0;

        this.flashUntil = 0;
        this.lastLm = null;
        this.lastHead = null;
        this.lastSig = null;

        this.testStartTime = null;
        this.testElapsed = 0;
        this.testRunning = false;
        this.testDuration = CONFIG.wallBalls.durationSeconds * 1000;

        this.debugData = {};
        this.frameLog = [];
        this._lastLogT = 0;
        this.bio.reset();
    }

    // ------------------------------------------------------------ signal
    _raw(lm) {
        const c = CONFIG.wallBalls;
        const n = lm[0];
        const nose = (n && n.visibility >= c.noseMinVis) ? n.y : null;
        const sh = (lm[11].visibility >= 0.4 && lm[12].visibility >= 0.4) ? (lm[11].y + lm[12].y) / 2 : null;
        return { nose, sh };
    }

    /** Counting signal in head space. */
    _signal(raw) {
        if (raw.nose !== null) return { y: raw.nose, src: 'nose' };
        if (raw.sh !== null && this.cal) {
            const d = this.cal.seatedSh - this.cal.standingSh;
            const r0 = this.cal.seated - this.cal.standing;
            const k = Math.abs(d) > 0.01 ? r0 / d : 1;
            return { y: this.cal.seated - (this.cal.seatedSh - raw.sh) * k, src: 'shoulder' };
        }
        if (this.lastSig !== null) return { y: this.lastSig, src: 'hold' };
        return null;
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
        this._count = 3;
        this._cb = { t0: null, log: [], seatedHead: null, seatedSh: null, t2: null, rec: [], recStart: null, best: null, bestSh: null, t3: null, sitOk: null };
        this.frameLog = [];
        this.bio.reset();
    }

    retryCalibration() { this.startCalibration(); }

    getCalibStep() {
        switch (this.calibPhase) {
            case 'SEATED': return 1;
            case 'STAND_WAIT':
            case 'STAND_REC': return 2;
            case 'SIT_BACK': return 3;
            default: return 0;
        }
    }

    getCalibPrompt() {
        if (this.calibFailed) return this.calibMsg;
        switch (this.getCalibStep()) {
            case 1: return 'SIT BACK & HOLD STILL';
            case 2: return 'STAND UP TALL';
            case 3: return 'SIT BACK DOWN';
            default: return '';
        }
    }

    /** 3-2-1 shown during step 1; null otherwise. */
    getCalibCount() { return this.calibPhase === 'SEATED' ? this._count : null; }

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

    _log(t, phase, sigY, sh, src) {
        if (!this.logEnabled || t - this._lastLogT < 33) return;
        this._lastLogT = t;
        this.frameLog.push([t.toFixed(0), phase, sigY === null ? '' : sigY.toFixed(4), sh === null ? '' : sh.toFixed(4), src,
            this.topLine === null ? '' : this.topLine.toFixed(4), this.bottomLine === null ? '' : this.bottomLine.toFixed(4), this.state, this.repCount]);
    }

    getFrameLogCSV() {
        return 't_ms,phase,headY,shoulderY,source,topLine,bottomLine,state,reps\n' + this.frameLog.map(r => r.join(',')).join('\n');
    }

    /** Returns true when the whole 3-step calibration is complete. */
    processCalibrationFrame(lm, world, t) {
        if (!this.isCalibrating) return false;
        const cfg = CONFIG.wallBalls, cb = this._cb;

        // ---- STEP 2 timeout
        if ((this.calibPhase === 'STAND_WAIT' || this.calibPhase === 'STAND_REC') && cb.t2 !== null && t - cb.t2 > cfg.calibTimeoutMs) {
            if (cb.best !== null && this.cal0.seated - cb.best >= cfg.standDetectFrac) {
                return this._finishStanding(cb.best, cb.bestSh, t);   // use the highest point reached
            }
            return this._fail("Couldn't see you stand — try again");
        }

        const raw = lm ? this._raw(lm) : { nose: null, sh: null };

        // ---- STEP 1: SIT BACK & HOLD STILL (>= 3 s, extends up to 8 s until the head is seen)
        if (this.calibPhase === 'SEATED') {
            if (lm && cb.t0 === null) cb.t0 = t;
            if (cb.t0 === null) return false;
            const el = t - cb.t0;
            const ok = raw.nose !== null;
            cb.log.push({ t, ok, nose: raw.nose, sh: raw.sh });
            if (lm) this.bio.addCalibrationFrame(lm, world);
            this._count = Math.max(1, Math.ceil((cfg.seatedMinMs - el) / 1000));
            this._prog = Math.min(1, el / cfg.seatedMinMs);
            this._log(t, 'CAL1', raw.nose, raw.sh, raw.nose !== null ? 'nose' : 'none');
            if (el >= cfg.seatedMinMs) {
                const win = cb.log.filter(f => f.t >= t - cfg.seatedRecordMs);
                const frac = win.length ? win.filter(f => f.ok).length / win.length : 0;
                if (frac >= 0.6 || el >= cfg.seatedMaxMs) {
                    const noses = win.filter(f => f.nose !== null).map(f => f.nose);
                    const shs = win.filter(f => f.sh !== null).map(f => f.sh);
                    let seated = BioMath.median(noses);
                    const seatedSh = BioMath.median(shs);
                    if (seated === null && seatedSh !== null) seated = seatedSh - 0.12; // head approx. above the shoulders
                    if (seated === null) return this._fail('Make sure your head and shoulders are in view');
                    this.seatedHeadY = seated;
                    this.seatedSh = seatedSh !== null ? seatedSh : seated + 0.12;
                    this.cal0 = { seated: this.seatedHeadY, seatedSh: this.seatedSh };
                    this.calibPhase = 'STAND_WAIT';
                    cb.t2 = t;
                }
            }
            return false;
        }

        // Step 2 / 3 need a usable signal (nose, or shoulders mapped by the seated offset)
        let sig = null, shY = raw.sh;
        if (raw.nose !== null) sig = raw.nose;
        else if (raw.sh !== null) sig = this.cal0.seated - (this.cal0.seatedSh - raw.sh);
        this._log(t, this.calibPhase, sig, shY, raw.nose !== null ? 'nose' : (raw.sh !== null ? 'shoulder' : 'none'));

        // ---- STEP 2: STAND UP TALL
        if (this.calibPhase === 'STAND_WAIT') {
            if (sig === null) return false;
            const rise = this.cal0.seated - sig;
            if (cb.best === null || sig < cb.best) { cb.best = sig; cb.bestSh = shY; }
            this._prog = 0.5 * Math.max(0, Math.min(1, rise / cfg.standDetectFrac));
            if (rise >= cfg.standDetectFrac) {
                this.calibPhase = 'STAND_REC';
                cb.recStart = t;
                cb.rec = [];
            }
            return false;
        }
        if (this.calibPhase === 'STAND_REC') {
            if (sig !== null) {
                cb.rec.push({ y: sig, sh: shY });
                if (sig < cb.best) { cb.best = sig; cb.bestSh = shY; }
            }
            this._prog = 0.5 + 0.5 * Math.min(1, (t - cb.recStart) / cfg.standRecordMs);
            if (t - cb.recStart >= cfg.standRecordMs) {
                if (!cb.rec.length) return this._fail("Couldn't see you stand — try again");
                // 20th percentile of headY = the highest values; no stability requirement
                const sorted = cb.rec.slice().sort((a, b) => a.y - b.y);
                const pick = sorted[Math.min(sorted.length - 1, Math.floor(cfg.standPercentile * (sorted.length - 1)))];
                return this._finishStanding(pick.y, pick.sh, t);
            }
            return false;
        }

        // ---- STEP 3: SIT BACK DOWN
        if (this.calibPhase === 'SIT_BACK') {
            this._prog = Math.min(1, (t - cb.t3) / cfg.sitBackMaxMs);
            if (sig !== null && sig >= this.bottomLine) {
                if (cb.sitOk === null) cb.sitOk = t;
                if (t - cb.sitOk >= 200) return this._complete();
            } else {
                cb.sitOk = null;
            }
            if (t - cb.t3 > cfg.sitBackMaxMs) return this._complete();
        }
        return false;
    }

    _finishStanding(standing, standingSh, t) {
        const cfg = CONFIG.wallBalls;
        const range = this.cal0.seated - standing;
        if (range < cfg.minRangeFrac) {
            return this._fail('Stand up fully — make sure your head stays in view');
        }
        this.standingHeadY = standing;
        this.standingSh = standingSh !== null && standingSh !== undefined ? standingSh : this.cal0.seatedSh - range;
        this.cal = { seated: this.cal0.seated, standing, seatedSh: this.cal0.seatedSh, standingSh: this.standingSh };
        this._updateLines();
        this.bio.finalizeCalibration({ seated: this.cal.seated, standing, top: this.topLine, bottom: this.bottomLine });
        this.calibPhase = 'SIT_BACK';
        this._cb.t3 = t;
        this._cb.sitOk = null;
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
        this.downMax = null;
        this.upMin = null;
        this.riseMin = null;
        this.nearMiss = [];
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
        const raw = this._raw(lm);
        const s = this._signal(raw);
        if (!s) return;
        const y = s.y;
        this.lastSig = y;
        this.lastLm = lm;
        this.lastHead = y;
        this.bio.sample(now, lm, world, { head: y, state: this.state });

        // Track excursions while DOWN (for partial logging and near-miss lowering)
        if (this.state === 'DOWN') {
            this.downMax = this.downMax === null ? y : Math.max(this.downMax, y);
            if (y < this.bottomLine) this.riseMin = this.riseMin === null ? y : Math.min(this.riseMin, y);
            else if (this.riseMin !== null) { this._endExcursion(); }
        } else if (this.state === 'UP') {
            this.upMin = this.upMin === null ? y : Math.min(this.upMin, y);
        }

        // State machine with short persistence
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

        this._log(now, 'TEST', y, raw.sh, s.src);
        this.debugData = {
            headY: y.toFixed(3), source: s.src,
            seated: this.seatedHeadY.toFixed(3), standing: this.standingHeadY.toFixed(3),
            topLine: this.topLine.toFixed(3), bottomLine: this.bottomLine.toFixed(3),
            state: this.state, reps: this.repCount, partials: this.partialCount
        };
    }

    /** A rise that started from DOWN ended back at the bottom band without counting. */
    _endExcursion() {
        const cfg = CONFIG.wallBalls;
        const peak = this.riseMin;
        this.riseMin = null;
        const range = this.cal.seated - this.cal.standing;
        if (peak <= this.midLine) { this.partialCount++; this.bio.partial(performance.now()); }  // logged for the report only
        // Near miss: peaked between 15% and 65% of the way up, i.e. within 50% of range below the top line
        if (cfg.nearMissLowering && peak > this.topLine && peak <= this.topLine + 0.5 * range) {
            this.nearMiss.push(peak);
            if (this.nearMiss.length >= 2) {
                const mean = (this.nearMiss[this.nearMiss.length - 1] + this.nearMiss[this.nearMiss.length - 2]) / 2;
                const limit = this.cal.standing + cfg.maxLoweringFrac * range;
                this.standingHeadY = Math.min(limit, this.standingHeadY + cfg.nearMissAlpha * (mean - this.standingHeadY));
                this.standingHeadY = Math.max(this.cal.standing, this.standingHeadY);
                this._updateLines();
                this.nearMiss = [];
            }
        } else {
            this.nearMiss = [];
        }
    }

    _applyState(next, y, now) {
        const cfg = CONFIG.wallBalls;
        const prev = this.state;
        this.state = next;
        if (prev === 'UNKNOWN') { this.downMax = y; return; }
        if (prev === 'DOWN' && next === 'UP') {
            this.riseMin = null;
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
                this.nearMiss = [];
            }
            this.lastUpCounted = counted;
            this.bio.event(now, 'up', counted);
        } else if (prev === 'UP' && next === 'DOWN') {
            // Adapt only in the easier direction: standing may drift lower (never above calibrated height)
            if (cfg.adaptLines && this.lastUpCounted && this.upMin !== null && this.prevDownMax !== null) {
                const a = cfg.adaptAlpha, r0 = this.cal.seated - this.cal.standing;
                const stLimit = this.cal.standing + cfg.maxLoweringFrac * r0;
                let st = this.standingHeadY * (1 - a) + this.upMin * a;
                st = Math.max(this.cal.standing, Math.min(stLimit, st));
                let se = this.seatedHeadY * (1 - a) + this.prevDownMax * a;
                se = Math.max(this.cal.seated - 0.2 * r0, Math.min(this.cal.seated + 0.2 * r0, se));
                if (se - st >= 0.5 * r0) { this.standingHeadY = st; this.seatedHeadY = se; this._updateLines(); }
            }
            this.downMax = y;
            this.riseMin = null;
            this.bio.event(now, 'down', false);
        }
    }

    // ------------------------------------------------------------ live feedback
    getCue() { return null; }   // no on-screen cue in v1.3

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
            const x = lm[0].visibility >= CONFIG.wallBalls.noseMinVis ? lm[0].x : (lm[11].x + lm[12].x) / 2;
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
