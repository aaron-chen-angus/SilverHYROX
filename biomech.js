/**
 * Silver HYROX Home Challenge - Biomechanics (v1.1)
 *
 * UI-ONLY estimates from a single phone camera. This module never touches the
 * existing results objects or the Google Sheets payload. Per-session biomech
 * data is stored under its own localStorage key (BIOMECH_STORAGE_KEY).
 *
 * Angle convention:
 *  - 2D angles are computed in PIXEL space (x*vw, y*vh) so 9:16 video doesn't distort them.
 *  - Shoulder flexion = angle at the shoulder between (shoulder->hip) and (shoulder->elbow):
 *    0 deg = arm hanging down, 180 deg = arm straight overhead.
 *  - Elbow angle = angle at the elbow between (elbow->shoulder) and (elbow->wrist): 180 = straight.
 */

const BIOMECH_STORAGE_KEY = 'silverHyrox_biomech_v1';
const BIOMECH_FOOTNOTE = 'Estimates from a single phone camera. For fitness feedback, not clinical assessment.';
const GRAVITY = 9.81;

// ---------------------------------------------------------------------------
// Numeric helpers
// ---------------------------------------------------------------------------
class BioMath {
    static clean(arr) { return arr.filter(v => v !== null && v !== undefined && isFinite(v)); }
    static mean(arr) {
        const a = BioMath.clean(arr);
        return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
    }
    static cvPct(arr) {
        const a = BioMath.clean(arr);
        if (a.length < 2) return null;
        const m = BioMath.mean(a);
        if (!m) return null;
        const sd = Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
        return sd / Math.abs(m) * 100;
    }
    static stats(arr, bestFn = Math.max) {
        const a = BioMath.clean(arr);
        if (!a.length) return { mean: null, best: null, cv: null };
        return { mean: BioMath.mean(a), best: bestFn(...a), cv: BioMath.cvPct(a) };
    }
    /** (mean first 3 - mean last 3) / mean first 3 * 100. Needs >= 6 values. */
    static fatigueIndex(arr) {
        const a = BioMath.clean(arr);
        if (a.length < 6) return null;
        const f = BioMath.mean(a.slice(0, 3));
        const l = BioMath.mean(a.slice(-3));
        return f ? (f - l) / f * 100 : null;
    }
    /** |L - R| / ((L + R) / 2) * 100 */
    static symmetry(l, r) {
        if (l === null || r === null || l === undefined || r === undefined) return null;
        const m = (l + r) / 2;
        return m > 0 ? Math.abs(l - r) / m * 100 : null;
    }
}

// ---------------------------------------------------------------------------
// Shared scale calibration (metres per pixel)
// ---------------------------------------------------------------------------
class BiomechBase {
    constructor() { this.resetScale(); }

    resetScale() {
        this.scaleSamples = [];
        this.mPerPx = null;
        this.scaleEstimated = false;
    }

    /** Near-side shoulder->hip: world distance (m) / pixel distance. */
    addScaleSample(shoulder, hip, wShoulder, wHip) {
        const px = PoseUtils.distancePx(shoulder, hip);
        const m = PoseUtils.distance3D(wShoulder, wHip);
        if (px && px > 20 && m && m > 0.1) this.scaleSamples.push(m / px);
    }

    finalizeScale(torsoPxFallback) {
        const m = BioMath.mean(this.scaleSamples);
        if (m) { this.mPerPx = m; this.scaleEstimated = false; }
        else {
            // No world landmarks: assume a ~0.50 m shoulder-hip distance
            this.mPerPx = torsoPxFallback ? 0.5 / torsoPxFallback : 0.0015;
            this.scaleEstimated = true;
        }
    }
}

// ---------------------------------------------------------------------------
// WALL BALLS biomechanics
// ---------------------------------------------------------------------------
class WallBallsBiomech extends BiomechBase {
    constructor() { super(); this.reset(); }

    reset() {
        this.resetScale();
        this.calib = { hipY: [], knee: [], hip: [], torso: [] };
        this.seated = { hipYpx: null, kneeAngle: null, hipAngle: null, torsoPx: null };
        this.reps = [];
        this.validCount = 0;
        this.noReps = 0;
        this.cycle = null;
        this.last = null;
    }

    _near(lm, side) {
        const L = CONFIG.landmarks, p = side === 'left' ? 'LEFT' : 'RIGHT';
        return {
            nose: lm[L.NOSE],
            shoulder: lm[L[`${p}_SHOULDER`]], elbow: lm[L[`${p}_ELBOW`]], wrist: lm[L[`${p}_WRIST`]],
            hip: lm[L[`${p}_HIP`]], knee: lm[L[`${p}_KNEE`]], ankle: lm[L[`${p}_ANKLE`]]
        };
    }

    _kneeAngle(n) {
        return (n.knee && n.ankle && n.knee.visibility > 0.5 && n.ankle.visibility > 0.5)
            ? PoseUtils.anglePx(n.hip, n.knee, n.ankle) : null;
    }

    addCalibrationFrame(lm, side, world) {
        const n = this._near(lm, side);
        this.calib.hipY.push(n.hip.y * PoseUtils.vh);
        this.calib.hip.push(PoseUtils.anglePx(n.shoulder, n.hip, n.knee));
        const ka = this._kneeAngle(n);
        if (ka !== null) this.calib.knee.push(ka);
        this.calib.torso.push(PoseUtils.distancePx(n.shoulder, n.hip));
        if (world) {
            const w = this._near(world, side);
            this.addScaleSample(n.shoulder, n.hip, w.shoulder, w.hip);
        }
    }

    finalizeCalibration() {
        this.seated.hipYpx = BioMath.mean(this.calib.hipY);
        this.seated.hipAngle = BioMath.mean(this.calib.hip);
        this.seated.kneeAngle = BioMath.mean(this.calib.knee);
        this.seated.torsoPx = BioMath.mean(this.calib.torso);
        this.finalizeScale(this.seated.torsoPx);
    }

    _sampleRecord(t, lm, side, state) {
        const n = this._near(lm, side);
        const rec = {
            t, state,
            hipY: n.hip.y * PoseUtils.vh,
            kneeA: this._kneeAngle(n),
            hipA: PoseUtils.anglePx(n.shoulder, n.hip, n.knee),
            lean: PoseUtils.angleFromVertical(PoseUtils.toPx(n.shoulder), PoseUtils.toPx(n.hip)),
            flex: null, elbow: null
        };
        // Shoulder flexion / elbow at throw: best of both arms
        const L = CONFIG.landmarks;
        for (const p of ['LEFT', 'RIGHT']) {
            const sh = lm[L[`${p}_SHOULDER`]], el = lm[L[`${p}_ELBOW`]], wr = lm[L[`${p}_WRIST`]], hp = lm[L[`${p}_HIP`]];
            if (!sh || !el || !hp || el.visibility < 0.3) continue;
            const flex = PoseUtils.anglePx(hp, sh, el);
            if (flex !== null && (rec.flex === null || flex > rec.flex)) {
                rec.flex = flex;
                rec.elbow = (wr && wr.visibility > 0.3) ? PoseUtils.anglePx(sh, el, wr) : null;
            }
        }
        return rec;
    }

    /** Call every frame during the test. */
    sample(t, lm, side, stationState) {
        if (this.seated.hipYpx === null) return;
        const rec = this._sampleRecord(t, lm, side, stationState);
        const rise = this.seated.hipYpx - rec.hipY;
        const onset = 0.05 * (this.seated.torsoPx || 200);
        if (!this.cycle) {
            if (rise > onset) this.cycle = { startT: t, samples: [rec], sawStanding: stationState === 'STANDING' };
        } else {
            this.cycle.samples.push(rec);
            if (stationState === 'STANDING') this.cycle.sawStanding = true;
            if (!this.cycle.sawStanding && stationState === 'SEATED' && rise < onset) this.cycle = null;
        }
    }

    /** Called when the station confirms STANDING -> SEATED. valid = arms-up achieved. */
    finishRep(t, valid) {
        const cyc = this.cycle;
        this.cycle = null;
        if (!valid) { this.noReps++; return; }
        this.validCount++;
        const rep = {
            idx: this.validCount, tUp: null, tDown: null, dh: null, vMean: null, vPeak: null,
            powerMeanWkg: null, powerPeakWkg: null, kneeRom: null, hipRom: null,
            trunkLean: null, shoulderFlex: null, elbowExt: null
        };
        if (cyc && cyc.samples.length >= 4) this._computeRep(rep, cyc, t);
        this.reps.push(rep);
        this.last = rep;
    }

    _computeRep(rep, cyc, tEnd) {
        const s = cyc.samples;
        let pk = 0;
        for (let i = 1; i < s.length; i++) if (s[i].hipY < s[pk].hipY) pk = i;
        const mpp = this.mPerPx;

        const tUp = Math.max(0.15, (s[pk].t - cyc.startT) / 1000);
        const tDown = Math.max(0.05, (tEnd - s[pk].t) / 1000);
        const dh = Math.max(0, (this.seated.hipYpx - s[pk].hipY) * mpp);

        // Peak upward hip velocity (central difference over real timestamps)
        let vPeak = 0;
        for (let i = 1; i < pk; i++) {
            const dt = (s[i + 1].t - s[i - 1].t) / 1000;
            if (dt > 0) vPeak = Math.max(vPeak, (s[i - 1].hipY - s[i + 1].hipY) / dt * mpp);
        }
        const vMean = dh / tUp;
        vPeak = Math.max(vPeak, vMean);

        rep.tUp = tUp; rep.tDown = tDown; rep.dh = dh; rep.vMean = vMean; rep.vPeak = vPeak;
        // 0.9 excludes shank/foot mass; hip is a centre-of-mass proxy. Stored per kg body mass.
        rep.powerMeanWkg = 0.9 * GRAVITY * dh / tUp;
        rep.powerPeakWkg = 0.9 * GRAVITY * vPeak;

        const knees = BioMath.clean(s.map(x => x.kneeA));
        if (knees.length >= 3) {
            const seatedMin = this.seated.kneeAngle !== null ? Math.min(this.seated.kneeAngle, ...knees) : Math.min(...knees);
            rep.kneeRom = Math.max(...knees) - seatedMin;
        }
        const hips = BioMath.clean(s.map(x => x.hipA));
        if (hips.length >= 3) {
            const seatedMin = this.seated.hipAngle !== null ? Math.min(this.seated.hipAngle, ...hips) : Math.min(...hips);
            rep.hipRom = Math.max(...hips) - seatedMin;
        }
        rep.trunkLean = Math.max(...BioMath.clean(s.slice(0, pk + 1).map(x => x.lean)), 0);

        let stand = s.filter(x => x.state === 'STANDING' && x.flex !== null);
        if (!stand.length) stand = s.filter(x => x.flex !== null);
        if (stand.length) {
            let best = stand[0];
            for (const x of stand) if (x.flex > best.flex) best = x;
            rep.shoulderFlex = best.flex;
            rep.elbowExt = best.elbow;
        }
    }

    getSummary() {
        const r = this.reps;
        const col = (k) => r.map(x => x[k]);
        const total = this.validCount + this.noReps;
        return {
            station: 'wallBalls',
            powerUnit: 'W/kg',
            validReps: this.validCount,
            noReps: this.noReps,
            validRate: total ? this.validCount / total * 100 : null,
            mPerPx: this.mPerPx,
            scaleEstimated: this.scaleEstimated,
            reps: r,
            session: {
                powerMeanWkg: BioMath.stats(col('powerMeanWkg')),
                powerPeakWkg: BioMath.stats(col('powerPeakWkg')),
                vMean: BioMath.stats(col('vMean')),
                vPeak: BioMath.stats(col('vPeak')),
                dh: BioMath.stats(col('dh')),
                kneeRom: BioMath.stats(col('kneeRom')),
                hipRom: BioMath.stats(col('hipRom')),
                trunkLean: BioMath.stats(col('trunkLean')),
                shoulderFlex: BioMath.stats(col('shoulderFlex')),
                elbowExt: BioMath.stats(col('elbowExt')),
                fatigueIndexPct: BioMath.fatigueIndex(col('powerMeanWkg'))
            }
        };
    }
}

// ---------------------------------------------------------------------------
// SLED PULL biomechanics
// ---------------------------------------------------------------------------
class SledPullBiomech extends BiomechBase {
    constructor() { super(); this.reset(); }

    reset() {
        this.resetScale();
        this.pulls = [];
        this.partial = { L: 0, R: 0 };
        this.tracks = { L: null, R: null };
        this.trunkMin = null;
        this.trunkMax = null;
        this.last = null;
    }

    addCalibrationFrame(nearShoulder, nearHip, wShoulder, wHip) {
        this.addScaleSample(nearShoulder, nearHip, wShoulder, wHip);
    }

    finalizeCalibration(torsoPx) { this.finalizeScale(torsoPx); }

    /** Trunk angle from vertical (deg), every frame. */
    trunkSample(angle) {
        if (angle === null || !isFinite(angle)) return;
        this.trunkMin = this.trunkMin === null ? angle : Math.min(this.trunkMin, angle);
        this.trunkMax = this.trunkMax === null ? angle : Math.max(this.trunkMax, angle);
    }

    /** Every frame while an arm is EXTENDED (including the frame the pull completes). */
    armFrame(arm, t, d) {
        if (d.reachPx === null || d.elbow === null) return;
        let tr = this.tracks[arm];
        if (!tr) {
            tr = this.tracks[arm] = {
                peakReachPx: -Infinity, peakT: t, peakElbow: d.elbow, peakFlex: d.flex,
                minElbow: d.elbow, post: []
            };
        }
        if (d.reachPx > tr.peakReachPx) {
            tr.peakReachPx = d.reachPx; tr.peakT = t; tr.peakElbow = d.elbow; tr.peakFlex = d.flex;
            tr.minElbow = d.elbow; tr.post = [{ t, reachPx: d.reachPx }];
        } else {
            tr.post.push({ t, reachPx: d.reachPx });
            tr.minElbow = Math.min(tr.minElbow, d.elbow);
        }
    }

    partialPull(arm) { this.partial[arm]++; }

    discardTrack(arm) { this.tracks[arm] = null; }

    /** Pull completed. counted=false discards the track (too fast / alternation rule). */
    pullDone(arm, t, counted) {
        const tr = this.tracks[arm];
        this.tracks[arm] = null;
        if (!counted || !tr || !isFinite(tr.peakReachPx)) return;
        const mpp = this.mPerPx;
        const post = tr.post;
        const endReach = post.length ? post[post.length - 1].reachPx : tr.peakReachPx;
        const excursion = Math.max(0, (tr.peakReachPx - endReach) * mpp);
        const pullTime = Math.max(0.1, (t - tr.peakT) / 1000);
        const vMean = excursion / pullTime;
        let vPeak = 0;
        for (let i = 1; i < post.length - 1; i++) {
            const dt = (post[i + 1].t - post[i - 1].t) / 1000;
            if (dt > 0) vPeak = Math.max(vPeak, (post[i - 1].reachPx - post[i + 1].reachPx) / dt * mpp);
        }
        vPeak = Math.max(vPeak, vMean);
        const F = CONFIG.sledPull.virtualResistanceN;
        const pull = {
            idx: this.pulls.length + 1, arm, t,
            reachElbow: tr.peakElbow,
            elbowDeficit: 180 - tr.peakElbow,
            flexAtReach: tr.peakFlex,
            endElbow: tr.minElbow,
            elbowRom: Math.max(0, tr.peakElbow - tr.minElbow),
            excursion, pullTime, vMean, vPeak,
            powerW: F ? F * vMean : null
        };
        this.pulls.push(pull);
        this.last = pull;
    }

    getSummary() {
        const P = this.pulls;
        const hand = (a) => P.filter(p => p.arm === a);
        const L = hand('L'), R = hand('R');
        const col = (arr, k) => arr.map(p => p[k]);
        const meanOf = (arr, k) => BioMath.mean(col(arr, k));
        const partialTotal = this.partial.L + this.partial.R;
        const good = P.length;
        const vel = col(P, 'vMean');
        return {
            station: 'sledPull',
            mPerPx: this.mPerPx,
            scaleEstimated: this.scaleEstimated,
            pulls: P,
            session: {
                count: { L: L.length, R: R.length },
                partial: { ...this.partial },
                goodFormRate: (good + partialTotal) ? good / (good + partialTotal) * 100 : null,
                reachElbow: BioMath.stats(col(P, 'reachElbow')),
                flexAtReach: BioMath.stats(col(P, 'flexAtReach')),
                elbowRom: BioMath.stats(col(P, 'elbowRom')),
                excursion: BioMath.stats(col(P, 'excursion')),
                vMean: BioMath.stats(vel),
                vPeak: BioMath.stats(col(P, 'vPeak')),
                powerW: BioMath.stats(col(P, 'powerW')),
                trunkSway: (this.trunkMin !== null) ? this.trunkMax - this.trunkMin : null,
                symmetry: {
                    count: BioMath.symmetry(L.length, R.length),
                    elbowRom: BioMath.symmetry(meanOf(L, 'elbowRom'), meanOf(R, 'elbowRom')),
                    vMean: BioMath.symmetry(meanOf(L, 'vMean'), meanOf(R, 'vMean'))
                },
                perHand: {
                    L: { elbowRom: meanOf(L, 'elbowRom'), vMean: meanOf(L, 'vMean'), reachElbow: meanOf(L, 'reachElbow') },
                    R: { elbowRom: meanOf(R, 'elbowRom'), vMean: meanOf(R, 'vMean'), reachElbow: meanOf(R, 'reachElbow') }
                },
                fatigueIndexPct: BioMath.fatigueIndex(vel)
            }
        };
    }
}

// ---------------------------------------------------------------------------
// Storage (separate key; never mixed into results/Sheets)
// ---------------------------------------------------------------------------
class BiomechStore {
    static getAll() {
        try { return JSON.parse(localStorage.getItem(BIOMECH_STORAGE_KEY)) || []; } catch { return []; }
    }
    static save(timestamp, wallBalls, sledPull) {
        try {
            const all = BiomechStore.getAll();
            all.push({ timestamp, wallBalls: wallBalls || null, sledPull: sledPull || null });
            localStorage.setItem(BIOMECH_STORAGE_KEY, JSON.stringify(all));
            return true;
        } catch (e) { console.error('Biomech save failed', e); return false; }
    }
    static clear() { localStorage.removeItem(BIOMECH_STORAGE_KEY); }
}

// ---------------------------------------------------------------------------
// View helpers (HTML strings + plain-canvas chart)
// ---------------------------------------------------------------------------
class BiomechView {
    static f(v, d = 1, unit = '') {
        return (v === null || v === undefined || !isFinite(v)) ? '—' : `${v.toFixed(d)}${unit}`;
    }

    /** Convert a W/kg value to the display unit given an optional body mass. */
    static power(wkg, massKg) {
        if (wkg === null || wkg === undefined) return { v: null, unit: massKg ? 'W' : 'W/kg' };
        return massKg ? { v: wkg * massKg, unit: 'W' } : { v: wkg, unit: 'W/kg' };
    }

    static tile(label, value, sub = '') {
        return `<div class="bio-tile"><span class="bio-tile-label">${label}</span><span class="bio-tile-val">${value}</span>${sub ? `<span class="bio-tile-sub">${sub}</span>` : ''}</div>`;
    }

    static tiles(key, sum, mass) {
        const F = BiomechView.f;
        const s = sum.session;
        if (key === 'wallBalls') {
            const p = BiomechView.power(s.powerMeanWkg.mean, mass);
            return [
                BiomechView.tile('Mean Power', `${F(p.v, mass ? 0 : 1)}<small>${p.unit}</small>`, `${sum.validReps} valid · ${sum.noReps} no-rep`),
                BiomechView.tile('Peak Rise Velocity', `${F(s.vPeak.mean, 2)}<small>m/s</small>`),
                BiomechView.tile('Knee ROM', `${F(s.kneeRom.mean, 0)}<small>°</small>`),
                BiomechView.tile('Shoulder Flexion', `${F(s.shoulderFlex.mean, 0)}<small>°</small>`, '180° = overhead')
            ].join('');
        }
        const sym = s.symmetry;
        return [
            BiomechView.tile('Mean Pull Velocity', `${F(s.vMean.mean, 2)}<small>m/s</small>`, `L ${s.count.L} · R ${s.count.R}`),
            BiomechView.tile('Elbow ROM', `${F(s.elbowRom.mean, 0)}<small>°</small>`),
            BiomechView.tile('Reach Extension', `${F(s.reachElbow.mean, 0)}<small>°</small>`,
                s.reachElbow.mean === null ? '' : `${F(180 - s.reachElbow.mean, 0)}° from straight`),
            BiomechView.tile('L/R Symmetry', `${F(sym.count, 0)}<small>%</small>`, `ROM ${F(sym.elbowRom, 0)}% · vel ${F(sym.vMean, 0)}%`)
        ].join('');
    }

    static tableHTML(key, sum, mass) {
        const F = BiomechView.f;
        if (key === 'wallBalls') {
            const unit = mass ? 'W' : 'W/kg';
            const rows = sum.reps.map(r => {
                const pm = BiomechView.power(r.powerMeanWkg, mass), pp = BiomechView.power(r.powerPeakWkg, mass);
                return `<tr><td>${r.idx}</td><td>${F(r.tUp, 2)}</td><td>${F(r.tDown, 2)}</td><td>${F(r.dh, 2)}</td><td>${F(r.vMean, 2)}</td><td>${F(r.vPeak, 2)}</td><td>${F(pm.v, mass ? 0 : 1)}</td><td>${F(pp.v, mass ? 0 : 1)}</td><td>${F(r.kneeRom, 0)}</td><td>${F(r.hipRom, 0)}</td><td>${F(r.trunkLean, 0)}</td><td>${F(r.shoulderFlex, 0)}</td><td>${F(r.elbowExt, 0)}</td></tr>`;
            }).join('');
            return `<table class="bio-table"><thead><tr><th>#</th><th>Rise s</th><th>Lower s</th><th>Δh m</th><th>v̄ m/s</th><th>v peak</th><th>P̄ ${unit}</th><th>P peak</th><th>Knee°</th><th>Hip°</th><th>Lean°</th><th>Sh flex°</th><th>Elbow°</th></tr></thead><tbody>${rows}</tbody></table>`;
        }
        const showP = CONFIG.sledPull.virtualResistanceN;
        const rows = sum.pulls.map(p =>
            `<tr><td>${p.idx}</td><td class="hand-${p.arm}">${p.arm}</td><td>${F(p.reachElbow, 0)}</td><td>${F(p.elbowDeficit, 0)}</td><td>${F(p.flexAtReach, 0)}</td><td>${F(p.endElbow, 0)}</td><td>${F(p.elbowRom, 0)}</td><td>${F(p.excursion, 2)}</td><td>${F(p.pullTime, 2)}</td><td>${F(p.vMean, 2)}</td><td>${F(p.vPeak, 2)}</td>${showP ? `<td>${F(p.powerW, 0)}</td>` : ''}</tr>`).join('');
        return `<table class="bio-table"><thead><tr><th>#</th><th>Hand</th><th>Reach elbow°</th><th>Deficit°</th><th>Sh flex°</th><th>End elbow°</th><th>ROM°</th><th>Excur. m</th><th>Time s</th><th>v̄ m/s</th><th>v peak</th>${showP ? '<th>P W</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`;
    }

    static extraLines(key, sum, mass) {
        const F = BiomechView.f, s = sum.session;
        if (key === 'wallBalls') {
            const p = BiomechView.power(s.powerPeakWkg.mean, mass);
            return `<div class="bio-extra">
                <span>Valid-rep rate <b>${F(sum.validRate, 0)}%</b></span>
                <span>Hip rise Δh <b>${F(s.dh.mean, 2)} m</b></span>
                <span>Peak power <b>${F(p.v, mass ? 0 : 1)} ${p.unit}</b></span>
                <span>Hip ROM <b>${F(s.hipRom.mean, 0)}°</b></span>
                <span>Trunk lean <b>${F(s.trunkLean.mean, 0)}°</b></span>
                <span>Elbow ext. at throw <b>${F(s.elbowExt.mean, 0)}°</b></span>
                <span>Fatigue index <b>${F(s.fatigueIndexPct, 0)}${s.fatigueIndexPct === null ? '' : '%'}</b></span>
                <span>CV power <b>${F(s.powerMeanWkg.cv, 0)}${s.powerMeanWkg.cv === null ? '' : '%'}</b></span>
            </div>`;
        }
        return `<div class="bio-extra">
            <span>Good-form rate <b>${F(s.goodFormRate, 0)}${s.goodFormRate === null ? '' : '%'}</b></span>
            <span>Partial pulls <b>${s.partial.L + s.partial.R}</b></span>
            <span>Shoulder flexion at reach <b>${F(s.flexAtReach.mean, 0)}°</b></span>
            <span>Pull excursion <b>${F(s.excursion.mean, 2)} m</b></span>
            <span>Peak pull velocity <b>${F(s.vPeak.mean, 2)} m/s</b></span>
            <span>Trunk sway <b>${F(s.trunkSway, 0)}°</b></span>
            <span>Velocity fatigue <b>${F(s.fatigueIndexPct, 0)}${s.fatigueIndexPct === null ? '' : '%'}</b></span>
            <span>CV velocity <b>${F(s.vMean.cv, 0)}${s.vMean.cv === null ? '' : '%'}</b></span>
            ${CONFIG.sledPull.virtualResistanceN ? `<span>Mean pull power <b>${F(s.powerW.mean, 0)} W</b></span>` : '<span>Power proxy <b>velocity</b></span>'}
        </div>`;
    }

    /** Full panel for the Station Results screen. */
    static renderPanel(key, sum, mass, chartId = 'bioChart') {
        const n = key === 'wallBalls' ? sum.reps.length : sum.pulls.length;
        const head = '<h4 class="bio-title">BIOMECHANICS</h4>';
        if (!n) {
            return `<div class="biomech-panel">${head}<p class="bio-empty">No valid ${key === 'wallBalls' ? 'reps' : 'pulls'} recorded, so there is nothing to analyse.</p><p class="bio-foot">${BIOMECH_FOOTNOTE}</p></div>`;
        }
        const chartTitle = key === 'wallBalls'
            ? `Mean power per rep (${mass ? 'W' : 'W/kg'})`
            : 'Mean pull velocity per pull (m/s)';
        const legend = key === 'sledPull'
            ? '<span class="lg lg-L">L</span><span class="lg lg-R">R</span>' : '';
        return `<div class="biomech-panel">
            ${head}
            <div class="bio-tiles">${BiomechView.tiles(key, sum, mass)}</div>
            <div class="bio-chart-wrap">
                <div class="bio-chart-title"><span>${chartTitle}</span><span class="bio-legend">${legend}<span class="lg lg-trend">trend</span></span></div>
                <canvas id="${chartId}" class="bio-chart"></canvas>
            </div>
            ${BiomechView.extraLines(key, sum, mass)}
            <details class="bio-details"><summary>Per-${key === 'wallBalls' ? 'rep' : 'pull'} table</summary><div class="bio-table-wrap">${BiomechView.tableHTML(key, sum, mass)}</div></details>
            <p class="bio-foot">${BIOMECH_FOOTNOTE}</p>
        </div>`;
    }

    /** Compact card for the Final Results screen. */
    static renderSummaryCard(key, sum, mass, title) {
        const F = BiomechView.f;
        if (!sum) return `<div class="final-station-card"><h4>${title}</h4><p>Not completed.</p></div>`;
        const s = sum.session;
        let lines;
        if (key === 'wallBalls') {
            const p = BiomechView.power(s.powerMeanWkg.mean, mass);
            lines = `<p>Mean power: <strong>${F(p.v, mass ? 0 : 1)} ${p.unit}</strong></p>
                <p>Peak rise velocity: ${F(s.vPeak.mean, 2)} m/s</p>
                <p>Hip rise Δh: ${F(s.dh.mean, 2)} m</p>
                <p>Knee ROM: ${F(s.kneeRom.mean, 0)}° · Hip ROM: ${F(s.hipRom.mean, 0)}°</p>
                <p>Shoulder flexion at throw: ${F(s.shoulderFlex.mean, 0)}°</p>
                <p>Valid-rep rate: ${F(sum.validRate, 0)}% · Fatigue index: ${F(s.fatigueIndexPct, 0)}${s.fatigueIndexPct === null ? '' : '%'}</p>`;
        } else {
            lines = `<p>Pulls: <strong>L ${s.count.L} · R ${s.count.R}</strong></p>
                <p>Mean pull velocity: ${F(s.vMean.mean, 2)} m/s</p>
                <p>Elbow ROM: ${F(s.elbowRom.mean, 0)}° · Reach extension: ${F(s.reachElbow.mean, 0)}°</p>
                <p>L/R symmetry (count / ROM / velocity): ${F(s.symmetry.count, 0)}% / ${F(s.symmetry.elbowRom, 0)}% / ${F(s.symmetry.vMean, 0)}%</p>
                <p>Good-form rate: ${F(s.goodFormRate, 0)}${s.goodFormRate === null ? '' : '%'} · Velocity fatigue: ${F(s.fatigueIndexPct, 0)}${s.fatigueIndexPct === null ? '' : '%'}</p>`;
        }
        return `<div class="final-station-card"><h4>${title}</h4>${lines}</div>`;
    }

    /** Draw per-rep bars + linear trend line on a plain canvas. */
    static drawChart(canvas, key, sum, mass) {
        if (!canvas) return;
        const items = key === 'wallBalls'
            ? sum.reps.map(r => ({ v: BiomechView.power(r.powerMeanWkg, mass).v, hand: null, n: r.idx }))
            : sum.pulls.map(p => ({ v: p.vMean, hand: p.arm, n: p.idx }));
        const dpr = window.devicePixelRatio || 1;
        const cw = canvas.clientWidth || 300, ch = canvas.clientHeight || 160;
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cw, ch);

        const vals = items.map(i => i.v).filter(v => v !== null && isFinite(v));
        if (!vals.length) return;
        const max = Math.max(...vals) * 1.15 || 1;
        const padL = 8, padR = 8, padT = 10, padB = 20;
        const W = cw - padL - padR, H = ch - padT - padB;
        const n = items.length;
        const slot = W / n;
        const bw = Math.min(26, slot * 0.7);

        ctx.strokeStyle = 'rgba(0,229,255,0.25)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(padL, padT + H + 0.5); ctx.lineTo(padL + W, padT + H + 0.5); ctx.stroke();

        const pts = [];
        items.forEach((it, i) => {
            const x = padL + slot * i + (slot - bw) / 2;
            if (it.v === null || !isFinite(it.v)) return;
            const h = it.v / max * H;
            ctx.fillStyle = it.hand === 'R' ? '#ff6b57' : '#00e5ff';
            ctx.shadowColor = ctx.fillStyle;
            ctx.shadowBlur = 8;
            ctx.fillRect(x, padT + H - h, bw, h);
            ctx.shadowBlur = 0;
            pts.push({ x: x + bw / 2, y: padT + H - h, i });
            ctx.fillStyle = 'rgba(200,210,230,0.8)';
            ctx.font = '10px Rajdhani, sans-serif';
            ctx.textAlign = 'center';
            if (n <= 20 || it.n % 2 === 0) ctx.fillText(String(it.n), x + bw / 2, ch - 6);
        });

        // Linear regression trend line (fatigue trend)
        if (pts.length >= 3) {
            const m = pts.length;
            const sx = pts.reduce((s, p) => s + p.i, 0), sy = pts.reduce((s, p) => s + p.y, 0);
            const sxy = pts.reduce((s, p) => s + p.i * p.y, 0), sxx = pts.reduce((s, p) => s + p.i * p.i, 0);
            const den = m * sxx - sx * sx;
            if (den !== 0) {
                const b = (m * sxy - sx * sy) / den, a = (sy - b * sx) / m;
                const xi0 = pts[0].i, xi1 = pts[m - 1].i;
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 2;
                ctx.setLineDash([6, 4]);
                ctx.beginPath();
                ctx.moveTo(pts[0].x, a + b * xi0);
                ctx.lineTo(pts[m - 1].x, a + b * xi1);
                ctx.stroke();
                ctx.setLineDash([]);
            }
        }
    }
}
