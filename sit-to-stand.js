/**
 * Silver HYROX Home Challenge - Station 1: 30s WALL BALLS
 *
 * REPURPOSED (v1.1): this file used to hold the Sit-to-Stand station. To keep
 * the frozen data contract (state keys `sitToStand` / `sitToStandResults`,
 * file names, script order and the SitToStandStation class name) the Wall
 * Balls station lives here. Config comes from CONFIG.wallBalls.
 *
 * MOVEMENT: seated, imaginary ball at the chest -> stand fully and throw the
 * ball overhead (both arms reach up) -> sit back down = 1 rep.
 *
 * DETECTION:
 * - SEATED <-> STANDING state machine (shoulder + hip rise against the seated
 *   baseline, with temporal persistence), unchanged from v1.0.
 * - ARMS-OVERHEAD GATE: during STANDING (and the pending SEATED->STANDING
 *   transition) the arms must go up and stay up for armsUpHoldMs.
 *     (a) wrist visible and above the shoulder by armsUpTorsoRatio x torso2D, or
 *     (b) fallback when the hands leave the frame: elbow visible and well above
 *         the shoulder AND shoulder flexion >= minShoulderFlexion.
 * - STANDING -> SEATED with arms-up achieved = rep. Otherwise a no-rep
 *   (internal noRepCount, "ARMS UP!" cue, low beep).
 *
 * In screen coordinates Y=0 is top, so standing = shoulder.y gets LOWER.
 * Lengths/angles use PIXEL space (x*vw, y*vh) so the 9:16 aspect ratio does not distort them.
 */

class SitToStandStation {
    constructor() {
        this.bio = new WallBallsBiomech();
        this.reset();
    }

    reset() {
        this.state = 'WAITING'; // WAITING, SEATED, STANDING
        this.isCalibrating = false;
        this.calibrationComplete = false;
        this.calibrationData = [];
        this.calibStartTime = null;

        // Baseline (seated position)
        this.baseline = { shoulderY: null, hipY: null };
        this.torso2D = null; // calibrated shoulder->hip distance in pixels

        // Detection
        this.repCount = 0;
        this.noRepCount = 0;
        this.repTimes = [];
        this.currentRepStartTime = null;

        // Arms gate
        this.armsUpSince = null;
        this.armsUpAchievedThisRep = false;
        this.armsUpNow = false;
        this.armFlags = { left: false, right: false };
        this.cue = null;
        this.lastShoulderY = null;

        // Temporal persistence
        this.pendingState = null;
        this.pendingStateTime = 0;

        // Timer
        this.testStartTime = null;
        this.testElapsed = 0;
        this.testRunning = false;
        this.testDuration = CONFIG.wallBalls.durationSeconds * 1000;

        // Debug
        this.debugData = {};
        this.bio.reset();
    }

    startCalibration() {
        this.isCalibrating = true;
        this.calibrationData = [];
        this.calibrationComplete = false;
        this.calibStartTime = null;
        this.bio.reset();
    }

    processCalibrationFrame(sideLandmarks, lm, world, t, dominant) {
        if (!this.isCalibrating) return false;
        if (!sideLandmarks || !sideLandmarks.shoulder || !sideLandmarks.hip || !lm) return false;
        const now = t || performance.now();
        if (this.calibStartTime === null) this.calibStartTime = now;

        this.calibrationData.push({
            shoulderY: sideLandmarks.shoulder.y,
            hipY: sideLandmarks.hip.y,
            torso2D: PoseUtils.distancePx(sideLandmarks.shoulder, sideLandmarks.hip)
        });
        this.bio.addCalibrationFrame(lm, dominant || 'left', world);

        if (now - this.calibStartTime >= CONFIG.wallBalls.calibrationDurationMs && this.calibrationData.length >= 10) {
            this.finalizeCalibration();
            return true;
        }
        return false;
    }

    finalizeCalibration() {
        const avg = (arr, key) => arr.reduce((s, d) => s + d[key], 0) / arr.length;
        this.baseline.shoulderY = avg(this.calibrationData, 'shoulderY');
        this.baseline.hipY = avg(this.calibrationData, 'hipY');
        this.torso2D = avg(this.calibrationData, 'torso2D');
        this.bio.finalizeCalibration();
        this.isCalibrating = false;
        this.calibrationComplete = true;
        this.state = 'SEATED';
    }

    startTest() {
        this.testStartTime = performance.now();
        this.testRunning = true;
        this.repCount = 0;
        this.noRepCount = 0;
        this.repTimes = [];
        this.currentRepStartTime = performance.now();
        this.armsUpSince = null;
        this.armsUpAchievedThisRep = false;
        this.state = 'SEATED';
    }

    stopTest() {
        this.testRunning = false;
        this.testElapsed = performance.now() - this.testStartTime;
    }

    /** Evaluate the arms-overhead conditions for both arms (pixel space). */
    _computeArmsUp(lm) {
        const L = CONFIG.landmarks, c = CONFIG.wallBalls, vh = PoseUtils.vh;
        const t2 = this.torso2D || 1;
        const out = { a: false, b: false, left: false, right: false };
        for (const [p, key] of [['LEFT', 'left'], ['RIGHT', 'right']]) {
            const sh = lm[L[`${p}_SHOULDER`]], el = lm[L[`${p}_ELBOW`]], wr = lm[L[`${p}_WRIST`]], hp = lm[L[`${p}_HIP`]];
            if (!sh) continue;
            const a = !!(wr && wr.visibility > 0.5 && (wr.y - sh.y) * vh < -c.armsUpTorsoRatio * t2);
            let b = false;
            if (!a && el && el.visibility > 0.5 && hp && (el.y - sh.y) * vh < -0.10 * t2) {
                const flex = PoseUtils.anglePx(hp, sh, el);
                b = flex !== null && flex >= c.minShoulderFlexion;
            }
            if (a) out.a = true;
            if (b) out.b = true;
            out[key] = a || b;
        }
        return out;
    }

    processFrame(sideLandmarks, lm, world, t, dominant) {
        if (!this.testRunning) return;
        if (!sideLandmarks || !sideLandmarks.shoulder || !sideLandmarks.hip || !lm) return;

        const now = performance.now();
        this.testElapsed = now - this.testStartTime;
        if (this.testElapsed >= this.testDuration) { this.stopTest(); return; }

        const cfg = CONFIG.wallBalls;
        const shoulderY = sideLandmarks.shoulder.y;
        const hipY = sideLandmarks.hip.y;
        this.lastShoulderY = shoulderY;

        const shoulderRise = this.baseline.shoulderY - shoulderY;
        const hipRise = this.baseline.hipY - hipY;
        const torsoLength = Math.abs(this.baseline.hipY - this.baseline.shoulderY);
        const riseThreshold = torsoLength * cfg.hipRiseThreshold;

        // ---- Arms-up gate ----
        const arms = this._computeArmsUp(lm);
        const armsRaw = arms.a || arms.b;
        this.armFlags = { left: arms.left, right: arms.right };
        this.armsUpNow = armsRaw;
        const evaluating = this.state === 'STANDING' || this.pendingState === 'STANDING';
        if (evaluating) {
            if (armsRaw) {
                if (this.armsUpSince === null) this.armsUpSince = now;
                if (now - this.armsUpSince >= cfg.armsUpHoldMs) this.armsUpAchievedThisRep = true;
            } else {
                this.armsUpSince = null;
            }
        } else {
            this.armsUpSince = null;
            if (this.state === 'SEATED') this.armsUpAchievedThisRep = false;
        }

        // Biomechanics sample (before transitions so the closing frame is included)
        this.bio.sample(now, lm, dominant || 'left', this.state);

        // ---- State machine ----
        let newState = this.state;
        if (this.state === 'SEATED') {
            if (shoulderRise > riseThreshold && hipRise > riseThreshold * 0.5) newState = 'STANDING';
        } else if (this.state === 'STANDING') {
            if (shoulderRise < riseThreshold * 0.4) newState = 'SEATED';
        }

        if (newState !== this.state) {
            if (this.pendingState === newState) {
                if (now - this.pendingStateTime >= cfg.statePersistenceMs) {
                    const prevState = this.state;
                    this.state = newState;
                    this.pendingState = null;

                    // STANDING -> SEATED closes a rep
                    if (prevState === 'STANDING' && newState === 'SEATED') {
                        if (this.armsUpAchievedThisRep) {
                            this.repCount++;
                            this.repTimes.push(now - this.currentRepStartTime);
                            this.currentRepStartTime = now;
                            this.bio.finishRep(now, true);
                        } else {
                            this.noRepCount++;
                            this.cue = { text: 'ARMS UP!', until: now + 1000 };
                            this.bio.finishRep(now, false);
                        }
                        this.armsUpAchievedThisRep = false;
                        this.armsUpSince = null;
                    }
                }
            } else {
                this.pendingState = newState;
                this.pendingStateTime = now;
            }
        } else {
            this.pendingState = null;
        }

        this.debugData = {
            state: this.state,
            shoulderRise: shoulderRise.toFixed(3),
            riseThr: riseThreshold.toFixed(3),
            armsUp: `${arms.a ? 'a' : '-'}/${arms.b ? 'b' : '-'}`,
            armsAchieved: this.armsUpAchievedThisRep,
            reps: this.repCount,
            noRepCount: this.noRepCount,
            dh_m: this.bio.last && this.bio.last.dh !== null ? this.bio.last.dh.toFixed(2) : '-',
            power_Wkg: this.bio.last && this.bio.last.powerMeanWkg !== null ? this.bio.last.powerMeanWkg.toFixed(1) : '-',
            mPerPx: this.bio.mPerPx ? this.bio.mPerPx.toFixed(5) : '-'
        };
    }

    // ----- Live feedback -----
    getCue(now) {
        return this.cue && now < this.cue.until ? this.cue.text : null;
    }

    getHighlight() {
        if (!this.armsUpNow) return null;
        const segments = [], joints = [];
        if (this.armFlags.left) { segments.push([13, 15]); joints.push(15); }
        if (this.armFlags.right) { segments.push([14, 16]); joints.push(16); }
        return { segments, joints };
    }

    /** Normalised y of the armsUp height (wrist must be above this line). */
    getTargetY() {
        if (this.lastShoulderY === null || !this.torso2D) return null;
        return this.lastShoulderY - CONFIG.wallBalls.armsUpTorsoRatio * this.torso2D / PoseUtils.vh;
    }

    drawOverlay(ctx, engine) {
        const y = this.getTargetY();
        if (y === null || y < 0.005 || y > 1) return;
        engine.drawDashedHLine(ctx, y, this.armsUpNow ? '#4cdf7c' : 'rgba(255,107,87,0.9)');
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
