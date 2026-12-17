/**
 * Silver HYROX Home Challenge - Biomechanics (v1.2, front-facing)
 *
 * UI-ONLY estimates from a single phone camera. Nothing here is added to the
 * existing results objects or the Google Sheets payload. Summaries are stored
 * under their own localStorage key (BIOMECH_STORAGE_KEY).
 *
 * Both stations are filmed FRONT-ON. Image landmarks are normalised; pixel
 * space (x*vw, y*vh) is used for lengths/angles. World landmarks (metres,
 * origin at the hips) are used for 3D angles and depth. World z is approximate.
 *
 * Confidence: a per-rep metric is flagged "low" when the landmarks it uses had
 * visibility < 0.5 in more than 30% of that rep's frames.
 */

const BIOMECH_STORAGE_KEY = 'silverHyrox_biomech_v2';
const BIOMECH_LEGACY_KEY = 'silverHyrox_biomech_v1';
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
    static median(arr) {
        const a = BioMath.clean(arr).sort((x, y) => x - y);
        if (!a.length) return null;
        const m = a.length >> 1;
        return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
    }
    static std(arr) {
        const a = BioMath.clean(arr);
        if (a.length < 2) return 0;
        const m = BioMath.mean(a);
        return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
    }
    static cvPct(arr) {
        const a = BioMath.clean(arr);
        if (a.length < 2) return null;
        const m = BioMath.mean(a);
        return m ? BioMath.std(a) / Math.abs(m) * 100 : null;
    }
    static stats(arr) {
        const a = BioMath.clean(arr);
        if (!a.length) return { mean: null, best: null, cv: null };
        return { mean: BioMath.mean(a), best: Math.max(...a), cv: BioMath.cvPct(a) };
    }
    /** (mean first 3 - mean last 3) / mean first 3 * 100. Needs >= 6 values. */
    static fatigueIndex(arr) {
        const a = BioMath.clean(arr);
        if (a.length < 6) return null;
        const f = BioMath.mean(a.slice(0, 3)), l = BioMath.mean(a.slice(-3));
        return f ? (f - l) / f * 100 : null;
    }
    /** |L - R| / ((L + R)/2) * 100 */
    static symmetry(l, r) {
        if (l === null || r === null || l === undefined || r === undefined) return null;
        const m = (l + r) / 2;
        return m > 0 ? Math.abs(l - r) / m * 100 : null;
    }
    static range(arr) {
        const a = BioMath.clean(arr);
        return a.length >= 3 ? Math.max(...a) - Math.min(...a) : null;
    }
    static min(arr) { const a = BioMath.clean(arr); return a.length ? Math.min(...a) : null; }
    static max(arr) { const a = BioMath.clean(arr); return a.length ? Math.max(...a) : null; }
}

/** Keep roughly `hz` samples per second. Returns array of indices. */
function bioDownsampleIdx(samples, hz = 15) {
    const out = [];
    let last = -Infinity;
    const gap = 1000 / hz;
    samples.forEach((s, i) => { if (s.t - last >= gap) { out.push(i); last = s.t; } });
    return out;
}

// ---------------------------------------------------------------------------
// Shared scale calibration (metres per pixel, frontal plane)
// ---------------------------------------------------------------------------
class BiomechBase {
    constructor() { this.resetScale(); }

    resetScale() {
        this.shR = [];
        this.hpR = [];
        this.mPerPx = null;
        this.scaleEstimated = false;
        this.vw = PoseUtils.vw;
        this.vh = PoseUtils.vh;
    }

    /** Shoulder-width and hip-width (both in the frontal plane facing the camera). */
    addScaleFrame(lm, world) {
        if (!world) return;
        const sp = PoseUtils.distancePx(lm[11], lm[12]), sm = PoseUtils.distance3D(world[11], world[12]);
        if (sp > 20 && sm > 0.15) this.shR.push(sm / sp);
        const hp = PoseUtils.distancePx(lm[23], lm[24]), hm = PoseUtils.distance3D(world[23], world[24]);
        if (hp > 15 && hm > 0.1) this.hpR.push(hm / hp);
    }

    finalizeScale() {
        const vals = [BioMath.median(this.shR), BioMath.median(this.hpR)].filter(v => v !== null);
        if (vals.length) this.mPerPx = BioMath.mean(vals);
        else { this.mPerPx = 0.0015; this.scaleEstimated = true; }
        this.vw = PoseUtils.vw;
        this.vh = PoseUtils.vh;
    }
}

function bioMid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z || 0) + (b.z || 0)) / 2 }; }

/**
 * Frontal plane projection angle (deg): deviation of the knee from the hip-ankle line.
 * Positive = knee inward (valgus tendency). Assumes un-mirrored video, so the participant's
 * LEFT limb appears on the image RIGHT (sgn = -1) and the RIGHT limb on the image left (sgn = +1).
 */
function bioFppa(lm, h, k, a, sgn) {
    const H = PoseUtils.toPx(lm[h]), K = PoseUtils.toPx(lm[k]), A = PoseUtils.toPx(lm[a]);
    const ang = PoseUtils.calculateAngle(H, K, A);
    const dy = A.y - H.y;
    if (ang === null || Math.abs(dy) < 1) return null;
    const xl = H.x + (A.x - H.x) * (K.y - H.y) / dy;
    const off = K.x - xl;
    return (sgn * off >= 0 ? 1 : -1) * (180 - ang);
}

function bioFractionLow(samples, key) {
    if (!samples.length) return false;
    return samples.filter(s => s.v[key] < 0.5).length / samples.length > 0.3;
}

// ---------------------------------------------------------------------------
// WALL BALLS biomechanics (front-facing)
// ---------------------------------------------------------------------------
class WallBallsBiomech extends BiomechBase {
    constructor() { super(); this.reset(); }

    reset() {
        this.resetScale();
        this.samples = [];
        this.events = [];
        this.partials = [];
        this.cal = null;
        this.testStart = null;
    }

    addCalibrationFrame(lm, world) { this.addScaleFrame(lm, world); }

    finalizeCalibration(cal) { this.cal = cal; this.finalizeScale(); }

    startTest(t) { this.testStart = t; this.samples = []; this.events = []; this.partials = []; }

    event(t, type, counted) { this.events.push({ t, type, counted }); }
    partial(t) { this.partials.push(t); }

    sample(t, lm, world, info) {
        const vwd = PoseUtils.vw, vhd = PoseUtils.vh;
        const dx = (lm[12].x - lm[11].x) * vwd, dy = (lm[12].y - lm[11].y) * vhd;
        const ta = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI);
        const ankOk = lm[27].visibility > 0.5 && lm[28].visibility > 0.5;
        const v = (i) => lm[i].visibility;
        const rec = {
            t, head: info.head, state: info.state,
            hipY: (lm[23].y + lm[24].y) / 2, hipX: (lm[23].x + lm[24].x) / 2,
            ankX: ankOk ? (lm[27].x + lm[28].x) / 2 : (lm[25].x + lm[26].x) / 2,
            tilt: Math.min(ta, 180 - ta),
            lean: null, kL: null, kR: null, hL: null, hR: null,
            fL: bioFppa(lm, 23, 25, 27, -1), fR: bioFppa(lm, 24, 26, 28, 1),
            v: {
                kL: Math.min(v(23), v(25), v(27)), kR: Math.min(v(24), v(26), v(28)),
                hL: Math.min(v(11), v(23), v(25)), hR: Math.min(v(12), v(24), v(26)),
                tr: Math.min(v(11), v(12), v(23), v(24)), hd: v(0)
            }
        };
        if (world) {
            const sm = bioMid(world[11], world[12]), hm = bioMid(world[23], world[24]);
            const vx = sm.x - hm.x, vy = sm.y - hm.y, vz = sm.z - hm.z;
            const m = Math.hypot(vx, vy, vz);
            rec.lean = m > 0 ? Math.acos(Math.min(1, Math.abs(vy) / m)) * 180 / Math.PI : null;
            rec.kL = PoseUtils.calculateAngle3D(world[23], world[25], world[27]);
            rec.kR = PoseUtils.calculateAngle3D(world[24], world[26], world[28]);
            rec.hL = PoseUtils.calculateAngle3D(world[11], world[23], world[25]);
            rec.hR = PoseUtils.calculateAngle3D(world[12], world[24], world[26]);
        }
        this.samples.push(rec);
    }

    getSummary(anthro = {}) {
        const S = this.samples, cal = this.cal;
        const base = {
            station: 'wallBalls', version: 2, powerUnit: 'W/kg', mPerPx: this.mPerPx, scaleEstimated: this.scaleEstimated,
            partialCount: this.partials.length, reps: [], validReps: 0
        };
        if (!cal || !S.length) return { ...base, lines: null, session: null, trace: { t: [], head: [] }, per10s: [0, 0, 0], repMarks: [] };

        const range = cal.seated - cal.standing;
        const mpp = this.mPerPx || 0.0015, vw = this.vw, vh = this.vh;
        const ups = this.events.filter(e => e.type === 'up' && e.counted);
        const downs = this.events.filter(e => e.type === 'down');
        const idxAt = (t) => {
            let lo = 0, hi = S.length;
            while (lo < hi) { const m = (lo + hi) >> 1; if (S[m].t < t) lo = m + 1; else hi = m; }
            return Math.min(lo, S.length - 1);
        };
        const col = (a, b, k) => S.slice(a, b + 1).map(s => s[k]);
        const reps = [];

        ups.forEach((u, n) => {
            const iu = idxAt(u.t);
            const nextDown = downs.find(d => d.t > u.t);
            const prevDown = [...downs].reverse().find(d => d.t < u.t);
            const idn = nextDown ? idxAt(nextDown.t) : S.length - 1;
            const jMin = prevDown ? idxAt(prevDown.t) : 0;
            const zone = cal.seated - 0.10 * range;
            let j = iu;
            while (j > jMin && S[j].head < zone) j--;
            let m = Infinity;
            for (let i = j; i <= idn; i++) m = Math.min(m, S[i].head);
            let ip = iu;
            for (let i = j; i <= idn; i++) { if (S[i].head <= m + 0.03 * range) { ip = i; break; } }
            if (ip <= j) ip = Math.min(j + 1, S.length - 1);

            const tRise = Math.max(0.15, (S[ip].t - S[j].t) / 1000);
            const tLower = Math.max(0.05, (S[idn].t - S[ip].t) / 1000);
            const e2 = idxAt(S[idn].t + 400);
            const maxH = BioMath.max(col(ip, e2, 'head'));
            const hipYs = col(j, ip, 'hipY');
            const dh = (Math.max(...hipYs) - Math.min(...hipYs)) * vh * mpp;

            // upward hip velocity (central difference, real timestamps)
            const vel = [];
            for (let i = j + 1; i < ip; i++) {
                const dt = (S[i + 1].t - S[i - 1].t) / 1000;
                if (dt > 0) vel.push((S[i - 1].hipY - S[i + 1].hipY) / dt * vh * mpp);
            }
            const vMean = dh / tRise;
            const vPeak = Math.max(vMean, vel.length ? Math.max(...vel) : 0);
            // smoothness: number of distinct upward-velocity peaks
            const sm = vel.map((x, i) => (x + (vel[i - 1] ?? x) + (vel[i + 1] ?? x)) / 3);
            let peaks = 0;
            for (let i = 1; i < sm.length - 1; i++) if (sm[i] > sm[i - 1] && sm[i] >= sm[i + 1] && sm[i] > 0.2 * vPeak) peaks++;
            peaks = Math.max(1, peaks);

            const rom = (k) => { const a = BioMath.clean(col(j, idn, k)); return a.length >= 3 ? Math.max(...a) - Math.min(...a) : null; };
            const fppaAtFlex = (kk, fk) => {
                let bi = -1, bv = Infinity;
                for (let i = j; i <= ip; i++) if (S[i][kk] !== null && S[i][kk] < bv) { bv = S[i][kk]; bi = i; }
                return bi >= 0 ? S[bi][fk] : null;
            };
            const base0 = S[j].hipX - S[j].ankX;
            let shift = 0;
            for (let i = j; i <= ip; i++) shift = Math.max(shift, Math.abs((S[i].hipX - S[i].ankX) - base0));
            const upX = col(iu, idn, 'hipX');

            const win = S.slice(j, idn + 1);
            const lowF = (k) => bioFractionLow(win, k);
            const rep = {
                idx: n + 1, tRel: (u.t - this.testStart) / 1000,
                tRise, tLower, tCycle: tRise + tLower,
                completeness: (cal.seated - m) / range * 100,
                depth: (maxH - cal.standing) / range * 100,
                headDisp: (BioMath.max(col(j, ip, 'head')) - m) * vh * mpp,
                dh, vMean, vPeak,
                powerMean: 0.9 * GRAVITY * dh / tRise,   // W/kg
                powerPeak: 0.9 * GRAVITY * vPeak,        // W/kg
                kneeRomL: rom('kL'), kneeRomR: rom('kR'), hipRomL: rom('hL'), hipRomR: rom('hR'),
                lean: BioMath.max(col(j, ip, 'lean')),
                fppaL: fppaAtFlex('kL', 'fL'), fppaR: fppaAtFlex('kR', 'fR'),
                latLean: BioMath.max(col(j, ip, 'tilt')),
                shift: shift * vw * mpp * 100,
                sway: (Math.max(...upX) - Math.min(...upX)) * vw * mpp * 100,
                smooth: peaks
            };
            const lt = lowF('tr'), lh = lowF('hd');
            rep.low = {
                kneeRomL: lowF('kL'), kneeRomR: lowF('kR'), hipRomL: lowF('hL'), hipRomR: lowF('hR'),
                fppaL: lowF('kL'), fppaR: lowF('kR'),
                lean: lt, latLean: lt, shift: lt, sway: lt, dh: lt, vMean: lt, vPeak: lt, powerMean: lt, powerPeak: lt, smooth: lt,
                completeness: lh, depth: lh, headDisp: lh
            };
            reps.push(rep);
        });

        const col2 = (k) => reps.map(r => r[k]);
        const keys = ['tRise', 'tLower', 'tCycle', 'completeness', 'depth', 'headDisp', 'dh', 'vMean', 'vPeak', 'powerMean', 'powerPeak',
            'kneeRomL', 'kneeRomR', 'hipRomL', 'hipRomR', 'lean', 'fppaL', 'fppaR', 'latLean', 'shift', 'sway', 'smooth'];
        const session = {}, low = {};
        keys.forEach(k => {
            session[k] = BioMath.stats(col2(k));
            low[k] = reps.length > 0 && reps.filter(r => r.low && r.low[k]).length / reps.length > 0.5;
        });
        const intervals = [];
        for (let i = 1; i < reps.length; i++) intervals.push(reps[i].tRel - reps[i - 1].tRel);
        const per10 = [0, 0, 0];
        reps.forEach(r => { per10[Math.min(2, Math.floor(r.tRel / 10))]++; });
        const absM = (k) => BioMath.mean(col2(k).map(v => v === null ? null : Math.abs(v)));
        session.fatiguePower = BioMath.fatigueIndex(col2('powerMean'));
        session.fatigueVelocity = BioMath.fatigueIndex(col2('vMean'));
        session.rhythmCv = BioMath.cvPct(intervals);
        session.symKnee = BioMath.symmetry(session.kneeRomL.mean, session.kneeRomR.mean);
        session.symHip = BioMath.symmetry(session.hipRomL.mean, session.hipRomR.mean);
        session.symFppa = BioMath.symmetry(absM('fppaL'), absM('fppaR'));
        // Equation-based mean power (Alcazar et al. 2018, adapted to the 30 s test)
        const n = reps.length;
        session.equationPowerW = null;
        if (anthro.massKg && anthro.heightCm && n > 0) {
            const chair = (anthro.chairCm || 45) / 100;
            session.equationPowerW = 0.9 * anthro.massKg * GRAVITY * (0.5 * anthro.heightCm / 100 - chair) / ((30 / n) * 0.5);
        }
        session.low = low;

        const ds = bioDownsampleIdx(S, 15);
        return {
            ...base, validReps: n, reps, session, per10s: per10,
            lines: { seated: cal.seated, standing: cal.standing, top: cal.top, bottom: cal.bottom },
            repMarks: reps.map(r => r.tRel),
            trace: { t: ds.map(i => +((S[i].t - this.testStart) / 1000).toFixed(2)), head: ds.map(i => +S[i].head.toFixed(4)) }
        };
    }
}

// ---------------------------------------------------------------------------
// SLED PULL biomechanics (front-facing)
// ---------------------------------------------------------------------------
class SledPullBiomech extends BiomechBase {
    constructor() { super(); this.reset(); }

    reset() {
        this.resetScale();
        this.samples = [];
        this.pulls = [];
        this.rejects = [];
        this.fwds = [];
        this.testStart = null;
    }

    addCalibrationFrame(lm, world) { this.addScaleFrame(lm, world); }
    finalizeCalibration() { this.finalizeScale(); }
    startTest(t) { this.testStart = t; this.samples = []; this.pulls = []; this.rejects = []; this.fwds = []; }

    pull(ev) { this.pulls.push(ev); }
    reject(t, type, arm) { this.rejects.push({ t, type, arm }); }
    fwd(t, arm) { this.fwds.push({ t, arm }); }

    sample(t, lm, world, info) {
        const A = SeatedRowStation.ARM;
        const v = (i) => lm[i].visibility;
        const dx = (lm[12].x - lm[11].x) * PoseUtils.vw, dy = (lm[12].y - lm[11].y) * PoseUtils.vh;
        const ta = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI);
        const rec = {
            t, sL: info.sL, sR: info.sR, tilt: Math.min(ta, 180 - ta), yaw: null, L: null, R: null,
            v: { L: Math.min(v(11), v(13), v(15)), R: Math.min(v(12), v(14), v(16)), tr: Math.min(v(11), v(12), v(23), v(24)) }
        };
        if (world) {
            rec.yaw = Math.atan2(world[12].z - world[11].z, world[12].x - world[11].x) * 180 / Math.PI;
            for (const k of ['L', 'R']) {
                const d = A[k], s = world[d.s], w = world[d.w];
                rec[k] = {
                    rx: w.x - s.x, ry: w.y - s.y, rz: w.z - s.z,
                    elbow: PoseUtils.calculateAngle3D(s, world[d.e], w),
                    sho: PoseUtils.calculateAngle3D(world[d.h], s, world[d.e]),
                    wy: lm[d.w].y, depth: s.z - w.z
                };
            }
        }
        this.samples.push(rec);
    }

    getSummary() {
        const S = this.samples;
        const base = { station: 'sledPull', version: 2, mPerPx: this.mPerPx, scaleEstimated: this.scaleEstimated, pulls: [], rejects: [] };
        if (!S.length) return { ...base, session: null, trace: { t: [], sL: [], sR: [] }, marks: { pulls: [], rejects: [] }, per10s: [0, 0, 0] };

        const mpp = this.mPerPx || 0.0015, vh = this.vh;
        const F = CONFIG.sledPull.virtualResistanceN;
        const idxAt = (t) => {
            let lo = 0, hi = S.length;
            while (lo < hi) { const m = (lo + hi) >> 1; if (S[m].t < t) lo = m + 1; else hi = m; }
            return Math.min(lo, S.length - 1);
        };
        const pulls = [...this.pulls].sort((a, b) => a.tEnd - b.tEnd).map((p, n) => {
            const a = idxAt(p.tStart), b = Math.max(a + 1, idxAt(p.tEnd));
            const arm = p.arm;
            const win = S.slice(a, Math.min(b, S.length - 1) + 1);
            const aw = win.filter(s => s[arm]);
            let path = 0;
            const speeds = [];
            for (let i = 1; i < aw.length; i++) {
                const A0 = aw[i - 1][arm], A1 = aw[i][arm];
                path += Math.hypot(A1.rx - A0.rx, A1.ry - A0.ry, A1.rz - A0.rz);
            }
            for (let i = 1; i < aw.length - 1; i++) {
                const A0 = aw[i - 1][arm], A2 = aw[i + 1][arm], dt = (aw[i + 1].t - aw[i - 1].t) / 1000;
                if (dt > 0) speeds.push(Math.hypot(A2.rx - A0.rx, A2.ry - A0.ry, A2.rz - A0.rz) / dt);
            }
            const pullTime = Math.max(0.1, (p.tEnd - p.tStart) / 1000);
            const vMean = path / pullTime;
            const vPeak = Math.max(vMean, speeds.length ? Math.max(...speeds) : 0);
            const nextFwd = this.fwds.find(f => f.arm === arm && f.t > p.tEnd);
            // Pull amplitude: peak-to-peak wrist excursion (largest 3D distance from the start position), metres
            let amplitude = null;
            if (aw.length >= 2) {
                const a0 = aw[0][arm];
                amplitude = Math.max(...aw.map(s => Math.hypot(s[arm].rx - a0.rx, s[arm].ry - a0.ry, s[arm].rz - a0.rz)));
            }
            const g = (k) => aw.map(s => s[arm][k]);
            const wy = g('wy'), depth = g('depth');
            const yawR = BioMath.range(win.map(s => s.yaw)), tiltR = BioMath.range(win.map(s => s.tilt));
            const lowArm = bioFractionLow(win.map(s => ({ v: { x: s.v[arm] } })), 'x');
            const lowTr = bioFractionLow(win, 'tr') || bioFractionLow(win.map(s => ({ v: { x: s.v.tr } })), 'x');
            return {
                idx: n + 1, arm, tRel: (p.tEnd - this.testStart) / 1000,
                pullTime, resetTime: nextFwd ? (nextFwd.t - p.tEnd) / 1000 : null,
                path, depthExc: depth.length >= 3 ? Math.max(...depth) - Math.min(...depth) : null,
                vertExc: wy.length >= 3 ? (Math.max(...wy) - Math.min(...wy)) * vh * mpp : null,
                amplitude,
                vMean, vPeak,
                elbowRom: BioMath.range(g('elbow')), shoRom: BioMath.range(g('sho')),
                rotation: yawR, latLean: tiltR,
                powerW: F ? F * vMean : null, workJ: F ? F * path : null,
                low: { path: lowArm, depthExc: lowArm, vertExc: lowArm, amplitude: lowArm, vMean: lowArm, vPeak: lowArm,
                    elbowRom: lowArm, shoRom: lowArm, rotation: lowTr, latLean: lowTr }
            };
        });

        const hand = (a) => pulls.filter(p => p.arm === a);
        const L = hand('L'), R = hand('R');
        const mean = (arr, k) => BioMath.mean(arr.map(p => p[k]));
        const col = (k) => pulls.map(p => p[k]);
        const keys = ['pullTime', 'resetTime', 'path', 'depthExc', 'vertExc', 'amplitude', 'vMean', 'vPeak', 'elbowRom', 'shoRom', 'rotation', 'latLean', 'powerW', 'workJ'];
        const session = {}, low = {};
        keys.forEach(k => {
            session[k] = BioMath.stats(col(k));
            low[k] = pulls.length > 0 && pulls.filter(p => p.low[k]).length / pulls.length > 0.5;
        });
        const counted = pulls.length;
        const intervals = [], LR = [], RL = [];
        for (let i = 1; i < pulls.length; i++) {
            const dt = pulls[i].tRel - pulls[i - 1].tRel;
            intervals.push(dt);
            if (pulls[i - 1].arm === 'L' && pulls[i].arm === 'R') LR.push(dt);
            if (pulls[i - 1].arm === 'R' && pulls[i].arm === 'L') RL.push(dt);
        }
        const elapsed = Math.max(1, Math.min(30, (S[S.length - 1].t - this.testStart) / 1000));
        const per10 = [0, 0, 0];
        pulls.forEach(p => { per10[Math.min(2, Math.floor(p.tRel / 10))]++; });
        const perHand = (a) => ({ path: mean(hand(a), 'path'), vMean: mean(hand(a), 'vMean'), elbowRom: mean(hand(a), 'elbowRom'), shoRom: mean(hand(a), 'shoRom'), amplitude: mean(hand(a), 'amplitude'), count: hand(a).length });
        const pl = perHand('L'), pr = perHand('R');
        session.count = { L: L.length, R: R.length };
        // Informational only: share of consecutive pulls made by opposite hands (never gates counting)
        let opp = 0;
        for (let i = 1; i < pulls.length; i++) if (pulls[i].arm !== pulls[i - 1].arm) opp++;
        session.alternationInfo = pulls.length > 1 ? opp / (pulls.length - 1) * 100 : null;
        session.cadence = counted / elapsed * 60;
        session.rhythmCv = BioMath.cvPct(intervals);
        session.timingSym = BioMath.symmetry(BioMath.mean(LR), BioMath.mean(RL));
        session.perHand = { L: pl, R: pr };
        session.sym = {
            count: BioMath.symmetry(pl.count, pr.count), path: BioMath.symmetry(pl.path, pr.path), vMean: BioMath.symmetry(pl.vMean, pr.vMean),
            elbowRom: BioMath.symmetry(pl.elbowRom, pr.elbowRom), shoRom: BioMath.symmetry(pl.shoRom, pr.shoRom)
        };
        session.fatigueVelocity = BioMath.fatigueIndex(col('vMean'));
        session.fatiguePath = BioMath.fatigueIndex(col('path'));
        session.low = low;

        const ds = bioDownsampleIdx(S, 15);
        const rel = (t) => +((t - this.testStart) / 1000).toFixed(2);
        const r2 = (v) => v === null || v === undefined ? null : +v.toFixed(3);
        return {
            ...base, pulls, session, per10s: per10,
            marks: {
                pulls: pulls.map(p => ({ t: p.tRel, arm: p.arm })),
                rejects: this.rejects.map(r => ({ t: rel(r.t), type: r.type, arm: r.arm }))
            },
            trace: { t: ds.map(i => +((S[i].t - this.testStart) / 1000).toFixed(2)), sL: ds.map(i => r2(S[i].sL)), sR: ds.map(i => r2(S[i].sR)) }
        };
    }
}

// ---------------------------------------------------------------------------
// Storage (own key; never mixed into results / Sheets)
// ---------------------------------------------------------------------------
class BiomechStore {
    static getAll() {
        try { return JSON.parse(localStorage.getItem(BIOMECH_STORAGE_KEY)) || []; } catch { return []; }
    }
    static save(timestamp, wallBalls, sledPull, anthropometrics) {
        try {
            const all = BiomechStore.getAll();
            all.push({ timestamp, wallBalls: wallBalls || null, sledPull: sledPull || null, anthropometrics: anthropometrics || null });
            localStorage.setItem(BIOMECH_STORAGE_KEY, JSON.stringify(all));
            return true;
        } catch (e) { console.error('Biomech save failed', e); return false; }
    }
    /** Clears v2 and the legacy v1 key (used by History "Delete all"). */
    static clear() {
        localStorage.removeItem(BIOMECH_STORAGE_KEY);
        localStorage.removeItem(BIOMECH_LEGACY_KEY);
    }
}

// ---------------------------------------------------------------------------
// Flat export of the biomechanics session summary (additive Google Sheets columns)
// ---------------------------------------------------------------------------
/**
 * Column order = the order of the EXT_COLS list in apps-script/Code.gs. Keep both in sync.
 * Raw body weight, height and chair height are NEVER exported. Power is exported per kg.
 */
const BIOMECH_EXPORT_KEYS = [
    'appVersion', 'schemaVersion', 'modelVariant', 'wbScaleMPerPx', 'spScaleMPerPx',
    // Wall Balls
    'wbPartial', 'wbCompletenessPct', 'wbSitDepthPct', 'wbRiseTimeS', 'wbLowerTimeS', 'wbCycleTimeS',
    'wbHeadDispM', 'wbHipRiseM', 'wbRiseVelMps', 'wbPeakVelMps', 'wbPowerMeanWkg', 'wbPowerBestWkg', 'wbPowerPeakWkg',
    'wbKneeRomL', 'wbKneeRomR', 'wbHipRomL', 'wbHipRomR', 'wbTrunkLeanDeg', 'wbTrunkLatDeg', 'wbFppaL', 'wbFppaR',
    'wbShiftCm', 'wbSwayCm', 'wbSmoothPeaks', 'wbFatiguePowerPct', 'wbFatigueVelPct', 'wbRhythmCvPct',
    'wbSymKneePct', 'wbSymHipPct', 'wbSymFppaPct', 'wbReps0to10', 'wbReps10to20', 'wbReps20to30', 'wbEquationPowerW',
    // Sled Pull
    'spPullsL', 'spPullsR', 'spAlternationPct', 'spPullTimeS', 'spResetTimeS', 'spPathM', 'spDepthExcM', 'spVertExcM',
    'spAmplitudeM', 'spVelMps', 'spPeakVelMps', 'spElbowRomL', 'spElbowRomR', 'spShoRomL', 'spShoRomR',
    'spTrunkRotDeg', 'spTrunkLatDeg', 'spCadencePpm', 'spRhythmCvPct', 'spTimingSymPct',
    'spSymCountPct', 'spSymPathPct', 'spSymVelPct', 'spSymElbowPct', 'spSymShoPct',
    'spFatigueVelPct', 'spFatiguePathPct', 'spPulls0to10', 'spPulls10to20', 'spPulls20to30'
];

class BiomechExport {
    /** Returns a flat object of the additional Sheets columns (numbers rounded; '' when unavailable). */
    static flatten(wb, sp) {
        const r = (v, d = 3) => (v === null || v === undefined || !isFinite(v)) ? '' : +v.toFixed(d);
        const o = { appVersion: CONFIG.app.version, schemaVersion: 3, modelVariant: CONFIG.pose.modelVariant,
            wbScaleMPerPx: r(wb && wb.mPerPx, 6), spScaleMPerPx: r(sp && sp.mPerPx, 6) };
        BIOMECH_EXPORT_KEYS.forEach(k => { if (!(k in o)) o[k] = ''; });

        if (wb && wb.session && wb.validReps > 0) {
            const s = wb.session, m = (k) => s[k].mean;
            Object.assign(o, {
                wbPartial: wb.partialCount, wbCompletenessPct: r(m('completeness'), 1), wbSitDepthPct: r(m('depth'), 1),
                wbRiseTimeS: r(m('tRise')), wbLowerTimeS: r(m('tLower')), wbCycleTimeS: r(m('tCycle')),
                wbHeadDispM: r(m('headDisp')), wbHipRiseM: r(m('dh')), wbRiseVelMps: r(m('vMean')), wbPeakVelMps: r(m('vPeak')),
                wbPowerMeanWkg: r(m('powerMean'), 2), wbPowerBestWkg: r(s.powerMean.best, 2), wbPowerPeakWkg: r(m('powerPeak'), 2),
                wbKneeRomL: r(m('kneeRomL'), 1), wbKneeRomR: r(m('kneeRomR'), 1), wbHipRomL: r(m('hipRomL'), 1), wbHipRomR: r(m('hipRomR'), 1),
                wbTrunkLeanDeg: r(m('lean'), 1), wbTrunkLatDeg: r(m('latLean'), 1), wbFppaL: r(m('fppaL'), 1), wbFppaR: r(m('fppaR'), 1),
                wbShiftCm: r(m('shift'), 1), wbSwayCm: r(m('sway'), 1), wbSmoothPeaks: r(m('smooth'), 2),
                wbFatiguePowerPct: r(s.fatiguePower, 1), wbFatigueVelPct: r(s.fatigueVelocity, 1), wbRhythmCvPct: r(s.rhythmCv, 1),
                wbSymKneePct: r(s.symKnee, 1), wbSymHipPct: r(s.symHip, 1), wbSymFppaPct: r(s.symFppa, 1),
                wbReps0to10: wb.per10s[0], wbReps10to20: wb.per10s[1], wbReps20to30: wb.per10s[2],
                wbEquationPowerW: r(s.equationPowerW, 1)
            });
        }
        if (sp && sp.session && sp.pulls.length > 0) {
            const s = sp.session, m = (k) => s[k].mean, ph = s.perHand;
            Object.assign(o, {
                spPullsL: s.count.L, spPullsR: s.count.R, spAlternationPct: r(s.alternationInfo, 1),
                spPullTimeS: r(m('pullTime')), spResetTimeS: r(m('resetTime')), spPathM: r(m('path')),
                spDepthExcM: r(m('depthExc')), spVertExcM: r(m('vertExc')), spAmplitudeM: r(m('amplitude')),
                spVelMps: r(m('vMean')), spPeakVelMps: r(m('vPeak')),
                spElbowRomL: r(ph.L.elbowRom, 1), spElbowRomR: r(ph.R.elbowRom, 1), spShoRomL: r(ph.L.shoRom, 1), spShoRomR: r(ph.R.shoRom, 1),
                spTrunkRotDeg: r(m('rotation'), 1), spTrunkLatDeg: r(m('latLean'), 1),
                spCadencePpm: r(s.cadence, 1), spRhythmCvPct: r(s.rhythmCv, 1), spTimingSymPct: r(s.timingSym, 1),
                spSymCountPct: r(s.sym.count, 1), spSymPathPct: r(s.sym.path, 1), spSymVelPct: r(s.sym.vMean, 1),
                spSymElbowPct: r(s.sym.elbowRom, 1), spSymShoPct: r(s.sym.shoRom, 1),
                spFatigueVelPct: r(s.fatigueVelocity, 1), spFatiguePathPct: r(s.fatiguePath, 1),
                spPulls0to10: sp.per10s[0], spPulls10to20: sp.per10s[1], spPulls20to30: sp.per10s[2]
            });
        }
        return o;
    }
}

// ---------------------------------------------------------------------------
// Rule-based insights (plain language, non-diagnostic)
// ---------------------------------------------------------------------------
class BiomechInsights {
    static generate(wb, sp) {
        const T = CONFIG.insights, out = [];
        const f0 = (v) => Math.round(v);
        const add = (pri, text) => out.push({ pri, text });

        if (wb && wb.session && wb.validReps > 0) {
            const s = wb.session;
            if (s.fatiguePower !== null && s.fatiguePower >= T.fatigueDropPct)
                add(90, `Rise power dropped ${f0(s.fatiguePower)}% from your first to last reps.`);
            else if (s.fatiguePower !== null && s.fatiguePower <= -T.fatigueDropPct)
                add(40, `Rise power increased ${f0(-s.fatiguePower)}% from your first to last reps, so you finished strong.`);
            const aL = s.fppaL.mean, aR = s.fppaR.mean;
            if (aL !== null && aR !== null && Math.abs(aL - aR) >= T.fppaDiffDeg) {
                const side = aL > aR ? 'Left' : 'Right';
                add(85, `${side} knee tracked inward more than ${aL > aR ? 'right' : 'left'} (FPPA ${f0(Math.max(aL, aR))}° vs ${f0(Math.min(aL, aR))}°).`);
            }
            if (s.completeness.mean !== null && s.completeness.mean < T.completenessLowPct)
                add(80, `On average you reached ${f0(s.completeness.mean)}% of your calibrated standing height.`);
            if (wb.partialCount >= T.partialMin)
                add(70, `${wb.partialCount} partial rises were not counted. Standing fully tall counts every time.`);
            if (s.lean.mean !== null && s.lean.mean >= T.leanHighDeg)
                add(60, `You leaned forward about ${f0(s.lean.mean)}° on average while rising.`);
            if (s.smooth.mean !== null && s.smooth.mean >= T.smoothnessPeaks)
                add(55, 'Rises had several pauses or hesitations rather than one smooth push.');
            if (s.symKnee !== null && s.symKnee >= T.symmetryPct)
                add(65, `Knee bend differed between legs by ${f0(s.symKnee)}%.`);
            if (s.rhythmCv !== null && s.rhythmCv >= T.cvHighPct)
                add(50, `Your rep rhythm varied (CV ${f0(s.rhythmCv)}%).`);
        }
        if (sp && sp.session && sp.pulls.length > 0) {
            const s = sp.session, ph = s.perHand;
            add(44, `Left hand made ${s.count.L} pulls and right hand ${s.count.R}.`);
            if (s.alternationInfo !== null)
                add(30, `Hand alternation (info) was ${f0(s.alternationInfo)}%: the share of consecutive pulls made by opposite hands.`);
            if (ph.L.path !== null && ph.R.path !== null && s.sym.path !== null && s.sym.path >= T.pathDiffPct) {
                const shorter = ph.L.path < ph.R.path ? 'Left' : 'Right';
                const pct = Math.abs(ph.L.path - ph.R.path) / Math.max(ph.L.path, ph.R.path) * 100;
                add(84, `${shorter}-hand pulls were ${f0(pct)}% shorter than ${shorter === 'Left' ? 'right' : 'left'}.`);
            }
            if (s.fatigueVelocity !== null && s.fatigueVelocity >= T.fatigueDropPct)
                add(82, `Pull velocity dropped ${f0(s.fatigueVelocity)}% from your first to last pulls.`);
            if (s.sym.count !== null && s.sym.count >= T.symmetryPct)
                add(62, `Pull counts were uneven between hands (L ${s.count.L}, R ${s.count.R}).`);
            if (s.rotation.mean !== null && s.rotation.mean >= T.trunkRotationDeg)
                add(58, `Your shoulders rotated about ${f0(s.rotation.mean)}° during pulls, so the trunk helped the pull.`);
            if (s.rhythmCv !== null && s.rhythmCv >= T.cvHighPct)
                add(48, `Your pulling rhythm varied (CV ${f0(s.rhythmCv)}%).`);
            if (s.timingSym !== null && s.timingSym >= T.symmetryPct)
                add(46, `Left-to-right and right-to-left timing differed by ${f0(s.timingSym)}%.`);
        }
        out.sort((a, b) => b.pri - a.pri);
        const texts = out.slice(0, T.max).map(o => o.text);
        if (!texts.length) texts.push('No notable asymmetries or fatigue trends were detected in this session.');
        return texts;
    }
}

// ---------------------------------------------------------------------------
// View helpers (HTML strings + plain-canvas charts)
// ---------------------------------------------------------------------------
class BiomechView {
    static f(v, d = 1, unit = '') {
        return (v === null || v === undefined || !isFinite(v)) ? '—' : `${v.toFixed(d)}${unit}`;
    }

    /** value with optional low-confidence styling */
    static v(v, d, low = false, unit = '') {
        const t = BiomechView.f(v, d, unit);
        return (low && t !== '—') ? `<span class="low" title="Low confidence: landmarks were poorly visible">${t} ⓘ</span>` : t;
    }

    static power(wkg, massKg) {
        if (wkg === null || wkg === undefined) return { v: null, unit: massKg ? 'W' : 'W/kg' };
        return massKg ? { v: wkg * massKg, unit: 'W' } : { v: wkg, unit: 'W/kg' };
    }

    static tile(label, valueHtml, sub = '') {
        return `<div class="bio-tile"><span class="bio-tile-label">${label}</span><span class="bio-tile-val">${valueHtml}</span>${sub ? `<span class="bio-tile-sub">${sub}</span>` : ''}</div>`;
    }

    static unit(u) { return `<small>${u}</small>`; }

    // ---------- Wall Balls ----------
    static wallBallsTiles(sum, mass) {
        const s = sum.session, F = BiomechView.f, V = BiomechView.v, T = BiomechView.tile, U = BiomechView.unit, lo = s.low;
        const pm = BiomechView.power(s.powerMean.mean, mass), pp = BiomechView.power(s.powerPeak.mean, mass);
        const d = mass ? 0 : 1;
        return [
            T('Mean power', `${V(pm.v, d, lo.powerMean)}${U(pm.unit)}`, `best ${F(BiomechView.power(s.powerMean.best, mass).v, d)}`),
            T('Peak power', `${V(pp.v, d, lo.powerPeak)}${U(pp.unit)}`),
            T('Mean rise velocity', `${V(s.vMean.mean, 2, lo.vMean)}${U('m/s')}`, `peak ${F(s.vPeak.mean, 2)} m/s`),
            T('Rise completeness', `${V(s.completeness.mean, 0, lo.completeness)}${U('%')}`, `sit depth ${F(s.depth.mean, 0)}%`),
            T('Knee ROM L / R', `${V(s.kneeRomL.mean, 0, lo.kneeRomL)} / ${V(s.kneeRomR.mean, 0, lo.kneeRomR)}${U('°')}`, `symmetry ${F(s.symKnee, 0)}%`),
            T('Hip ROM L / R', `${V(s.hipRomL.mean, 0, lo.hipRomL)} / ${V(s.hipRomR.mean, 0, lo.hipRomR)}${U('°')}`, `symmetry ${F(s.symHip, 0)}%`),
            T('Trunk forward lean', `${V(s.lean.mean, 0, lo.lean)}${U('°')}`, `lateral ${F(s.latLean.mean, 0)}°`),
            T('Knee FPPA L / R', `${V(s.fppaL.mean, 0, lo.fppaL)} / ${V(s.fppaR.mean, 0, lo.fppaR)}${U('°')}`, '+ = knee inward'),
            T('Fatigue index', `${F(s.fatiguePower, 0)}${s.fatiguePower === null ? '' : U('%')}`, 'power, first 3 vs last 3'),
            T('Rhythm CV', `${F(s.rhythmCv, 0)}${s.rhythmCv === null ? '' : U('%')}`, `smoothness ${F(s.smooth.mean, 1)} peaks`)
        ].join('');
    }

    static wallBallsExtra(sum, mass) {
        const s = sum.session, F = BiomechView.f;
        const eq = s.equationPowerW;
        return `<div class="bio-extra">
            <span>Reps per 10 s <b>${sum.per10s.join(' · ')}</b></span>
            <span>Partial rises <b>${sum.partialCount}</b></span>
            <span>Head displacement <b>${F(s.headDisp.mean, 2)} m</b></span>
            <span>Hip rise Δh <b>${F(s.dh.mean, 2)} m</b></span>
            <span>Rise / lower time <b>${F(s.tRise.mean, 2)} / ${F(s.tLower.mean, 2)} s</b></span>
            <span>Weight shift <b>${F(s.shift.mean, 1)} cm</b></span>
            <span>Standing sway <b>${F(s.sway.mean, 1)} cm</b></span>
            <span>FPPA symmetry <b>${F(s.symFppa, 0)}${s.symFppa === null ? '' : '%'}</b></span>
            <span>Velocity fatigue <b>${F(s.fatigueVelocity, 0)}${s.fatigueVelocity === null ? '' : '%'}</b></span>
            <span>Equation estimate (mean power) <b>${eq === null ? '—' : F(eq, 0) + ' W'}</b></span>
        </div>`;
    }

    static wallBallsTable(sum, mass) {
        const F = BiomechView.f, V = BiomechView.v;
        const unit = mass ? 'W' : 'W/kg', d = mass ? 0 : 1;
        const rows = sum.reps.map(r => {
            const L = r.low, pm = BiomechView.power(r.powerMean, mass), pp = BiomechView.power(r.powerPeak, mass);
            return `<tr><td>${r.idx}</td><td>${F(r.tRise, 2)}</td><td>${F(r.tLower, 2)}</td><td>${F(r.tCycle, 2)}</td><td>${V(r.completeness, 0, L.completeness)}</td><td>${V(r.depth, 0, L.depth)}</td><td>${V(r.dh, 2, L.dh)}</td><td>${V(r.vMean, 2, L.vMean)}</td><td>${V(r.vPeak, 2, L.vPeak)}</td><td>${V(pm.v, d, L.powerMean)}</td><td>${V(pp.v, d, L.powerPeak)}</td><td>${V(r.kneeRomL, 0, L.kneeRomL)}</td><td>${V(r.kneeRomR, 0, L.kneeRomR)}</td><td>${V(r.hipRomL, 0, L.hipRomL)}</td><td>${V(r.hipRomR, 0, L.hipRomR)}</td><td>${V(r.lean, 0, L.lean)}</td><td>${V(r.fppaL, 0, L.fppaL)}</td><td>${V(r.fppaR, 0, L.fppaR)}</td><td>${V(r.latLean, 0, L.latLean)}</td><td>${V(r.shift, 1, L.shift)}</td><td>${V(r.sway, 1, L.sway)}</td><td>${F(r.smooth, 0)}</td></tr>`;
        }).join('');
        return `<table class="bio-table"><thead><tr><th>#</th><th>Rise s</th><th>Lower s</th><th>Cycle s</th><th>Compl %</th><th>Depth %</th><th>Δh m</th><th>v̄ m/s</th><th>v pk</th><th>P̄ ${unit}</th><th>P pk</th><th>Knee L°</th><th>Knee R°</th><th>Hip L°</th><th>Hip R°</th><th>Lean°</th><th>FPPA L°</th><th>FPPA R°</th><th>Lat°</th><th>Shift cm</th><th>Sway cm</th><th>Peaks</th></tr></thead><tbody>${rows}</tbody></table>`;
    }

    // ---------- Sled Pull ----------
    static sledPullTiles(sum) {
        const s = sum.session, F = BiomechView.f, V = BiomechView.v, T = BiomechView.tile, U = BiomechView.unit, lo = s.low, ph = s.perHand;
        const sy = s.sym;
        return [
            T('Pulls L / R', `${s.count.L} / ${s.count.R}`, `total ${s.count.L + s.count.R}`),
            T('Hand alternation (info)', `${F(s.alternationInfo, 0)}${s.alternationInfo === null ? '' : U('%')}`, 'does not affect counting'),
            T('Mean pull velocity', `${V(s.vMean.mean, 2, lo.vMean)}${U('m/s')}`, `peak ${F(s.vPeak.mean, 2)} m/s`),
            T('Hand path', `${V(s.path.mean, 2, lo.path)}${U('m')}`, `depth ${F(s.depthExc.mean, 2)} m · vertical ${F(s.vertExc.mean, 2)} m`),
            T('Elbow ROM L / R', `${V(ph.L.elbowRom, 0, lo.elbowRom)} / ${V(ph.R.elbowRom, 0, lo.elbowRom)}${U('°')}`),
            T('Shoulder ROM L / R', `${V(ph.L.shoRom, 0, lo.shoRom)} / ${V(ph.R.shoRom, 0, lo.shoRom)}${U('°')}`),
            T('Pull amplitude', `${V(s.amplitude.mean, 2, lo.amplitude)}${U('m')}`, 'peak-to-peak wrist travel'),
            T('Trunk rotation', `${V(s.rotation.mean, 0, lo.rotation)}${U('°')}`, `lateral lean ${F(s.latLean.mean, 0)}°`),
            T('Cadence', `${F(s.cadence, 0)}${U('pulls/min')}`, `rhythm CV ${F(s.rhythmCv, 0)}${s.rhythmCv === null ? '' : '%'}`),
            T('L/R symmetry', `${F(sy.count, 0)}${sy.count === null ? '' : U('%')}`, `path ${F(sy.path, 0)}% · vel ${F(sy.vMean, 0)}%`),
            T('Fatigue index', `${F(s.fatigueVelocity, 0)}${s.fatigueVelocity === null ? '' : U('%')}`, 'velocity, first 3 vs last 3')
        ].join('');
    }

    static sledPullExtra(sum) {
        const s = sum.session, F = BiomechView.f, F0 = CONFIG.sledPull.virtualResistanceN;
        return `<div class="bio-extra">
            <span>Pulls per 10 s <b>${sum.per10s.join(' · ')}</b></span>
            <span>Pull / reset time <b>${F(s.pullTime.mean, 2)} / ${F(s.resetTime.mean, 2)} s</b></span>
            <span>Timing symmetry L→R vs R→L <b>${F(s.timingSym, 0)}${s.timingSym === null ? '' : '%'}</b></span>
            <span>Elbow ROM symmetry <b>${F(s.sym.elbowRom, 0)}${s.sym.elbowRom === null ? '' : '%'}</b></span>
            <span>Shoulder ROM symmetry <b>${F(s.sym.shoRom, 0)}${s.sym.shoRom === null ? '' : '%'}</b></span>
            <span>Path fatigue <b>${F(s.fatiguePath, 0)}${s.fatiguePath === null ? '' : '%'}</b></span>
            ${F0 ? `<span>Mean pull power <b>${F(s.powerW.mean, 0)} W</b></span><span>Work per pull <b>${F(s.workJ.mean, 1)} J</b></span>` : '<span>Power proxy <b>pull velocity</b></span>'}
        </div>`;
    }

    static sledPullTable(sum) {
        const F = BiomechView.f, V = BiomechView.v, showP = !!CONFIG.sledPull.virtualResistanceN;
        const rows = sum.pulls.map(p => {
            const L = p.low;
            return `<tr><td>${p.idx}</td><td class="hand-${p.arm}">${p.arm}</td><td>${F(p.pullTime, 2)}</td><td>${F(p.resetTime, 2)}</td><td>${V(p.path, 2, L.path)}</td><td>${V(p.depthExc, 2, L.depthExc)}</td><td>${V(p.vertExc, 2, L.vertExc)}</td><td>${V(p.amplitude, 2, L.amplitude)}</td><td>${V(p.vMean, 2, L.vMean)}</td><td>${V(p.vPeak, 2, L.vPeak)}</td><td>${V(p.elbowRom, 0, L.elbowRom)}</td><td>${V(p.shoRom, 0, L.shoRom)}</td><td>${V(p.rotation, 0, L.rotation)}</td><td>${V(p.latLean, 0, L.latLean)}</td>${showP ? `<td>${F(p.powerW, 0)}</td><td>${F(p.workJ, 1)}</td>` : ''}</tr>`;
        }).join('');
        return `<table class="bio-table"><thead><tr><th>#</th><th>Hand</th><th>Pull s</th><th>Reset s</th><th>Path m</th><th>Depth m</th><th>Vert m</th><th>Ampl. m</th><th>v̄ m/s</th><th>v pk</th><th>Elbow°</th><th>Shoulder°</th><th>Rot°</th><th>Lat°</th>${showP ? '<th>P W</th><th>Work J</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`;
    }

    static glossary() {
        const g = [
            ['Head height', 'Nose y in the image (eyes/ears or shoulders if the nose is hidden), One-Euro filtered. Wall Balls reps are counted when it goes from your calibrated seated height to your calibrated standing height.'],
            ['Rise completeness', 'How close your head got to your calibrated standing height (100% = calibrated standing height).'],
            ['Sit depth', 'How low your head returned relative to your calibrated seated height (100% = seated height).'],
            ['Δh (hip rise)', 'Vertical range of the hip midpoint during the rise, in metres. Scale (m per pixel) comes from your measured shoulder and hip width at the start.'],
            ['Rise velocity', 'Mean = Δh / rise time. Peak = fastest upward hip speed (central difference over real frame times).'],
            ['Rise power', 'Estimated 0.9 × body mass × g × Δh / rise time (W, or W/kg without body weight). The 0.9 excludes shank and foot mass; the hip is used as a centre-of-mass proxy.'],
            ['Equation estimate', 'Sit-to-stand power equation adapted to the 30 s test (Alcazar et al., 2018): 0.9 × mass × g × (0.5 × height − chair height) / ((30 / reps) × 0.5). Needs body weight and height.'],
            ['Knee / hip ROM', '3D world-landmark angle range (hip-knee-ankle, shoulder-hip-knee) within each rep, left and right.'],
            ['Trunk forward lean', 'Largest 3D angle of the shoulder-mid to hip-mid line from vertical during the rise.'],
            ['Knee FPPA', 'Frontal plane projection angle: deviation of the knee from the hip-ankle line at peak knee bend. Positive = knee inward (valgus tendency).'],
            ['Trunk lateral lean', 'Largest tilt of the shoulder line from horizontal.'],
            ['Weight shift / sway', 'Weight shift: sideways drift of the hip midpoint versus the ankles during the rise. Sway: sideways range of the hip midpoint while standing.'],
            ['Smoothness', 'Number of upward-velocity peaks in a rise. 1 = one smooth push, more than 2 = hesitant.'],
            ['Fatigue index', '(mean of first 3 reps − mean of last 3 reps) / first 3 × 100. Needs at least 6 reps.'],
            ['Hand motion signal', 'Sled Pull: no calibration pose is needed. For each hand, four cues (upper-arm length, wrist depth, hand size, wrist drop) are rescaled over the last 2.5 s and blended into one 0 to 1 signal: 1 = pulled back, 0 = forward.'],
            ['Counted pull', 'Every time a hand moves back toward the body and then forward again, whatever the range of motion. Left and right hands each count, and both hands together count twice.'],
            ['Hand alternation (info)', 'Share of consecutive pulls made by opposite hands. Informational only: it never affects counting.'],
            ['Hand path / excursions', '3D wrist path length relative to the shoulder during a pull; depth = forward range; vertical = height range.'],
            ['Pull velocity', 'Path / pull time (mean) and fastest wrist speed relative to the shoulder (peak). With no real load, velocity is the power proxy.'],
            ['Elbow / shoulder ROM', '3D elbow angle range, and range of the angle at the shoulder between the trunk and the upper arm, during a pull.'],
            ['Trunk rotation', 'Range of the shoulder-line yaw (from world depth of left vs right shoulder). Large values suggest the trunk helped the pull.'],
            ['Symmetry index', '|L − R| / ((L + R) / 2) × 100. 0% = identical.'],
            ['Low confidence (ⓘ)', 'Shown when the landmarks used were poorly visible (visibility below 0.5) in more than 30% of that rep’s frames.']
        ];
        return `<details class="bio-details"><summary>Metric definitions &amp; limitations</summary><div class="glossary">
            <p class="bio-limit">All values are single-camera estimates. World-landmark depth is approximate and angles, distances and power can be off by a meaningful margin. This report is for fitness feedback, not clinical assessment.</p>
            <dl>${g.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></div></details>`;
    }

    // ---------- Charts ----------
    static _prep(canvas) {
        const dpr = window.devicePixelRatio || 1;
        const cw = canvas.clientWidth || 300, ch = canvas.clientHeight || 170;
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cw, ch);
        return { ctx, cw, ch };
    }

    static _empty(ctx, cw, ch, text = 'No data') {
        ctx.fillStyle = 'rgba(200,210,230,0.7)';
        ctx.font = '13px Rajdhani, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(text, cw / 2, ch / 2);
    }

    /** items: [{v, color, label}] */
    static bars(canvas, items, trend = true) {
        if (!canvas) return;
        const { ctx, cw, ch } = BiomechView._prep(canvas);
        const vals = items.map(i => i.v).filter(v => v !== null && isFinite(v));
        if (!vals.length) { BiomechView._empty(ctx, cw, ch); return; }
        const max = Math.max(...vals) * 1.15 || 1;
        const padL = 8, padR = 8, padT = 10, padB = 20, W = cw - padL - padR, H = ch - padT - padB;
        const n = items.length, slot = W / n, bw = Math.min(28, slot * 0.7);
        ctx.strokeStyle = 'rgba(0,229,255,0.25)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(padL, padT + H + 0.5); ctx.lineTo(padL + W, padT + H + 0.5); ctx.stroke();
        const pts = [];
        items.forEach((it, i) => {
            if (it.v === null || !isFinite(it.v)) return;
            const x = padL + slot * i + (slot - bw) / 2, h = it.v / max * H;
            ctx.fillStyle = it.color || '#00e5ff'; ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 8;
            ctx.fillRect(x, padT + H - h, bw, h); ctx.shadowBlur = 0;
            pts.push({ x: x + bw / 2, y: padT + H - h, i });
            ctx.fillStyle = 'rgba(200,210,230,0.85)'; ctx.font = '10px Rajdhani, sans-serif'; ctx.textAlign = 'center';
            if (n <= 24 || i % 2 === 0) ctx.fillText(String(it.label ?? i + 1), x + bw / 2, ch - 6);
        });
        if (trend && pts.length >= 3) {
            const m = pts.length;
            const sx = pts.reduce((s, p) => s + p.i, 0), sy = pts.reduce((s, p) => s + p.y, 0);
            const sxy = pts.reduce((s, p) => s + p.i * p.y, 0), sxx = pts.reduce((s, p) => s + p.i * p.i, 0);
            const den = m * sxx - sx * sx;
            if (den !== 0) {
                const b = (m * sxy - sx * sy) / den, a = (sy - b * sx) / m;
                ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
                ctx.beginPath(); ctx.moveTo(pts[0].x, a + b * pts[0].i); ctx.lineTo(pts[m - 1].x, a + b * pts[m - 1].i); ctx.stroke();
                ctx.setLineDash([]);
            }
        }
    }

    static wbPowerBars(canvas, sum, mass) {
        BiomechView.bars(canvas, sum.reps.map(r => ({ v: BiomechView.power(r.powerMean, mass).v, color: '#00e5ff', label: r.idx })), true);
    }

    static per10Bars(canvas, counts) {
        BiomechView.bars(canvas, counts.map((c, i) => ({ v: c, color: '#00e5ff', label: `${i * 10}–${i * 10 + 10}s` })), false);
    }

    static spPathBars(canvas, sum) {
        BiomechView.bars(canvas, sum.pulls.map(p => ({ v: p.path, color: p.arm === 'R' ? '#ff6b57' : '#00e5ff', label: p.idx })), true);
    }

    static spVelBars(canvas, sum) {
        BiomechView.bars(canvas, sum.pulls.map(p => ({ v: p.vMean, color: p.arm === 'R' ? '#ff6b57' : '#00e5ff', label: p.idx })), true);
    }

    /** Head height over time with SIT/STAND lines and rep markers. */
    static headTrace(canvas, sum) {
        if (!canvas) return;
        const { ctx, cw, ch } = BiomechView._prep(canvas);
        const tr = sum.trace;
        if (!tr || !tr.t.length || !sum.lines) { BiomechView._empty(ctx, cw, ch); return; }
        const padL = 30, padR = 8, padT = 10, padB = 20, W = cw - padL - padR, H = ch - padT - padB;
        const tMax = Math.max(30, tr.t[tr.t.length - 1]);
        const yMin = Math.min(...tr.head, sum.lines.standing) - 0.02, yMax = Math.max(...tr.head, sum.lines.seated) + 0.02;
        const X = (t) => padL + t / tMax * W, Y = (y) => padT + (y - yMin) / (yMax - yMin) * H;
        const hline = (y, color, label) => {
            ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
            ctx.beginPath(); ctx.moveTo(padL, Y(y)); ctx.lineTo(padL + W, Y(y)); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = color; ctx.font = '9px Orbitron, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(label, 2, Y(y) - 2);
        };
        hline(sum.lines.top, '#4cdf7c', 'STAND');
        hline(sum.lines.bottom, '#00e5ff', 'SIT');
        (sum.repMarks || []).forEach(t => {
            ctx.strokeStyle = 'rgba(76,223,124,0.5)'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(X(t), padT); ctx.lineTo(X(t), padT + H); ctx.stroke();
        });
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.shadowColor = '#00e5ff'; ctx.shadowBlur = 6;
        ctx.beginPath();
        tr.t.forEach((t, i) => { if (i === 0) ctx.moveTo(X(t), Y(tr.head[i])); else ctx.lineTo(X(t), Y(tr.head[i])); });
        ctx.stroke(); ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(200,210,230,0.85)'; ctx.font = '10px Rajdhani, sans-serif'; ctx.textAlign = 'center';
        for (let t = 0; t <= tMax; t += 10) ctx.fillText(`${t}s`, X(t), ch - 6);
    }

    /** L/R hand-position signal over time; counted pulls and rejects marked. */
    static handTimeline(canvas, sum) {
        if (!canvas) return;
        const { ctx, cw, ch } = BiomechView._prep(canvas);
        const tr = sum.trace;
        if (!tr || !tr.t.length) { BiomechView._empty(ctx, cw, ch); return; }
        const padL = 8, padR = 8, padT = 16, padB = 20, W = cw - padL - padR, H = ch - padT - padB;
        const tMax = Math.max(30, tr.t[tr.t.length - 1]);
        const X = (t) => padL + t / tMax * W, Y = (s) => padT + (1 - Math.min(1.1, Math.max(0, s)) / 1.1) * H;
        [[1 - CONFIG.sledPull.forwardThresh, 'rgba(76,223,124,0.6)'], [1 - CONFIG.sledPull.backThresh, 'rgba(255,255,255,0.35)']].forEach(([v, c]) => {
            ctx.strokeStyle = c; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
            ctx.beginPath(); ctx.moveTo(padL, Y(v)); ctx.lineTo(padL + W, Y(v)); ctx.stroke(); ctx.setLineDash([]);
        });
        const line = (arr, color) => {
            ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
            let started = false;
            tr.t.forEach((t, i) => {
                if (arr[i] === null) { started = false; return; }
                if (!started) { ctx.moveTo(X(t), Y(arr[i])); started = true; } else ctx.lineTo(X(t), Y(arr[i]));
            });
            ctx.stroke();
        };
        line(tr.sL, '#00e5ff');
        line(tr.sR, '#ff6b57');
        ctx.font = '700 12px sans-serif'; ctx.textAlign = 'center';
        sum.marks.pulls.forEach(p => { ctx.fillStyle = p.arm === 'L' ? '#00e5ff' : '#ff6b57'; ctx.fillText('✔', X(p.t), 11); });
        sum.marks.rejects.forEach(r => { ctx.fillStyle = '#ffb347'; ctx.fillText('✖', X(r.t), 11); });
        ctx.fillStyle = 'rgba(200,210,230,0.85)'; ctx.font = '10px Rajdhani, sans-serif';
        for (let t = 0; t <= tMax; t += 10) ctx.fillText(`${t}s`, X(t), ch - 6);
    }
}
