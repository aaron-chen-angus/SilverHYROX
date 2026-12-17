/**
 * Silver HYROX Home Challenge - Main Application Controller (v1.1)
 *
 * Key design: once the camera starts, the video element persists in the DOM
 * through positioning -> calibration -> countdown -> testing. No re-rendering video.
 *
 * Station naming (frozen state keys kept for the data contract):
 *   'sitToStand' = Station 1 "Wall Balls"   (sit-to-stand.js)
 *   'seatedRow'  = Station 2 "Sled Pull"    (seated-row.js)
 */

const ICON_ATTR = 'class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICONS = {
    warn: `<svg ${ICON_ATTR}><path d="M12 3 2 21h20L12 3z"/><path d="M12 10v5M12 18.2v.3"/></svg>`,
    check: `<svg ${ICON_ATTR}><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
    cross: `<svg ${ICON_ATTR}><path d="M6 6l12 12M18 6L6 18"/></svg>`,
    volOn: `<svg ${ICON_ATTR}><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>`,
    volOff: `<svg ${ICON_ATTR}><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9l5 6M21 9l-5 6"/></svg>`,
    trophy: `<svg ${ICON_ATTR}><path d="M8 4h8v5a4 4 0 0 1-8 0V4z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M9 20h6M10 17h4"/></svg>`,
    chevDown: `<svg ${ICON_ATTR}><path d="M6 9l6 6 6-6"/></svg>`,
    chevUp: `<svg ${ICON_ATTR}><path d="M6 15l6-6 6 6"/></svg>`
};

const STATIONS = {
    sitToStand: { cfgKey: 'wallBalls', name: 'Wall Balls', number: '01', icon: 'assets/icons/wallballs.svg' },
    seatedRow: { cfgKey: 'sledPull', name: 'Sled Pull', number: '02', icon: 'assets/icons/sledpull.svg' }
};

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

class App {
    constructor() {
        this.state = 'HOME';
        this.participant = { nickname: '', gender: '', age: '' };
        this.bodyMassKg = null; // optional, in-memory only (never saved)
        this.currentStation = null;

        this.poseEngine = new PoseEngine();
        this.sitToStand = new SitToStandStation();
        this.seatedRow = new SeatedRowStation();
        this.results = new ResultsManager();

        this.sitToStandCompleted = false;
        this.seatedRowCompleted = false;
        this.sitToStandResults = null;
        this.seatedRowResults = null;
        this.bioSitToStand = null; // biomech summaries (UI + own localStorage key only)
        this.bioSeatedRow = null;

        this.countdownTimer = null;
        this.testTimer = null;
        this.soundEnabled = true;
        this.debugMode = false;
        this.audioCtx = null;
        this.phase = 'IDLE';
        this.posChecker = null;
        this._posSig = '';

        this.container = document.getElementById('app');
        this.init();
    }

    init() {
        const settings = this.results.getSettings();
        this.soundEnabled = settings.soundEnabled !== false;
        if (window.location.hash === '#debug') this.debugMode = true;
        this.render();
    }

    setState(newState) {
        this.state = newState;
        this.render();
    }

    render() {
        window.onresize = null;
        document.body.classList.toggle('is-live', false);
        switch (this.state) {
            case 'HOME': this.renderHome(); break;
            case 'PARTICIPANT_DETAILS': this.renderParticipantDetails(); break;
            case 'SAFETY': this.renderSafety(); break;
            case 'CHALLENGE_DASHBOARD': this.renderDashboard(); break;
            case 'INSTRUCTIONS': this.renderInstructions(); break;
            case 'STATION_RESULTS': this.renderStationResults(); break;
            case 'FINAL_RESULTS': this.renderFinalResults(); break;
            case 'HISTORY': this.renderHistory(); break;
            default: this.renderHome();
        }
        window.scrollTo(0, 0);
    }

    // ========== SHARED UI ==========
    getStation(key = this.currentStation) { return key === 'sitToStand' ? this.sitToStand : this.seatedRow; }

    footerHTML() {
        return `<footer class="app-footer"><p>An independent senior fitness challenge. Not affiliated with HYROX.</p><p class="app-version">v${esc(CONFIG.app.version)}</p></footer>`;
    }

    stepperHTML() {
        const labels = ['DETAILS', 'SAFETY', 'WALL BALLS', 'SLED PULL', 'RESULTS'];
        let active = 0;
        switch (this.state) {
            case 'PARTICIPANT_DETAILS': active = 0; break;
            case 'SAFETY': active = 1; break;
            case 'CHALLENGE_DASHBOARD':
                active = !this.sitToStandCompleted ? 2 : (!this.seatedRowCompleted ? 3 : 4); break;
            case 'INSTRUCTIONS':
            case 'STATION_RESULTS': active = this.currentStation === 'seatedRow' ? 3 : 2; break;
            case 'FINAL_RESULTS': active = 4; break;
        }
        const done = (i) => i < active || (i === 2 && this.sitToStandCompleted) || (i === 3 && this.seatedRowCompleted);
        return `<ol class="stepper" aria-label="Progress">${labels.map((l, i) =>
            `<li class="${i === active ? 'active' : ''} ${done(i) && i !== active ? 'done' : ''}"><span class="dot">${done(i) && i !== active ? ICONS.check : i + 1}</span><span class="lbl">${l}</span></li>`).join('')}</ol>`;
    }

    /** TRON modal replacing alert()/confirm(). Resolves with the clicked button's value. */
    modal({ title, message, buttons }) {
        return new Promise(resolve => {
            const root = document.createElement('div');
            root.className = 'modal-backdrop';
            root.setAttribute('role', 'dialog');
            root.setAttribute('aria-modal', 'true');
            root.innerHTML = `<div class="modal"><h3>${esc(title)}</h3><p>${esc(message)}</p>
                <div class="modal-actions">${buttons.map((b, i) => `<button class="btn ${b.cls || 'btn-secondary'}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div></div>`;
            const cancelBtn = buttons.find(b => b.cancel);
            const close = (v) => { document.removeEventListener('keydown', onKey); root.remove(); resolve(v); };
            const onKey = (e) => { if (e.key === 'Escape') close(cancelBtn ? cancelBtn.value : buttons[0].value); };
            root.querySelectorAll('button').forEach(btn => { btn.onclick = () => close(buttons[+btn.dataset.i].value); });
            document.addEventListener('keydown', onKey);
            document.body.appendChild(root);
            const primary = root.querySelector('.btn-primary, .btn-danger') || root.querySelector('button');
            if (primary) primary.focus();
        });
    }

    alertModal(title, message) {
        return this.modal({ title, message, buttons: [{ label: 'OK', value: true, cls: 'btn-primary' }] });
    }

    confirmModal(title, message, okLabel = 'Confirm', danger = false) {
        return this.modal({
            title, message,
            buttons: [
                { label: 'Cancel', value: false, cls: 'btn-secondary', cancel: true },
                { label: okLabel, value: true, cls: danger ? 'btn-danger' : 'btn-primary' }
            ]
        });
    }

    // ========== HOME ==========
    renderHome() {
        this.container.innerHTML = `
            <div class="screen home-screen">
                <div class="hero">
                    <div class="logo-area">
                        <h1 class="app-title" id="logoTitle">SILVER HYROX</h1>
                        <h2 class="app-subtitle">HOME CHALLENGE</h2>
                    </div>
                    <p class="tagline">Two stations. Sixty seconds. Wall Balls + Sled Pull.</p>
                </div>
                <div class="station-preview-cards">
                    <div class="preview-card"><img class="station-icon" src="${STATIONS.sitToStand.icon}" alt="" width="72" height="72"><h3>Wall Balls</h3><p>30 seconds</p></div>
                    <div class="preview-card"><img class="station-icon" src="${STATIONS.seatedRow.icon}" alt="" width="72" height="72"><h3>Sled Pull</h3><p>30 seconds</p></div>
                </div>
                <button class="btn btn-primary btn-large" id="btnStart">START CHALLENGE</button>
                <div class="home-links">
                    <button class="btn btn-link" id="btnHistory">View History</button>
                </div>
                <div class="disclaimer"><p>This application is intended for fitness, wellness and educational use and is not a medical diagnostic tool. Participants should only perform activities appropriate for their abilities and health status.</p></div>
                <div class="privacy-note"><p><strong>Camera Privacy:</strong> Pose analysis is performed locally on your device. Video is not recorded or uploaded.</p></div>
                ${this.footerHTML()}
            </div>`;
        document.getElementById('btnStart').onclick = () => this.setState('PARTICIPANT_DETAILS');
        document.getElementById('btnHistory').onclick = () => this.setState('HISTORY');
        let clicks = 0;
        document.getElementById('logoTitle').onclick = () => {
            clicks++;
            if (clicks >= 3) {
                this.debugMode = !this.debugMode;
                this.alertModal('Debug mode', `Debug: ${this.debugMode ? 'ON' : 'OFF'}`);
                clicks = 0;
            }
            setTimeout(() => { clicks = 0; }, 1000);
        };
    }

    // ========== PARTICIPANT DETAILS ==========
    renderParticipantDetails() {
        const p = this.participant;
        this.container.innerHTML = `
            <div class="screen details-screen">
                ${this.stepperHTML()}
                <h2>Participant Details</h2>
                <form id="detailsForm" class="form" novalidate>
                    <div class="form-group"><label for="nickname">Name / Nickname</label><input type="text" id="nickname" placeholder="Enter name" value="${esc(p.nickname)}" required></div>
                    <div class="form-group"><label for="gender">Gender</label><select id="gender"><option value="">Select...</option><option value="male" ${p.gender === 'male' ? 'selected' : ''}>Male</option><option value="female" ${p.gender === 'female' ? 'selected' : ''}>Female</option><option value="other" ${p.gender === 'other' ? 'selected' : ''}>Other</option><option value="prefer_not_to_say" ${p.gender === 'prefer_not_to_say' ? 'selected' : ''}>Prefer not to say</option></select></div>
                    <div class="form-group"><label for="age">Age</label><input type="number" id="age" inputmode="numeric" placeholder="Age" min="1" max="120" value="${esc(p.age)}"></div>
                    <div class="form-group"><label for="bodyMass">Body weight (kg) <span class="optional">optional</span></label><input type="number" id="bodyMass" inputmode="decimal" placeholder="e.g. 65" min="20" max="250" step="0.1" value="${this.bodyMassKg ?? ''}"><p class="field-hint">Only used on this device to show power in watts. It is not saved or sent anywhere. Leave blank to see W/kg.</p></div>
                    <div class="form-actions"><button type="submit" class="btn btn-primary">CONTINUE</button><button type="button" class="btn btn-secondary" id="btnBack">Back</button></div>
                </form>
            </div>`;
        document.getElementById('btnBack').onclick = () => this.setState('HOME');
        document.getElementById('detailsForm').onsubmit = async (e) => {
            e.preventDefault();
            const nickname = document.getElementById('nickname').value.trim();
            const gender = document.getElementById('gender').value;
            const age = document.getElementById('age').value;
            const mass = document.getElementById('bodyMass').value;
            if (!nickname) { await this.alertModal('Missing name', 'Please enter a name or nickname.'); return; }
            if (age && (parseInt(age) < 1 || parseInt(age) > 120)) { await this.alertModal('Invalid age', 'Please enter a valid age.'); return; }
            if (mass && (parseFloat(mass) < 20 || parseFloat(mass) > 250)) { await this.alertModal('Invalid weight', 'Please enter a body weight between 20 and 250 kg, or leave it blank.'); return; }
            this.participant = { nickname, gender, age: age ? parseInt(age) : '' };
            this.bodyMassKg = mass ? parseFloat(mass) : null;
            this.setState('SAFETY');
        };
    }

    // ========== SAFETY ==========
    renderSafety() {
        const items = [
            'Use a stable chair with a backrest and no armrests.',
            'Place the chair on a stable, non-slip surface.',
            'Ensure sufficient space around the participant, including overhead for Wall Balls.',
            'Keep the camera operator clear of the exercise area.',
            'Participants should only perform movements appropriate for their health and ability.'
        ];
        this.container.innerHTML = `
            <div class="screen safety-screen">
                ${this.stepperHTML()}
                <h2 class="icon-heading">${ICONS.warn}<span>Safety Check</span></h2>
                <div class="safety-checklist">${items.map(t => `<div class="safety-item">${ICONS.check}<span>${t}</span></div>`).join('')}</div>
                <div class="form-actions"><button class="btn btn-primary btn-large" id="btnSafetyConfirm">I HAVE COMPLETED THE SAFETY CHECK</button><button class="btn btn-secondary" id="btnBack">Back</button></div>
            </div>`;
        document.getElementById('btnBack').onclick = () => this.setState('PARTICIPANT_DETAILS');
        document.getElementById('btnSafetyConfirm').onclick = () => {
            this.sitToStandCompleted = false; this.seatedRowCompleted = false;
            this.sitToStandResults = null; this.seatedRowResults = null;
            this.bioSitToStand = null; this.bioSeatedRow = null;
            this.sitToStand.reset(); this.seatedRow.reset();
            this.setState('CHALLENGE_DASHBOARD');
        };
    }

    // ========== CHALLENGE DASHBOARD ==========
    stationCardHTML(key) {
        const m = STATIONS[key];
        const done = key === 'sitToStand' ? this.sitToStandCompleted : this.seatedRowCompleted;
        const res = key === 'sitToStand' ? this.sitToStandResults : this.seatedRowResults;
        const chip = done ? `<span class="chip chip-done">COMPLETED · ${res.reps} reps</span>` : '<span class="chip chip-ready">READY</span>';
        const action = done
            ? `<button class="btn btn-secondary btn-small" data-redo="${key}">Redo Station</button>`
            : `<button class="btn btn-primary" data-start="${key}">START</button>`;
        return `<div class="station-card ${done ? 'completed' : ''}">
            <img class="station-icon" src="${m.icon}" alt="" width="84" height="84">
            <div class="station-card-body">
                <h3>STATION ${m.number}</h3>
                <p class="station-name">30s ${m.name}</p>
                ${chip}
                <div class="station-actions">${action}</div>
            </div></div>`;
    }

    renderDashboard() {
        const bothDone = this.sitToStandCompleted && this.seatedRowCompleted;
        this.container.innerHTML = `
            <div class="screen dashboard-screen">
                ${this.stepperHTML()}
                <p class="welcome-text">Welcome, ${esc(this.participant.nickname)}</p>
                <h2>SILVER HYROX HOME CHALLENGE</h2>
                <div class="station-cards">${this.stationCardHTML('sitToStand')}${this.stationCardHTML('seatedRow')}</div>
                ${bothDone ? `<div class="challenge-complete-banner"><h3 class="icon-heading">${ICONS.trophy}<span>CHALLENGE COMPLETE</span></h3><button class="btn btn-primary btn-large" id="btnViewResults">VIEW RESULTS</button></div>` : ''}
                <div class="dashboard-footer"><button class="btn btn-link icon-btn" id="btnSound">${this.soundEnabled ? ICONS.volOn + ' Sound ON' : ICONS.volOff + ' Sound OFF'}</button></div>
                ${this.footerHTML()}
            </div>`;
        this.container.querySelectorAll('[data-start]').forEach(b => {
            b.onclick = () => { this.currentStation = b.dataset.start; this.setState('INSTRUCTIONS'); };
        });
        this.container.querySelectorAll('[data-redo]').forEach(b => {
            b.onclick = async () => {
                const key = b.dataset.redo;
                if (!await this.confirmModal(`Redo ${STATIONS[key].name}?`, 'The current result for this station will be replaced.', 'Redo')) return;
                if (key === 'sitToStand') { this.sitToStandCompleted = false; this.sitToStandResults = null; this.bioSitToStand = null; }
                else { this.seatedRowCompleted = false; this.seatedRowResults = null; this.bioSeatedRow = null; }
                this.getStation(key).reset();
                this.currentStation = key;
                this.setState('INSTRUCTIONS');
            };
        });
        if (document.getElementById('btnViewResults')) document.getElementById('btnViewResults').onclick = () => this.setState('FINAL_RESULTS');
        document.getElementById('btnSound').onclick = () => {
            this.soundEnabled = !this.soundEnabled;
            this.results.saveSettings({ ...this.results.getSettings(), soundEnabled: this.soundEnabled });
            this.render();
        };
    }

    // ========== INSTRUCTIONS ==========
    renderInstructions() {
        const isWB = this.currentStation === 'sitToStand';
        const steps = isWB ? [
            'Place the phone side-on to the chair, upright (portrait), about 1.5–2 m away (about 1 m on WIDE).',
            'Sit back in the chair, feet flat.',
            'Hold an imaginary ball at your chest with both hands.',
            'On GO, stand up fully and throw the ball upward — both arms reach overhead.',
            'Sit back down fully. Repeat for 30 seconds.'
        ] : [
            'Keep the phone in the same place as Station 1 — side-on to the chair, upright (portrait).',
            'Sit tall, feet flat, side-on to the camera.',
            'Imagine a rope in front of you tied to a heavy sled.',
            'Reach one arm fully forward — arm straight — grip and pull the rope back to your body.',
            'Reach forward with the other hand and keep alternating hand over hand for 30 seconds.'
        ];
        const note = isWB ? 'A rep counts only when your arms go overhead AND you sit back down.'
            : 'A pull counts only when the arm is fully straightened before pulling.';
        const m = STATIONS[this.currentStation];
        this.container.innerHTML = `
            <div class="screen instructions-screen">
                ${this.stepperHTML()}
                <img class="station-icon station-icon-lg" src="${m.icon}" alt="" width="110" height="110">
                <h2>30-Second ${m.name}</h2>
                <div class="instructions-list">${steps.map((s, i) => `<div class="instruction-step"><span class="step-no">${i + 1}</span><span>${s}</span></div>`).join('')}</div>
                <p class="instruction-note">${note}</p>
                <div class="form-actions"><button class="btn btn-primary btn-large" id="btnProceed">PROCEED TO CAMERA</button><button class="btn btn-secondary" id="btnBack">Back</button></div>
            </div>`;
        document.getElementById('btnBack').onclick = () => this.setState('CHALLENGE_DASHBOARD');
        document.getElementById('btnProceed').onclick = () => this.startLiveSession();
    }

    // ==========================================================
    // LIVE SESSION: Camera -> Position check -> Calibration -> Countdown -> Testing
    // Video element persists throughout - no re-rendering!
    // ==========================================================
    async startLiveSession() {
        const m = STATIONS[this.currentStation];
        const isSP = this.currentStation === 'seatedRow';
        const station = this.getStation();
        const eng = this.poseEngine;
        this.phase = 'LOADING';
        this._posSig = '';
        document.body.classList.add('is-live');

        const settings = this.results.getSettings();
        eng.fitMode = settings.fitMode === 'cover' ? 'cover' : (settings.fitMode === 'contain' ? 'contain' : (CONFIG.ui.defaultFitMode || 'contain'));

        this.container.innerHTML = `
            <div class="live-session">
                <div class="live-video-wrap" id="liveWrap">
                    <video id="liveVideo" autoplay playsinline muted></video>
                    <canvas id="liveCanvas"></canvas>
                    <div class="live-hud" id="liveHud">
                        <div class="hud-timer">
                            <svg class="ring" viewBox="0 0 44 44" aria-hidden="true"><circle class="ring-bg" cx="22" cy="22" r="19"/><circle class="ring-fg" id="hudRing" cx="22" cy="22" r="19"/></svg>
                            <span id="hudTime">${CONFIG[m.cfgKey].durationSeconds.toFixed(1)}</span>
                        </div>
                        <div class="hud-name">${m.name}</div>
                        <div class="hud-reps"><span id="hudReps">0</span><small>REPS</small></div>
                    </div>
                    <div class="live-pills" id="livePills">
                        <button class="pill" id="pillFit" type="button"></button>
                        <button class="pill" id="pillWide" type="button" hidden>WIDE</button>
                    </div>
                    <div class="pos-panel" id="posPanel" hidden></div>
                    ${isSP ? `
                    <div class="lr-counts" id="lrCounts" hidden>L ▸ <b id="cntL">0</b> | R ▸ <b id="cntR">0</b></div>
                    <div class="arm-meter arm-meter-L" id="meterL" hidden><div class="meter-track"><div class="meter-fill" id="fillL"></div></div><span class="meter-label">L</span><em class="meter-cue" id="cueL"></em></div>
                    <div class="arm-meter arm-meter-R" id="meterR" hidden><div class="meter-track"><div class="meter-fill" id="fillR"></div></div><span class="meter-label">R</span><em class="meter-cue" id="cueR"></em></div>` : ''}
                    <div class="live-overlay"><div class="overlay-status" id="overlayStatus">Loading pose model...</div></div>
                    <div class="cue" id="cue" hidden></div>
                    <div class="track-msg" id="trackMsg" hidden>Tracking lost — stay in frame</div>
                    ${this.debugMode ? '<div class="debug-panel" id="debugPanel"></div>' : ''}
                </div>
                <div class="live-controls" id="liveControls">
                    <button class="btn btn-secondary" id="btnCancel">Cancel</button>
                </div>
            </div>`;

        document.getElementById('btnCancel').onclick = () => this.leaveLive();

        const video = document.getElementById('liveVideo');
        const canvas = document.getElementById('liveCanvas');
        const overlay = document.getElementById('overlayStatus');

        // FIT / FILL pill (persisted in settings)
        const pillFit = document.getElementById('pillFit');
        const updateFitPill = () => {
            pillFit.textContent = eng.fitMode === 'contain' ? 'FIT' : 'FILL';
            pillFit.setAttribute('aria-label', eng.fitMode === 'contain' ? 'Showing full frame. Tap to fill screen.' : 'Filling screen. Tap to show full frame.');
        };
        updateFitPill();
        pillFit.onclick = () => {
            eng.setFitMode(eng.fitMode === 'contain' ? 'cover' : 'contain');
            this.results.saveSettings({ ...this.results.getSettings(), fitMode: eng.fitMode });
            updateFitPill();
        };

        try {
            if (!eng.poseLandmarker) {
                overlay.textContent = 'Loading pose model...';
                await eng.initialize();
            }
            overlay.textContent = 'Starting camera...';
            eng.resetSideDetection();
            await eng.startCamera(video, canvas);
            updateFitPill();

            // WIDE pill
            const pillWide = document.getElementById('pillWide');
            if (eng.hasWideOption()) {
                pillWide.hidden = false;
                pillWide.onclick = async () => {
                    pillWide.disabled = true;
                    try {
                        const on = await eng.toggleWide();
                        pillWide.classList.toggle('active', on);
                        pillWide.setAttribute('aria-pressed', on ? 'true' : 'false');
                    } catch (err) {
                        console.warn('WIDE toggle failed', err);
                        pillWide.hidden = true;
                    }
                    pillWide.disabled = false;
                };
            }

            this.startPositioning();
        } catch (err) {
            console.error(err);
            overlay.textContent = `Error: ${err?.message || err}. Allow camera access (HTTPS required).`;
        }
    }

    leaveLive() {
        clearInterval(this.countdownTimer);
        clearInterval(this.testTimer);
        clearTimeout(this._calibTimeout);
        this.phase = 'IDLE';
        this._calibStarted = false;
        this.poseEngine.stopCamera();
        this.setState('CHALLENGE_DASHBOARD');
    }

    // ---- POSITIONAL CHECK ----
    startPositioning() {
        const station = this.getStation();
        const eng = this.poseEngine;
        const cfgKey = STATIONS[this.currentStation].cfgKey;
        const isWB = this.currentStation === 'sitToStand';

        this.phase = 'POSITION';
        this.posChecker = new PositionChecker(cfgKey);
        station.reset();

        const overlay = document.getElementById('overlayStatus');
        overlay.parentElement.style.display = 'none';
        const panel = document.getElementById('posPanel');
        panel.hidden = false;

        const controls = document.getElementById('liveControls');
        controls.innerHTML = `
            <button class="btn btn-secondary" id="btnCancel">Cancel</button>
            <button class="btn btn-primary btn-large" id="btnGo" disabled>START</button>
            <button class="btn btn-link" id="btnAnyway" hidden>Start anyway</button>`;
        document.getElementById('btnCancel').onclick = () => this.leaveLive();
        document.getElementById('btnGo').onclick = () => this.runCalibration();
        document.getElementById('btnAnyway').onclick = () => this.runCalibration();

        panel.innerHTML = `<div class="pos-msg">${isWB ? 'Position the chair side-on' : 'Position the chair side-on'}</div>`;
        eng.overlayFn = (ctx, e) => { if (this.phase === 'POSITION') e.drawDashedBox(ctx, this.posChecker.getBox()); };
        eng.highlight = null;
        eng.onPose((lm, side, world, t) => this.handleFrame(lm, side, world, t));
    }

    updatePositionPanel(res) {
        const sig = res.items.map(i => (i.ok ? 1 : 0)).join('') + res.message + res.ready + res.showStartAnyway;
        if (sig !== this._posSig) {
            this._posSig = sig;
            const panel = document.getElementById('posPanel');
            if (panel) {
                panel.className = `pos-panel ${res.ready ? 'ready' : ''}`;
                panel.innerHTML = `
                    <div class="pos-msg">${res.ready ? ICONS.check : ICONS.warn}<span>${esc(res.ready ? 'READY' : res.message)}</span></div>
                    <ul class="pos-list">${res.items.map(i =>
                        `<li class="${i.ok ? 'ok' : (i.block ? 'bad' : 'warn')}">${i.ok ? ICONS.check : ICONS.cross}<span>${esc(i.label)}${i.block ? '' : ' <em>(tip)</em>'}</span></li>`).join('')}</ul>
                    ${res.ready && res.items.some(i => !i.block && !i.ok) ? `<div class="pos-tip">${esc(res.items.find(i => !i.block && !i.ok).msg)}</div>` : ''}`;
            }
            const go = document.getElementById('btnGo');
            if (go) go.disabled = !res.ready;
            const any = document.getElementById('btnAnyway');
            if (any) any.hidden = !res.showStartAnyway;
        }
    }

    // ---- ONE frame handler for all phases ----
    handleFrame(lm, side, world, t) {
        const eng = this.poseEngine;
        const station = this.getStation();
        const trackMsg = document.getElementById('trackMsg');

        if (this.phase === 'POSITION') {
            const res = this.posChecker.evaluate(lm, side, t);
            this.updatePositionPanel(res);
            if (this.debugMode) {
                const dp = document.getElementById('debugPanel');
                if (dp) dp.innerHTML = `<pre>${res.items.map(i => `${i.ok ? '✔' : '✖'} ${i.id}${i.block ? '' : ' (warn)'}`).join('\n')}\npass=${(res.passFraction * 100).toFixed(0)}% ready=${res.ready}</pre>`;
            }
            return;
        }

        if (trackMsg && (this.phase === 'CALIB' || this.phase === 'COUNTDOWN' || this.phase === 'TEST')) {
            trackMsg.hidden = !(eng.trackingLost && !lm);
        }

        if (this.phase === 'CALIB') {
            if (!lm) return;
            const sideLm = eng.getSideLandmarks(lm);
            const done = station.processCalibrationFrame(sideLm, lm, world, t, eng.dominantSide);
            if (done || station.calibrationComplete) {
                this.phase = 'COUNTDOWN';
                document.getElementById('overlayStatus').textContent = 'Calibrated';
                this._calibTimeout = setTimeout(() => this.runCountdown(), 400);
            }
            return;
        }

        if (this.phase === 'TEST') {
            if (lm && station.testRunning) {
                const sideLm = eng.getSideLandmarks(lm);
                station.processFrame(sideLm, lm, world, t, eng.dominantSide);
                eng.highlight = station.getHighlight();

                if (station.repCount > this._lastRepCount) {
                    this._lastRepCount = station.repCount;
                    this.playRepSound();
                }
                if (this.currentStation === 'sitToStand' && station.noRepCount > this._lastNoRep) {
                    this._lastNoRep = station.noRepCount;
                    this.playNoRepSound();
                }
                if (this.debugMode) {
                    const dp = document.getElementById('debugPanel');
                    if (dp) dp.innerHTML = `<pre>${esc(JSON.stringify(station.debugData, null, 1))}</pre>`;
                }
            }
        }
    }

    // ---- CALIBRATION (2 sec, no re-render) ----
    runCalibration() {
        this._calibStarted = true;
        this.phase = 'CALIB';
        const eng = this.poseEngine;
        const station = this.getStation();
        const isWB = this.currentStation === 'sitToStand';

        const overlayEl = document.getElementById('overlayStatus');
        overlayEl.parentElement.style.display = '';
        overlayEl.textContent = isWB
            ? 'Sit back. Hold the ball at your chest. Hold still…'
            : 'Sit tall, side-on. Reach BOTH arms straight forward. Hold…';
        overlayEl.classList.remove('overlay-ready');
        document.getElementById('posPanel').hidden = true;
        document.getElementById('liveControls').innerHTML = '<button class="btn btn-secondary" id="btnCancel">Cancel</button>';
        document.getElementById('btnCancel').onclick = () => this.leaveLive();

        eng.overlayFn = null;
        eng.lockSubject(); // lock the largest person closest to the centre
        station.reset();
        station.startCalibration();
    }

    // ---- COUNTDOWN 3-2-1-GO (no re-render) ----
    runCountdown() {
        const overlay = document.getElementById('overlayStatus');
        document.getElementById('liveControls').innerHTML = '';
        let count = CONFIG.countdown.durationSeconds;
        overlay.textContent = count;
        overlay.classList.add('overlay-countdown');
        this.playCountdownSound();

        this.countdownTimer = setInterval(() => {
            count--;
            if (count > 0) {
                overlay.textContent = count;
                this.playCountdownSound();
            } else if (count === 0) {
                overlay.textContent = 'GO!';
                this.playGoSound();
            } else {
                clearInterval(this.countdownTimer);
                overlay.classList.remove('overlay-countdown');
                this.runTest();
            }
        }, 1000);
    }

    // ---- TESTING (30 sec, no re-render) ----
    runTest() {
        const eng = this.poseEngine;
        const station = this.getStation();
        const isSP = this.currentStation === 'seatedRow';
        const overlay = document.getElementById('overlayStatus');
        const controls = document.getElementById('liveControls');
        const total = CONFIG[STATIONS[this.currentStation].cfgKey].durationSeconds;
        const C = 2 * Math.PI * 19;
        const ring = document.getElementById('hudRing');
        ring.style.strokeDasharray = C.toFixed(2);
        ring.style.strokeDashoffset = '0';

        overlay.parentElement.style.display = 'none';
        controls.innerHTML = '<button class="btn btn-danger btn-large" id="btnStop">STOP</button>';
        document.getElementById('btnStop').onclick = () => this.manualStop();

        if (isSP) {
            ['lrCounts', 'meterL', 'meterR'].forEach(id => { const el = document.getElementById(id); if (el) el.hidden = false; });
        }

        this._lastRepCount = 0;
        this._lastNoRep = 0;
        eng.overlayFn = (ctx, e) => station.drawOverlay(ctx, e);
        station.startTest();
        this.phase = 'TEST';

        const cueEl = document.getElementById('cue');
        this.testTimer = setInterval(() => {
            if (!station.testRunning) {
                clearInterval(this.testTimer);
                this.completeStation();
                return;
            }
            const remaining = station.getTimeRemaining();
            const timeEl = document.getElementById('hudTime');
            const repEl = document.getElementById('hudReps');
            if (timeEl) timeEl.textContent = remaining.toFixed(1);
            if (repEl) repEl.textContent = station.repCount;
            ring.style.strokeDashoffset = (C * (1 - remaining / total)).toFixed(2);

            const now = performance.now();
            if (isSP) {
                const hud = station.getHud();
                for (const k of ['L', 'R']) {
                    const fill = document.getElementById(`fill${k}`);
                    if (fill) {
                        fill.style.height = `${Math.round(hud[k].progress * 100)}%`;
                        fill.style.background = `hsl(${8 + hud[k].progress * 130}deg 90% 55%)`;
                    }
                    const c = document.getElementById(`cnt${k}`);
                    if (c) c.textContent = hud[k].count;
                    const mt = document.getElementById(`meter${k}`);
                    if (mt) mt.classList.toggle('extended', hud[k].state === 'EXTENDED');
                    const ce = document.getElementById(`cue${k}`);
                    if (ce) ce.textContent = '';
                }
                for (const c of station.getCues(now)) {
                    const ce = document.getElementById(`cue${c.side}`);
                    if (ce) ce.textContent = c.text;
                }
            } else {
                const cue = station.getCue(now);
                if (cue) { cueEl.textContent = cue; cueEl.hidden = false; } else { cueEl.hidden = true; }
            }

            if (remaining <= 10.1 && remaining > 9.9) this.playWarningSound();
            if (remaining <= 0) station.stopTest();
        }, 100);
    }

    manualStop() {
        clearInterval(this.testTimer);
        this.getStation().stopTest();
        this.completeStation();
    }

    completeStation() {
        clearInterval(this.testTimer);
        this.phase = 'DONE';
        this.playCompleteSound();
        this.poseEngine.stopCamera();
        this._calibStarted = false;

        const station = this.getStation();
        const stationResults = station.getResults();
        const bio = station.bio.getSummary();

        if (this.currentStation === 'sitToStand') {
            this.sitToStandCompleted = true;
            this.sitToStandResults = stationResults;
            this.bioSitToStand = bio;
        } else {
            this.seatedRowCompleted = true;
            this.seatedRowResults = stationResults;
            this.bioSeatedRow = bio;
        }

        this.setState('STATION_RESULTS');
    }

    // ========== STATION RESULTS ==========
    renderStationResults() {
        const isWB = this.currentStation === 'sitToStand';
        const results = isWB ? this.sitToStandResults : this.seatedRowResults;
        const bio = isWB ? this.bioSitToStand : this.bioSeatedRow;
        const bioKey = isWB ? 'wallBalls' : 'sledPull';
        const stationName = `30-Second ${STATIONS[this.currentStation].name}`;
        const bothDone = this.sitToStandCompleted && this.seatedRowCompleted;
        const nextStationName = isWB ? STATIONS.seatedRow.name : STATIONS.sitToStand.name;

        const detailsHTML = `
            <div class="details-section" id="detailsSection" style="display:none;">
                <div class="results-metrics">
                    <div class="metric-card"><span class="metric-title">Elapsed Time</span><span class="metric-val">${results.elapsedTime}s</span></div>
                    <div class="metric-card"><span class="metric-title">Avg Rep Time</span><span class="metric-val">${results.averageRepTime}s</span></div>
                    <div class="metric-card"><span class="metric-title">Fastest Rep</span><span class="metric-val">${results.fastestRep}s</span></div>
                    <div class="metric-card"><span class="metric-title">Slowest Rep</span><span class="metric-val">${results.slowestRep}s</span></div>
                    <div class="metric-card"><span class="metric-title">Consistency</span><span class="metric-val">${results.consistency}</span></div>
                    ${!isWB && results.averageReach ? `<div class="metric-card"><span class="metric-title">Avg Reach</span><span class="metric-val">${results.averageReach}× torso</span></div>` : ''}
                </div>
            </div>`;

        let actionsHTML = bothDone
            ? '<button class="btn btn-primary btn-large" id="btnFinalResults">VIEW FINAL RESULTS</button>'
            : `<button class="btn btn-primary btn-large" id="btnNextStation">NEXT: ${nextStationName}</button>`;
        actionsHTML += '<button class="btn btn-secondary" id="btnDashboard">DASHBOARD</button>';

        this.container.innerHTML = `
            <div class="screen results-screen">
                ${this.stepperHTML()}
                <h2 class="icon-heading">${ICONS.trophy}<span>STATION COMPLETE</span></h2>
                <h3>${stationName}</h3>
                <div class="big-score"><span class="big-number">${results.reps}</span><span class="big-label">REPS</span></div>
                ${results.manualStop ? `<p class="manual-stop-note">Stopped manually — ${results.elapsedTime}s</p>` : ''}
                ${bio ? BiomechView.renderPanel(bioKey, bio, this.bodyMassKg) : ''}
                <button class="btn btn-link icon-btn" id="btnDetails">${ICONS.chevDown} View Details</button>
                ${detailsHTML}
                <div class="form-actions">${actionsHTML}</div>
            </div>`;

        const drawChart = () => { if (bio) BiomechView.drawChart(document.getElementById('bioChart'), bioKey, bio, this.bodyMassKg); };
        drawChart();
        window.onresize = drawChart;

        document.getElementById('btnDetails').onclick = () => {
            const section = document.getElementById('detailsSection');
            const btn = document.getElementById('btnDetails');
            if (section.style.display === 'none') { section.style.display = 'block'; btn.innerHTML = `${ICONS.chevUp} Hide Details`; }
            else { section.style.display = 'none'; btn.innerHTML = `${ICONS.chevDown} View Details`; }
        };
        if (document.getElementById('btnFinalResults')) document.getElementById('btnFinalResults').onclick = () => this.setState('FINAL_RESULTS');
        if (document.getElementById('btnNextStation')) document.getElementById('btnNextStation').onclick = () => { this.currentStation = isWB ? 'seatedRow' : 'sitToStand'; this.setState('INSTRUCTIONS'); };
        document.getElementById('btnDashboard').onclick = () => this.setState('CHALLENGE_DASHBOARD');
    }

    // ========== FINAL RESULTS ==========
    renderFinalResults() {
        const totalScore = (this.sitToStandResults?.reps || 0) + (this.seatedRowResults?.reps || 0);
        const sessionResult = this.results.buildSessionResult(this.participant, this.sitToStandResults, this.seatedRowResults);
        const profile = this.results.getFitnessProfile(sessionResult);

        const stsR = this.sitToStandResults;
        const rowR = this.seatedRowResults;

        this.container.innerHTML = `
            <div class="screen final-results-screen">
                ${this.stepperHTML()}
                <h2>SILVER HYROX HOME CHALLENGE</h2>
                <p class="congrats icon-heading">Congratulations, ${esc(this.participant.nickname)}! ${ICONS.trophy}</p>
                <div class="total-score-card"><span class="total-label">TOTAL SCORE</span><span class="total-number">${totalScore}</span><span class="total-unit">REPS</span></div>
                <div class="score-breakdown">
                    <div class="breakdown-row"><span>Wall Balls</span><span>${stsR?.reps || 0}</span></div>
                    <div class="breakdown-row"><span>Sled Pull</span><span>${rowR?.reps || 0}</span></div>
                    <div class="breakdown-row breakdown-total"><span>TOTAL</span><span>${totalScore}</span></div>
                </div>
                <div class="performance-profile">
                    <h4>Performance Profile</h4>
                    <div class="profile-dimension"><span>Lower-Body Endurance</span><span class="profile-level level-${profile.lowerBody.toLowerCase()}">${profile.lowerBody}</span></div>
                    <div class="profile-dimension"><span>Upper-Body Endurance</span><span class="profile-level level-${profile.upperBody.toLowerCase()}">${profile.upperBody}</span></div>
                    <div class="profile-dimension"><span>Movement Consistency</span><span class="profile-level level-${profile.consistency.toLowerCase()}">${profile.consistency}</span></div>
                </div>
                <div class="biomech-summary">
                    <h4 class="bio-title">BIOMECHANICS SUMMARY</h4>
                    <div class="bio-cards">
                        ${BiomechView.renderSummaryCard('wallBalls', this.bioSitToStand, this.bodyMassKg, 'Wall Balls')}
                        ${BiomechView.renderSummaryCard('sledPull', this.bioSeatedRow, this.bodyMassKg, 'Sled Pull')}
                    </div>
                    <p class="bio-foot">${BIOMECH_FOOTNOTE}</p>
                </div>
                <button class="btn btn-link icon-btn" id="btnFinalDetails">${ICONS.chevDown} View Detailed Metrics</button>
                <div class="details-section" id="finalDetailsSection" style="display:none;">
                    <div class="final-station-card">
                        <h4>Station 1: Wall Balls</h4>
                        <p>Reps: <strong>${stsR?.reps || 0}</strong></p>
                        <p>Avg Rep Time: ${stsR?.averageRepTime || '-'}s</p>
                        <p>Fastest Rep: ${stsR?.fastestRep || '-'}s</p>
                        <p>Slowest Rep: ${stsR?.slowestRep || '-'}s</p>
                        <p>Consistency: ${stsR?.consistency || '-'}</p>
                    </div>
                    <div class="final-station-card">
                        <h4>Station 2: Sled Pull</h4>
                        <p>Reps: <strong>${rowR?.reps || 0}</strong></p>
                        <p>Avg Rep Time: ${rowR?.averageRepTime || '-'}s</p>
                        <p>Fastest Rep: ${rowR?.fastestRep || '-'}s</p>
                        <p>Slowest Rep: ${rowR?.slowestRep || '-'}s</p>
                        <p>Consistency: ${rowR?.consistency || '-'}</p>
                        <p>Avg Reach: ${rowR?.averageReach || '-'}× torso length</p>
                    </div>
                </div>
                <div class="form-actions">
                    <button class="btn btn-primary" id="btnSave">SAVE RESULTS</button>
                    <button class="btn btn-secondary" id="btnNew">NEW CHALLENGE</button>
                </div>
                ${this.footerHTML()}
            </div>`;

        document.getElementById('btnFinalDetails').onclick = () => {
            const section = document.getElementById('finalDetailsSection');
            const btn = document.getElementById('btnFinalDetails');
            if (section.style.display === 'none') { section.style.display = 'block'; btn.innerHTML = `${ICONS.chevUp} Hide Details`; }
            else { section.style.display = 'none'; btn.innerHTML = `${ICONS.chevDown} View Detailed Metrics`; }
        };
        document.getElementById('btnSave').onclick = () => {
            this.results.saveChallengeResult(sessionResult);
            // Biomech goes ONLY to its own localStorage key (never Sheets / results records)
            BiomechStore.save(sessionResult.timestamp, this.bioSitToStand, this.bioSeatedRow);
            const b = document.getElementById('btnSave');
            b.disabled = true;
            b.innerHTML = `${ICONS.check} SAVED`;
        };
        document.getElementById('btnNew').onclick = () => this.setState('HOME');
    }

    // ========== HISTORY ==========
    renderHistory() {
        const history = this.results.getHistory();
        const listHTML = history.length === 0 ? '<p class="empty-state">No saved results yet.</p>'
            : history.map(r => `<div class="history-card"><div class="history-header"><strong>${esc(r.participant?.nickname)}</strong><span>${esc(new Date(r.timestamp).toLocaleDateString())}</span></div><div class="history-score">${esc(r.totalScore)} reps</div><div class="history-detail">Wall Balls ${esc(r.sitToStand?.reps ?? '–')} · Sled Pull ${esc(r.seatedRow?.reps ?? '–')}</div></div>`).join('');
        this.container.innerHTML = `
            <div class="screen history-screen"><h2>History</h2><div class="history-list">${listHTML}</div>
            <div class="form-actions"><button class="btn btn-secondary" id="btnBack">Back</button>${history.length > 0 ? '<button class="btn btn-danger btn-small" id="btnClear">Clear All</button>' : ''}</div></div>`;
        document.getElementById('btnBack').onclick = () => this.setState('HOME');
        if (document.getElementById('btnClear')) document.getElementById('btnClear').onclick = async () => {
            if (await this.confirmModal('Delete all results?', 'This removes every saved result (and its biomechanics) from this device. It cannot be undone.', 'Delete all', true)) {
                this.results.clearHistory();
                BiomechStore.clear();
                this.renderHistory();
            }
        };
    }

    // ========== SOUNDS ==========
    getAudioContext() {
        if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        return this.audioCtx;
    }
    playTone(freq, dur) {
        if (!this.soundEnabled) return;
        try {
            const ctx = this.getAudioContext();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain); gain.connect(ctx.destination);
            osc.frequency.value = freq; osc.type = 'sine';
            gain.gain.setValueAtTime(0.3, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + dur / 1000);
            osc.start(); osc.stop(ctx.currentTime + dur / 1000);
        } catch (e) { /* audio unavailable */ }
    }
    playRepSound() { this.playTone(CONFIG.sounds.repBeepFrequency, CONFIG.sounds.repBeepDuration); }
    playNoRepSound() { this.playTone(CONFIG.sounds.noRepFrequency, CONFIG.sounds.noRepDuration); }
    playCountdownSound() { this.playTone(CONFIG.sounds.countdownFrequency, CONFIG.sounds.countdownDuration); }
    playGoSound() { this.playTone(CONFIG.sounds.goFrequency, CONFIG.sounds.goDuration); }
    playWarningSound() { this.playTone(CONFIG.sounds.warningFrequency, CONFIG.sounds.warningDuration); }
    playCompleteSound() { this.playTone(1200, 300); setTimeout(() => this.playTone(1500, 400), 200); }
}

// Init
const app = new App();
window.app = app;
