/**
 * Silver HYROX Home Challenge - Pose Engine (v1.1)
 *
 * - MediaPipe PoseLandmarker (VIDEO mode), 2 poses, locks onto ONE subject
 * - Overlay drawn in the same video-frame callback the pose was detected from
 * - Correct video <-> canvas coordinate mapping (contain / cover) via toScreen()
 * - One-Euro filtering of image + world landmarks
 * - WIDE camera option, positional check (PositionChecker), PoseUtils
 */

// ---------------------------------------------------------------------------
// One-Euro filter
// ---------------------------------------------------------------------------
class OneEuroFilter {
    constructor(minCutoff, beta, dCutoff) {
        this.minCutoff = minCutoff;
        this.beta = beta;
        this.dCutoff = dCutoff;
        this.reset();
    }

    reset() {
        this.xPrev = null;
        this.dxPrev = 0;
        this.tPrev = null;
    }

    static alpha(cutoff, dt) {
        const tau = 1 / (2 * Math.PI * cutoff);
        return 1 / (1 + tau / dt);
    }

    /** x: value, tMs: timestamp in ms */
    filter(x, tMs) {
        if (!isFinite(x)) return x;
        if (this.xPrev === null || (tMs - this.tPrev) > 500) {
            this.xPrev = x; this.dxPrev = 0; this.tPrev = tMs;
            return x;
        }
        const dt = Math.max((tMs - this.tPrev) / 1000, 0.001);
        const dx = (x - this.xPrev) / dt;
        const aD = OneEuroFilter.alpha(this.dCutoff, dt);
        const dxHat = aD * dx + (1 - aD) * this.dxPrev;
        const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
        const a = OneEuroFilter.alpha(cutoff, dt);
        const xHat = a * x + (1 - a) * this.xPrev;
        this.xPrev = xHat; this.dxPrev = dxHat; this.tPrev = tMs;
        return xHat;
    }
}

/** One filter per landmark per axis (x, y, z). */
class LandmarkSmoother {
    constructor() { this.bank = []; }
    reset() { this.bank = []; }

    /** sx, sy, sz: unit scales so filter parameters act on real-world-like units */
    apply(lms, tMs, sx, sy, sz) {
        const p = CONFIG.tracking.oneEuro;
        return lms.map((l, i) => {
            let f = this.bank[i];
            if (!f) {
                f = this.bank[i] = {
                    x: new OneEuroFilter(p.minCutoff, p.beta, p.dCutoff),
                    y: new OneEuroFilter(p.minCutoff, p.beta, p.dCutoff),
                    z: new OneEuroFilter(p.minCutoff, p.beta, p.dCutoff)
                };
            }
            return {
                x: f.x.filter(l.x * sx, tMs) / sx,
                y: f.y.filter(l.y * sy, tMs) / sy,
                z: f.z.filter((l.z || 0) * sz, tMs) / sz,
                visibility: l.visibility
            };
        });
    }
}

// ---------------------------------------------------------------------------
// Pose engine
// ---------------------------------------------------------------------------
class PoseEngine {
    constructor() {
        this.poseLandmarker = null;
        this.videoElement = null;
        this.canvasElement = null;
        this.canvasCtx = null;
        this.isRunning = false;
        this.onPoseCallback = null;
        this.dominantSide = null; // 'left' or 'right'

        this.fitMode = CONFIG.ui.defaultFitMode || 'contain';
        this.view = null;

        this.smoothImg = new LandmarkSmoother();
        this.smoothWorld = new LandmarkSmoother();
        this.landmarks = null;
        this.worldLandmarks = null;

        // Subject lock
        this.locked = false;
        this.lockedHip = null;
        this.lastHip = null;

        this.lastDetectionTime = performance.now();
        this.trackingLost = false;
        this.trackingLostTime = 0;

        // Drawing extras supplied by the app/stations
        this.highlight = null;       // { segments:[[a,b]], joints:[i] }
        this.overlayFn = null;       // (ctx, engine) => void

        this._lastVideoTime = -1;
        this._lastTs = 0;
        this._vfcId = null;
        this._rafId = null;
        this._resizeObserver = null;
        this._onResize = () => { this.syncCanvas(); this._redraw(); };
        this._orientHandler = () => this._onOrient();
        this.allowReopen = false;      // set by the app only while positioning
        this.streamInfo = null;        // { w, h, portrait, attempt, fallback }
        this._lastBase = null;
        this._lastPortrait = true;

        // Wide camera
        this.wide = { type: null, deviceId: null, zoomMin: null, zoomBase: null };
        this.wideOn = false;
        this.currentDeviceId = null;
    }

    // ----- Model -----
    async initialize() {
        const visionModule = await import(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs'
        );
        const { PoseLandmarker, FilesetResolver } = visionModule;
        const filesetResolver = await FilesetResolver.forVisionTasks(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm'
        );
        const variant = CONFIG.pose.modelVariant === 'full' ? 'full' : 'lite';
        this.poseLandmarker = await PoseLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
                modelAssetPath: CONFIG.pose.modelPaths[variant],
                delegate: 'GPU'
            },
            runningMode: 'VIDEO',
            numPoses: CONFIG.pose.numPoses,
            minPoseDetectionConfidence: CONFIG.pose.detectionConfidence,
            minPosePresenceConfidence: CONFIG.pose.presenceConfidence,
            minTrackingConfidence: CONFIG.pose.trackingConfidence
        });
        return true;
    }

    // ----- Fit mode & coordinate mapping -----
    /** Single source of truth: sets BOTH the CSS object-fit and the mapping mode. */
    setFitMode(mode) {
        this.fitMode = mode === 'cover' ? 'cover' : 'contain';
        if (this.videoElement) {
            this.videoElement.style.objectFit = this.fitMode;
            this.videoElement.style.objectPosition = '50% 50%';
        }
        this.syncCanvas();
        this._redraw();
    }

    syncCanvas() {
        if (!this.canvasElement || !this.videoElement) return;
        const wrap = this.canvasElement.parentElement;
        const dpr = window.devicePixelRatio || 1;
        const cw = wrap.clientWidth, ch = wrap.clientHeight;
        const W = Math.round(cw * dpr), H = Math.round(ch * dpr);
        if (this.canvasElement.width !== W || this.canvasElement.height !== H) {
            this.canvasElement.width = W;
            this.canvasElement.height = H;
        }
        this.canvasCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const vw = this.videoElement.videoWidth, vh = this.videoElement.videoHeight;
        if (!vw || !vh || !cw || !ch) return;
        const s = this.fitMode === 'contain' ? Math.min(cw / vw, ch / vh) : Math.max(cw / vw, ch / vh);
        this.view = { cw, ch, vw, vh, s, dx: (cw - vw * s) / 2, dy: (ch - vh * s) / 2 };
        PoseUtils.vw = vw;
        PoseUtils.vh = vh;
    }

    /** Normalised landmark/point -> CSS pixel position on the canvas. */
    toScreen(lm) {
        const v = this.view;
        return { x: v.dx + lm.x * v.vw * v.s, y: v.dy + lm.y * v.vh * v.s };
    }

    // ----- Camera -----
    async _openStream(videoConstraints) {
        if (this.videoElement.srcObject) {
            this.videoElement.srcObject.getTracks().forEach(t => t.stop());
        }
        const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
        this.videoElement.srcObject = stream;
        await new Promise(resolve => {
            const v = this.videoElement;
            const timer = setTimeout(resolve, 3000); // never hang on metadata
            const done = () => { clearTimeout(timer); resolve(); };
            if (v.readyState >= 1 && v.videoWidth) { done(); return; }
            v.onloadedmetadata = done;
        });
        try { await this.videoElement.play(); } catch (e) { /* autoplay policies; muted+playsinline normally OK */ }
        const track = stream.getVideoTracks()[0];
        const settings = track && track.getSettings ? track.getSettings() : {};
        this.currentDeviceId = settings.deviceId || null;
        return track;
    }

    /**
     * Negotiate the best stream for the screen orientation.
     * base: { facingMode:'environment' } or { deviceId:{exact} }.
     * Tries portrait (or landscape) constraint sets in order, accepts the first stream whose
     * orientation matches the screen, otherwise falls back to the tallest picture seen.
     */
    async _openBestStream(base) {
        this._lastBase = base;
        const portrait = window.innerHeight >= window.innerWidth;
        const P = [
            { width: { ideal: 720 }, height: { ideal: 1280 }, aspectRatio: { ideal: 9 / 16 } },
            { aspectRatio: { exact: 9 / 16 } },
            { width: { ideal: 1080 }, height: { ideal: 1920 } },
            { width: { ideal: 1280 }, height: { ideal: 720 } }, // some Android builds read w/h in sensor orientation
            { width: { ideal: 1440 }, height: { ideal: 1920 }, aspectRatio: { ideal: 3 / 4 } },
            { width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 } } // last resort: 4:3 is taller than 16:9
        ];
        const Lnd = [{ width: { ideal: 1280 }, height: { ideal: 720 } }, { width: { ideal: 1920 }, height: { ideal: 1440 } }];
        const sets = portrait ? P : Lnd;
        const t0 = performance.now();
        let best = null, bestRatio = -1, lastErr = null;
        for (let i = 0; i < sets.length; i++) {
            if (performance.now() - t0 > 5000) break;
            try {
                const track = await this._openStream({ ...base, ...sets[i] });
                const w = this.videoElement.videoWidth, h = this.videoElement.videoHeight;
                if (!w || !h) continue;
                const ok = portrait ? h > w : w >= h;
                if (ok) {
                    this.streamInfo = { w, h, portrait: h > w, attempt: i + 1, fallback: false };
                    return track;
                }
                if (h / w > bestRatio) { bestRatio = h / w; best = i; }
            } catch (e) { lastErr = e; /* OverconstrainedError / NotReadableError: try the next set */ }
        }
        if (best === null) throw lastErr || new Error('Camera unavailable');
        const track = await this._openStream({ ...base, ...sets[best] });
        const w = this.videoElement.videoWidth, h = this.videoElement.videoHeight;
        this.streamInfo = { w, h, portrait: h > w, attempt: best + 1, fallback: true };
        return track;
    }

    _onOrient() {
        const p = window.innerHeight >= window.innerWidth;
        if (p === this._lastPortrait) return;
        this._lastPortrait = p;
        if (!this.allowReopen || !this._lastBase) return; // only while positioning, never in CALIB / TEST
        clearTimeout(this._orTimer);
        this._orTimer = setTimeout(async () => {
            if (!this.allowReopen || !this.isRunning) return;
            try {
                await this._openBestStream(this._lastBase);
                this.smoothImg.reset(); this.smoothWorld.reset();
                this.syncCanvas();
            } catch (e) { console.warn('Stream re-open failed', e); }
        }, 500);
    }

    _baseConstraints() {
        return { width: { ideal: 720 }, height: { ideal: 1280 }, aspectRatio: { ideal: 9 / 16 } };
    }

    async startCamera(videoElement, canvasElement) {
        this.videoElement = videoElement;
        this.canvasElement = canvasElement;
        this.canvasCtx = canvasElement.getContext('2d');
        this.wideOn = false;

        this._lastPortrait = window.innerHeight >= window.innerWidth;
        const track = await this._openBestStream({ facingMode: 'environment' });
        this.setFitMode(this.fitMode);
        await this._detectWideOption(track);

        window.addEventListener('resize', this._onResize);
        window.addEventListener('orientationchange', this._onResize);
        window.addEventListener('resize', this._orientHandler);
        window.addEventListener('orientationchange', this._orientHandler);
        if (window.ResizeObserver) {
            this._resizeObserver = new ResizeObserver(this._onResize);
            this._resizeObserver.observe(this.canvasElement.parentElement);
        }
        this.videoElement.addEventListener('loadedmetadata', this._onResize);
        this.videoElement.addEventListener('resize', this._onResize);

        this.syncCanvas();
        this.isRunning = true;
        this._lastVideoTime = -1;
        this._schedule();
    }

    async _detectWideOption(track) {
        this.wide = { type: null, deviceId: null, zoomMin: null, zoomBase: null };
        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const cam = devices.find(d => d.kind === 'videoinput' &&
                /ultra\s?wide|0\.5|wide angle/i.test(d.label || ''));
            if (cam && cam.deviceId && cam.deviceId !== this.currentDeviceId) {
                this.wide = { type: 'device', deviceId: cam.deviceId, zoomMin: null, zoomBase: null };
                return;
            }
        } catch (e) { /* ignore */ }
        try {
            const caps = track && track.getCapabilities ? track.getCapabilities() : null;
            const st = track && track.getSettings ? track.getSettings() : {};
            if (caps && caps.zoom && typeof caps.zoom.min === 'number') {
                const base = typeof st.zoom === 'number' ? st.zoom : caps.zoom.min;
                // Only offer WIDE if zooming out is actually possible
                if (caps.zoom.min < base - 0.01) {
                    this.wide = { type: 'zoom', deviceId: null, zoomMin: caps.zoom.min, zoomBase: base };
                }
            }
        } catch (e) { /* ignore */ }
    }

    hasWideOption() { return !!this.wide.type; }

    /** Toggle WIDE. Returns the new on/off state. */
    async toggleWide() {
        if (!this.wide.type) return false;
        const target = !this.wideOn;
        this.smoothImg.reset(); this.smoothWorld.reset();
        if (this.wide.type === 'device') {
            const vc = target
                ? { deviceId: { exact: this.wide.deviceId } }
                : { facingMode: 'environment' };
            await this._openBestStream(vc);
        } else {
            const track = this.videoElement.srcObject.getVideoTracks()[0];
            await track.applyConstraints({ advanced: [{ zoom: target ? this.wide.zoomMin : this.wide.zoomBase }] });
        }
        this.wideOn = target;
        this.syncCanvas();
        return target;
    }

    stopCamera() {
        this.isRunning = false;
        if (this._vfcId !== null && this.videoElement && this.videoElement.cancelVideoFrameCallback) {
            try { this.videoElement.cancelVideoFrameCallback(this._vfcId); } catch (e) { /* ignore */ }
        }
        if (this._rafId) cancelAnimationFrame(this._rafId);
        this._vfcId = null; this._rafId = null;
        window.removeEventListener('resize', this._onResize);
        window.removeEventListener('orientationchange', this._onResize);
        window.removeEventListener('resize', this._orientHandler);
        window.removeEventListener('orientationchange', this._orientHandler);
        clearTimeout(this._orTimer);
        this.allowReopen = false;
        if (this._resizeObserver) { this._resizeObserver.disconnect(); this._resizeObserver = null; }
        if (this.videoElement) {
            this.videoElement.removeEventListener('loadedmetadata', this._onResize);
            this.videoElement.removeEventListener('resize', this._onResize);
            if (this.videoElement.srcObject) {
                this.videoElement.srcObject.getTracks().forEach(track => track.stop());
                this.videoElement.srcObject = null;
            }
        }
        this.landmarks = null;
        this.worldLandmarks = null;
        this.highlight = null;
        this.overlayFn = null;
        this.onPoseCallback = null;
        this.resetSideDetection();
    }

    // ----- Frame loop (draw on the exact frame that was detected) -----
    _schedule() {
        if (!this.isRunning || !this.videoElement) return;
        const v = this.videoElement;
        if (typeof v.requestVideoFrameCallback === 'function') {
            this._vfcId = v.requestVideoFrameCallback((now, meta) => this._onFrame(now, meta));
        } else {
            this._rafId = requestAnimationFrame(now => this._onFrame(now, null));
        }
    }

    _onFrame() {
        if (!this.isRunning) return;
        try { this._process(); } catch (e) { console.error('Frame error', e); }
        this._schedule();
    }

    _process() {
        const v = this.videoElement;
        if (!this.poseLandmarker || !v || v.readyState < 2 || !v.videoWidth) return;
        this.syncCanvas();
        if (!this.view) return;

        // Skip detection if this is the same video frame as last time
        if (v.currentTime === this._lastVideoTime) { this._redraw(); return; }
        this._lastVideoTime = v.currentTime;

        const t = performance.now();
        const ts = Math.max(t, this._lastTs + 1); // MediaPipe needs strictly increasing timestamps
        this._lastTs = ts;

        let result = null;
        try { result = this.poseLandmarker.detectForVideo(v, ts); } catch (e) { console.warn('detect failed', e); }

        const idx = this._pickPose(result);
        if (idx >= 0) {
            const raw = result.landmarks[idx];
            const rawWorld = (result.worldLandmarks && result.worldLandmarks[idx]) || null;
            const vw = this.view.vw, vh = this.view.vh;

            this.lastHip = this._hipMid(raw);
            if (this.locked) this.lockedHip = this.lastHip;
            this.lastDetectionTime = t;
            this.trackingLost = false;
            this.trackingLostTime = 0;

            if (!this.locked) this._updateDominantSide(raw);

            this.landmarks = this.smoothImg.apply(raw, t, vw, vh, vw);
            this.worldLandmarks = rawWorld ? this.smoothWorld.apply(rawWorld, t, 1000, 1000, 1000) : null;

            this._draw(this.landmarks, 1.0);
            if (this.onPoseCallback) this.onPoseCallback(this.landmarks, this.dominantSide, this.worldLandmarks, t);
        } else {
            const lostFor = t - this.lastDetectionTime;
            this.trackingLostTime = lostFor;
            if (lostFor > CONFIG.tracking.lostWarningMs) this.trackingLost = true;
            if (lostFor > CONFIG.tracking.lostCriticalMs) {
                this.smoothImg.reset(); this.smoothWorld.reset();
            }
            this._draw(this.landmarks, 0.3);
            if (this.onPoseCallback) this.onPoseCallback(null, this.dominantSide, null, t);
        }
    }

    _redraw() {
        if (!this.view || !this.canvasCtx) return;
        this._draw(this.landmarks, this.trackingLost ? 0.3 : 1.0);
    }

    // ----- Subject selection / lock -----
    _hipMid(lms) {
        const a = lms[23], b = lms[24];
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }

    _bboxScore(lms) {
        const ids = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
        let minX = 9, minY = 9, maxX = -9, maxY = -9, n = 0;
        for (const i of ids) {
            const l = lms[i];
            if (l && l.visibility > 0.5) {
                n++;
                if (l.x < minX) minX = l.x; if (l.x > maxX) maxX = l.x;
                if (l.y < minY) minY = l.y; if (l.y > maxY) maxY = l.y;
            }
        }
        if (n < 3) return 0;
        const area = (maxX - minX) * (maxY - minY);
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        const dist = Math.hypot(cx - 0.5, cy - 0.5);
        return area / (1 + 4 * dist);
    }

    _pickPose(result) {
        if (!result || !result.landmarks || result.landmarks.length === 0) return -1;
        const poses = result.landmarks;
        if (this.locked && this.lockedHip) {
            let best = -1, bestD = CONFIG.tracking.lockMaxJump;
            poses.forEach((p, i) => {
                const h = this._hipMid(p);
                const d = Math.hypot(h.x - this.lockedHip.x, h.y - this.lockedHip.y);
                if (d < bestD) { bestD = d; best = i; }
            });
            return best;
        }
        let best = 0, bestS = -1;
        poses.forEach((p, i) => {
            const s = this._bboxScore(p);
            if (s > bestS) { bestS = s; best = i; }
        });
        return best;
    }

    /** Lock onto the person currently selected (largest, closest to centre). */
    lockSubject() {
        this.locked = true;
        this.lockedHip = this.lastHip ? { ...this.lastHip } : null;
    }

    unlockSubject() {
        this.locked = false;
        this.lockedHip = null;
    }

    // ----- Side detection -----
    _sideVisibility(landmarks, prefix) {
        const L = CONFIG.landmarks;
        const keys = ['SHOULDER', 'HIP', 'KNEE', 'ANKLE', 'ELBOW', 'WRIST'];
        return keys.reduce((s, k) => s + (landmarks[L[`${prefix}_${k}`]]?.visibility || 0), 0) / keys.length;
    }

    _updateDominantSide(landmarks) {
        const l = this._sideVisibility(landmarks, 'LEFT');
        const r = this._sideVisibility(landmarks, 'RIGHT');
        if (!this.dominantSide) { this.dominantSide = l >= r ? 'left' : 'right'; return; }
        // Hysteresis so the chosen side doesn't flicker
        if (this.dominantSide === 'left' && r > l + 0.1) this.dominantSide = 'right';
        else if (this.dominantSide === 'right' && l > r + 0.1) this.dominantSide = 'left';
    }

    determineDominantSide(landmarks) {
        const l = this._sideVisibility(landmarks, 'LEFT');
        const r = this._sideVisibility(landmarks, 'RIGHT');
        return l >= r ? 'left' : 'right';
    }

    // ----- Drawing (everything goes through toScreen) -----
    _draw(landmarks, opacity) {
        const ctx = this.canvasCtx;
        const v = this.view;
        if (!ctx || !v) return;
        ctx.clearRect(0, 0, v.cw, v.ch);

        if (landmarks) this._drawSkeleton(ctx, landmarks, opacity);
        if (this.overlayFn) {
            try { this.overlayFn(ctx, this); } catch (e) { console.warn('overlay error', e); }
        }
    }

    _drawSkeleton(ctx, landmarks, opacity) {
        const v = this.view;
        const minVis = CONFIG.tracking.drawMinVisibility;
        const lw = Math.min(6, Math.max(3, 8 * v.s));
        const jr = Math.min(7, Math.max(4, 8 * v.s * 0.8));
        const ok = (i) => landmarks[i] && landmarks[i].visibility > minVis;

        ctx.save();
        ctx.globalAlpha = opacity;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const connections = [
            [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
            [11, 23], [12, 24], [23, 24],
            [23, 25], [25, 27], [24, 26], [26, 28]
        ];

        ctx.strokeStyle = '#00e5ff';
        ctx.lineWidth = lw;
        ctx.shadowColor = '#00e5ff';
        ctx.shadowBlur = 12;
        for (const [a, b] of connections) {
            if (ok(a) && ok(b)) {
                const pa = this.toScreen(landmarks[a]), pb = this.toScreen(landmarks[b]);
                ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
            }
        }
        // neck line
        if (ok(0) && (ok(11) || ok(12))) {
            const sh = ok(11) && ok(12)
                ? { x: (landmarks[11].x + landmarks[12].x) / 2, y: (landmarks[11].y + landmarks[12].y) / 2 }
                : landmarks[ok(11) ? 11 : 12];
            const pn = this.toScreen(landmarks[0]), ps = this.toScreen(sh);
            ctx.beginPath(); ctx.moveTo(pn.x, pn.y); ctx.lineTo(ps.x, ps.y); ctx.stroke();
        }

        // Highlighted (green) segments/joints from the active station
        if (this.highlight) {
            ctx.strokeStyle = '#4cdf7c';
            ctx.shadowColor = '#4cdf7c';
            ctx.shadowBlur = 16;
            ctx.lineWidth = lw + 1.5;
            for (const [a, b] of (this.highlight.segments || [])) {
                if (ok(a) && ok(b)) {
                    const pa = this.toScreen(landmarks[a]), pb = this.toScreen(landmarks[b]);
                    ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
                }
            }
        }

        // Joints
        ctx.shadowBlur = 0;
        const hl = new Set((this.highlight && this.highlight.joints) || []);
        const drawn = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
        for (const i of drawn) {
            if (!ok(i)) continue;
            const p = this.toScreen(landmarks[i]);
            ctx.beginPath();
            ctx.arc(p.x, p.y, jr, 0, 2 * Math.PI);
            ctx.fillStyle = hl.has(i) ? '#4cdf7c' : '#ff6b57';
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#ffffff';
            ctx.stroke();
        }
        ctx.restore();
    }

    /** Helper for overlays: dashed rectangle in normalised frame coordinates. */
    drawDashedBox(ctx, box, color = 'rgba(0,229,255,0.45)') {
        const a = this.toScreen({ x: box.x0, y: box.y0 });
        const b = this.toScreen({ x: box.x1, y: box.y1 });
        ctx.save();
        ctx.setLineDash([10, 8]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = color;
        ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
        ctx.restore();
    }

    /** Helper for overlays: dashed horizontal line at normalised y. */
    drawDashedHLine(ctx, yNorm, color = '#4cdf7c', x0 = 0.05, x1 = 0.95) {
        const a = this.toScreen({ x: x0, y: yNorm });
        const b = this.toScreen({ x: x1, y: yNorm });
        ctx.save();
        ctx.setLineDash([12, 8]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.restore();
    }

    // ----- Landmark helpers -----
    getSideLandmarks(landmarks, side) {
        if (!landmarks) return null;
        const L = CONFIG.landmarks;
        const prefix = (side || this.dominantSide || 'left') === 'left' ? 'LEFT' : 'RIGHT';
        return {
            nose: landmarks[L.NOSE],
            shoulder: landmarks[L[`${prefix}_SHOULDER`]],
            elbow: landmarks[L[`${prefix}_ELBOW`]],
            wrist: landmarks[L[`${prefix}_WRIST`]],
            hip: landmarks[L[`${prefix}_HIP`]],
            knee: landmarks[L[`${prefix}_KNEE`]],
            ankle: landmarks[L[`${prefix}_ANKLE`]]
        };
    }

    getOppositeSideLandmarks(landmarks) {
        const other = (this.dominantSide || 'left') === 'left' ? 'right' : 'left';
        return this.getSideLandmarks(landmarks, other);
    }

    onPose(callback) {
        this.onPoseCallback = callback;
    }

    resetSideDetection() {
        this.dominantSide = null;
        this.smoothImg.reset();
        this.smoothWorld.reset();
        this.unlockSubject();
        this.lastHip = null;
        this.trackingLost = false;
        this.lastDetectionTime = performance.now();
    }
}

// ---------------------------------------------------------------------------
// Positional check (lenient; runs before START)
// ---------------------------------------------------------------------------
class PositionChecker {
    /** stationKey: 'wallBalls' | 'sledPull'. Front-facing: uses BOTH sides of the body. */
    constructor(stationKey) {
        this.key = stationKey;
        this.cfg = CONFIG.positioning;
        this.reset();
    }

    reset() {
        this.samples = [];
        this.startT = performance.now();
        this.lastReadyT = this.startT;
        this.ready = false;
        this.result = null;
    }

    getBox() { return this.cfg[this.key].box; }

    /** opts.landscapeTip: true when the camera only provides a landscape picture on a portrait screen. */
    evaluate(lm, t, opts = {}) {
        const c = this.cfg[this.key];
        const minVis = this.cfg.minVisibility;
        const isWB = this.key === 'wallBalls';
        const items = [];
        const add = (id, label, ok, block, msg) => items.push({ id, label, ok: !!ok, block, msg });

        if (!lm) {
            add('person', 'Person detected', false, true, 'Step into view');
        } else {
            add('person', 'Person detected', true, true, '');
            const vis = (i) => lm[i] && lm[i].visibility > minVis;
            const nose = lm[0];
            // Sled Pull: both shoulders, elbows and wrists (hips optional)
            const req = isWB ? [0, 11, 12, 23, 24, 25, 26] : [11, 12, 13, 14, 15, 16];
            add('landmarks', 'Key body parts visible', req.every(vis), true,
                isWB ? 'Show head, shoulders, hips and knees' : 'Show shoulders, elbows and hands');

            const hipsVis = vis(23) && vis(24);
            const hipMid = hipsVis
                ? { x: (lm[23].x + lm[24].x) / 2, y: (lm[23].y + lm[24].y) / 2 }
                : { x: (lm[11].x + lm[12].x) / 2, y: (lm[11].y + lm[12].y) / 2 + 0.2 };
            const shMid = { x: (lm[11].x + lm[12].x) / 2, y: (lm[11].y + lm[12].y) / 2 };

            // Body size
            if (isWB) {
                let lowest = null;
                const ank = [27, 28].filter(vis), kn = [25, 26].filter(vis);
                if (ank.length) lowest = Math.max(...ank.map(i => lm[i].y));
                else if (kn.length) lowest = Math.max(...kn.map(i => lm[i].y));
                const frac = lowest === null ? 0 : lowest - nose.y;
                add('size', 'Distance OK', lowest !== null && frac >= c.sizeMin && frac <= c.sizeMax, true,
                    frac > c.sizeMax ? 'Move back' : 'Move closer');
            } else {
                add('size', 'Distance OK', hipMid.y - nose.y >= c.noseHipMin, true, 'Move closer');
            }

            // Headroom
            add('headroom', 'Space above head', nose.y >= c.headroomMin, true,
                isWB ? 'Step back or tilt camera down — your head must stay in view when you stand'
                    : 'Tilt camera down or step back — keep your head in view');

            // Centred
            add('centre', 'Chair centred', hipMid.x >= c.hipXMin && hipMid.x <= c.hipXMax, true, 'Centre the chair');

            // Facing camera (warn only)
            const torsoPx = PoseUtils.distancePx(shMid, hipMid) || 1;
            const shoulderPx = PoseUtils.distancePx(lm[11], lm[12]) || 0;
            add('facing', 'Facing the camera', shoulderPx / torsoPx >= c.facingMin, false, 'Turn to face the camera');

            // Portrait picture (warn only)
            if (opts.landscapeTip) {
                add('stream', 'Portrait picture', false, false,
                    'Your camera only provides a landscape picture — step back a little, tap WIDE, or turn the phone sideways.');
            }

            // Lighting (warn only)
            const meanVis = req.reduce((s, i) => s + (lm[i].visibility || 0), 0) / req.length;
            add('light', 'Lighting OK', meanVis >= c.lightingMin, false, 'Improve lighting');
        }

        const blockOk = items.filter(i => i.block).every(i => i.ok);
        this.samples.push({ t, ok: blockOk });
        const cut = t - this.cfg.windowMs;
        while (this.samples.length && this.samples[0].t < cut) this.samples.shift();
        const span = this.samples.length ? t - this.samples[0].t : 0;
        const frac = this.samples.filter(s => s.ok).length / (this.samples.length || 1);
        if (!this.ready) {
            if (span >= this.cfg.minWindowSpanMs && frac >= this.cfg.passFraction) this.ready = true;
        } else if (frac < 0.4) {
            this.ready = false; // hysteresis
        }
        if (this.ready) this.lastReadyT = t;

        const firstBlock = items.find(i => i.block && !i.ok);
        const firstWarn = items.find(i => !i.block && !i.ok);
        let message = 'READY';
        if (firstBlock) message = firstBlock.msg;
        else if (!this.ready) message = 'Hold still…';
        else if (firstWarn) message = firstWarn.msg;

        this.result = {
            items, ready: this.ready, message,
            showStartAnyway: !this.ready && (t - this.lastReadyT) >= this.cfg.startAnywayMs,
            passFraction: frac
        };
        return this.result;
    }
}

// ---------------------------------------------------------------------------
// Utility functions for geometry (pixel-space aware)
// ---------------------------------------------------------------------------
class PoseUtils {
    /** Normalised -> pixel space (so the 9:16 aspect ratio doesn't distort lengths/angles). */
    static toPx(lm) {
        if (!lm) return null;
        return { x: lm.x * PoseUtils.vw, y: lm.y * PoseUtils.vh };
    }

    /** Angle at B (degrees) for 2D points in whatever space they are given. */
    static calculateAngle(a, b, c) {
        if (!a || !b || !c) return null;
        const radians = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x);
        let angle = Math.abs(radians * 180 / Math.PI);
        if (angle > 180) angle = 360 - angle;
        return angle;
    }

    /** Angle at B for normalised landmarks, computed in pixel space. */
    static anglePx(a, b, c) {
        return PoseUtils.calculateAngle(PoseUtils.toPx(a), PoseUtils.toPx(b), PoseUtils.toPx(c));
    }

    /** Angle at B (degrees) for 3D points (world landmarks, metres). */
    static calculateAngle3D(a, b, c) {
        if (!a || !b || !c) return null;
        const v1 = { x: a.x - b.x, y: a.y - b.y, z: (a.z || 0) - (b.z || 0) };
        const v2 = { x: c.x - b.x, y: c.y - b.y, z: (c.z || 0) - (b.z || 0) };
        const dot = v1.x * v2.x + v1.y * v2.y + v1.z * v2.z;
        const m = Math.hypot(v1.x, v1.y, v1.z) * Math.hypot(v2.x, v2.y, v2.z);
        if (m === 0) return null;
        return Math.acos(Math.max(-1, Math.min(1, dot / m))) * 180 / Math.PI;
    }

    static distance(a, b) {
        if (!a || !b) return null;
        return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
    }

    /** Distance between two normalised landmarks in pixel space. */
    static distancePx(a, b) {
        if (!a || !b) return null;
        return PoseUtils.distance(PoseUtils.toPx(a), PoseUtils.toPx(b));
    }

    static distance3D(a, b) {
        if (!a || !b) return null;
        return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
    }

    static torsoLength(shoulder, hip) {
        return PoseUtils.distance(shoulder, hip);
    }

    /** Angle of a line from vertical (0 = perfectly vertical), in the space of the given points. */
    static angleFromVertical(top, bottom) {
        if (!top || !bottom) return null;
        const dx = bottom.x - top.x;
        const dy = bottom.y - top.y;
        return Math.abs(Math.atan2(dx, dy) * 180 / Math.PI);
    }

    static horizontalDistance(a, b) {
        if (!a || !b) return null;
        return Math.abs(a.x - b.x);
    }

    static verticalDistance(a, b) {
        if (!a || !b) return null;
        return a.y - b.y;
    }
}
PoseUtils.vw = 720;
PoseUtils.vh = 1280;
