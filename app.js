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
        this.bodyMassKg = null; // optional, in-memory only (never sent to Sheets)
        this.anthro = { massKg: null, heightCm: null, chairCm: 45 }; // optional, device-only (+ biomech store)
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
        const p = this.participant, a = this.anthro;
        this.container.innerHTML = `
            <div class="screen details-screen">
                ${this.stepperHTML()}
                <h2>Participant Details</h2>
                <form id="detailsForm" class="form" novalidate>
                    <div class="form-group"><label for="nickname">Name / Nickname</label><input type="text" id="nickname" placeholder="Enter name" value="${esc(p.nickname)}" required></div>
                    <div class="form-group"><label for="gender">Gender</label><select id="gender"><option value="">Select...</option><option value="male" ${p.gender === 'male' ? 'selected' : ''}>Male</option><option value="female" ${p.gender === 'female' ? 'selected' : ''}>Female</option><option value="other" ${p.gender === 'other' ? 'selected' : ''}>Other</option><option value="prefer_not_to_say" ${p.gender === 'prefer_not_to_say' ? 'selected' : ''}>Prefer not to say</option></select></div>
                    <div class="form-group"><label for="age">Age</label><input type="number" id="age" inputmode="numeric" placeholder="Age" min="1" max="120" value="${esc(p.age)}"></div>
                    <div class="form-group"><label for="bodyMass">Body weight (kg) <span class="optional">optional</span></label><input type="number" id="bodyMass" inputmode="decimal" placeholder="e.g. 65" min="20" max="250" step="0.1" value="${a.massKg ?? ''}"><p class="field-hint">Only used on this device to show power in watts. It is not sent to the results sheet. Leave blank to see W/kg.</p></div>
                    <div class="form-group"><label for="heightCm">Height (cm) <span class="optional">optional</span></label><input type="number" id="heightCm" inputmode="decimal" placeholder="e.g. 165" min="100" max="230" step="0.5" value="${a.heightCm ?? ''}"><p class="field-hint">Only used on this device for the equation-based power estimate. It is not sent to the results sheet.</p></div>
                    <div class="form-group"><label for="chairCm">Chair seat height (cm) <span class="optional">optional</span></label><input type="number" id="chairCm" inputmode="decimal" placeholder="45" min="25" max="70" step="0.5" value="${a.chairCm ?? 45}"><p class="field-hint">Defaults to 45 cm. Used with height for the equation-based power estimate. Not sent to the results sheet.</p></div>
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
            const height = document.getElementById('heightCm').value;
            const chair = document.getElementById('chairCm').value;
            if (!nickname) { await this.alertModal('Missing name', 'Please enter a name or nickname.'); return; }
            if (age && (parseInt(age) < 1 || parseInt(age) > 120)) { await this.alertModal('Invalid age', 'Please enter a valid age.'); return; }
            if (mass && (parseFloat(mass) < 20 || parseFloat(mass) > 250)) { await this.alertModal('Invalid weight', 'Please enter a body weight between 20 and 250 kg, or leave it blank.'); return; }
            if (height && (parseFloat(height) < 100 || parseFloat(height) > 230)) { await this.alertModal('Invalid height', 'Please enter a height between 100 and 230 cm, or leave it blank.'); return; }
            if (chair && (parseFloat(chair) < 25 || parseFloat(chair) > 70)) { await this.alertModal('Invalid chair height', 'Please enter a chair seat height between 25 and 70 cm.'); return; }
            this.participant = { nickname, gender, age: age ? parseInt(age) : '' };
            this.anthro = { massKg: mass ? parseFloat(mass) : null, heightCm: height ? parseFloat(height) : null, chairCm: chair ? parseFloat(chair) : 45 };
            this.bodyMassKg = this.anthro.massKg;
            this.setState('SAFETY');
        };
    }

    // ========== SAFETY ==========
    renderSafety() {
        const items = [
            'Use a stable chair with a backrest and no armrests.',
            'Place the chair on a stable, non-slip surface.',
            'Ensure sufficient space around the participant and a clear view for the camera.',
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
            'Place the phone upright, directly in front of the chair, about 1.5–2 m away (about 1 m on WIDE).',
            'Sit facing the camera, feet flat, holding an imaginary ball at your chest.',
            'Calibration has 3 steps: sit back and hold still for 3 seconds, stand up tall, then sit back down.',
            'On GO, stand up fully while pushing the ball up, then sit back down.',
            'Repeat as many times as you can in 30 seconds.'
        ] : [
            'Keep the phone in front of you, upright.',
            'Sit tall facing the camera with both arms visible.',
            'On GO, pull an imaginary rope towards you hand over hand — reach forward, pull back, repeat.',
            'Every pull with either hand counts.'
        ];
        const note = isWB ? 'A rep counts each time you rise from sitting to close to full standing height.'
            : 'Left and right hands each count. Pull back and forward again for every rep.';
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
        const eng = this.poseEngine;
        this.phase = 'LOADING';
        this._posSig = '';
        this._retryShown = false;
        document.body.classList.add('is-live');

        const settings = this.results.getSettings();
        eng.fitMode = settings.fitMode === 'cover' ? 'cover' : (settings.fitMode === 'contain' ? 'contain' : (CONFIG.ui.defaultFitMode || 'contain'));

        const ringSvg = (id) => `<svg viewBox="0 0 44 44" aria-hidden="true"><circle class="ring-bg" cx="22" cy="22" r="19"/><circle class="ring-fg" id="${id}" cx="22" cy="22" r="19"/></svg>`;
        const handSvg = `<svg viewBox="0 0 200 110" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
            <g><path d="M30 95 V55 a6 6 0 0 1 12 0 V30 a6 6 0 0 1 12 0 V28 a6 6 0 0 1 12 0 V34 a6 6 0 0 1 12 0 V70 l8 -10 a6 6 0 0 1 10 6 L72 95 Z"/></g>
            <g transform="translate(200,0) scale(-1,1)"><path d="M30 95 V55 a6 6 0 0 1 12 0 V30 a6 6 0 0 1 12 0 V28 a6 6 0 0 1 12 0 V34 a6 6 0 0 1 12 0 V70 l8 -10 a6 6 0 0 1 10 6 L72 95 Z"/></g></svg>`;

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
                    <div class="arm-meter arm-meter-L" id="meterL" hidden><div class="meter-track"><div class="meter-fill" id="fillL"></div><i class="tick" style="bottom:${(1 - CONFIG.sledPull.backThresh) * 100}%"></i><i class="tick" style="bottom:${(1 - CONFIG.sledPull.forwardThresh) * 100}%"></i></div><span class="meter-label">L</span><em class="meter-cue" id="cueL"></em></div>
                    <div class="arm-meter arm-meter-R" id="meterR" hidden><div class="meter-track"><div class="meter-fill" id="fillR"></div><i class="tick" style="bottom:${(1 - CONFIG.sledPull.backThresh) * 100}%"></i><i class="tick" style="bottom:${(1 - CONFIG.sledPull.forwardThresh) * 100}%"></i></div><span class="meter-label">R</span><em class="meter-cue" id="cueR"></em></div>`
                    : `<div class="height-gauge" id="heightGauge" hidden><div class="gauge-track"><div class="gauge-marker" id="gaugeMarker"></div></div><span class="gauge-top">STAND</span><span class="gauge-bot">SIT</span></div>`}
                    <div class="live-overlay">
                        <div class="overlay-stack">
                            <div class="calib-hands" id="calibHands" hidden>${handSvg}</div>
                            <div class="overlay-status" id="overlayStatus">Loading pose model...</div>
                            <div class="calib-ring" id="calibRing" hidden>${ringSvg('calibRingFg')}</div>
                        </div>
                    </div>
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
        this.exitFullscreen();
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

        this.phase = 'POSITION';
        this.posChecker = new PositionChecker(cfgKey);
        station.reset();

        const overlay = document.getElementById('overlayStatus');
        overlay.parentElement.parentElement.style.display = 'none';
        const panel = document.getElementById('posPanel');
        panel.hidden = false;

        const controls = document.getElementById('liveControls');
        controls.innerHTML = `
            <button class="btn btn-secondary" id="btnCancel">Cancel</button>
            <button class="btn btn-primary btn-large" id="btnGo" disabled>START</button>
            <button class="btn btn-link" id="btnAnyway" hidden>Start anyway</button>`;
        document.getElementById('btnCancel').onclick = () => this.leaveLive();
        const go = async () => { await this.enterFullscreen(); this.runCalibration(); };
        document.getElementById('btnGo').onclick = go;
        document.getElementById('btnAnyway').onclick = go;
        eng.allowReopen = true; // re-negotiate the stream if the phone is rotated while positioning

        panel.innerHTML = '<div class="pos-title">Face the camera</div>';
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
                    <div class="pos-title">Face the camera</div>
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

        // fps (debug)
        this._fpsN = (this._fpsN || 0) + 1;
        if (!this._fpsT) this._fpsT = t;
        if (t - this._fpsT >= 1000) { this._fps = Math.round(this._fpsN * 1000 / (t - this._fpsT)); this._fpsN = 0; this._fpsT = t; }

        if (this.phase === 'POSITION') {
            const si = eng.streamInfo;
            const screenPortrait = window.innerHeight >= window.innerWidth;
            const res = this.posChecker.evaluate(lm, t, { landscapeTip: !!si && screenPortrait && !si.portrait });
            this.updatePositionPanel(res);
            if (this.debugMode) {
                const dp = document.getElementById('debugPanel');
                if (dp) dp.innerHTML = `<pre>${esc(this.streamDebug())}\n${res.items.map(i => `${i.ok ? 'OK ' : 'XX '} ${i.id}${i.block ? '' : ' (warn)'}`).join('\n')}\npass=${(res.passFraction * 100).toFixed(0)}% ready=${res.ready} fps=${this._fps || '-'}</pre>`;
            }
            return;
        }

        if (trackMsg && (this.phase === 'CALIB' || this.phase === 'COUNTDOWN' || this.phase === 'TEST')) {
            trackMsg.hidden = !(eng.trackingLost && !lm);
        }

        if (this.phase === 'CALIB') {
            const done = station.processCalibrationFrame(lm, world, t);
            this.updateCalibUI();
            if (station.calibFailed) { this.showCalibRetry(); return; }
            if (done || station.calibrationComplete) {
                this.phase = 'COUNTDOWN';
                document.getElementById('calibRing').hidden = true;
                document.getElementById('calibHands').hidden = true;
                document.getElementById('overlayStatus').textContent = 'Calibrated';
                this._calibTimeout = setTimeout(() => this.runCountdown(), 400);
            }
            return;
        }

        if (this.phase === 'TEST') {
            if (lm && station.testRunning) {
                station.processFrame(lm, world, t);
                eng.highlight = station.getHighlight();
                if (station.repCount > this._lastRepCount) {
                    this._lastRepCount = station.repCount;
                    this.playRepSound();
                }
                if (this.debugMode) {
                    const dp = document.getElementById('debugPanel');
                    if (dp) dp.innerHTML = `<pre>${esc(this.streamDebug())}\n${esc(JSON.stringify({ fps: this._fps, ...station.debugData }, null, 1))}</pre>`;
                }
            }
        }
    }

    streamDebug() {
        const si = this.poseEngine.streamInfo;
        if (!si) return 'stream: -';
        return si.fallback
            ? `fallback ${si.portrait ? 'portrait' : 'landscape'} ${si.w}×${si.h}`
            : `stream ${si.w}×${si.h} ${si.portrait ? 'portrait' : 'landscape'} (attempt ${si.attempt})`;
    }

    speak(text) {
        try {
            if (!CONFIG.voicePrompts || !this.soundEnabled || !('speechSynthesis' in window)) return;
            window.speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance(text.toLowerCase());
            u.lang = 'en-US';
            u.rate = 0.9;
            window.speechSynthesis.speak(u);
        } catch (e) { /* unsupported: skip silently */ }
    }

    /** Maximise screen space on Android. iOS ignores both calls. */
    async enterFullscreen() {
        try {
            const el = document.documentElement;
            if (el.requestFullscreen && !document.fullscreenElement) await el.requestFullscreen();
        } catch (e) { /* ignore */ }
        try { await screen.orientation?.lock?.('portrait'); } catch (e) { /* ignore */ }
    }

    exitFullscreen() {
        try { screen.orientation?.unlock?.(); } catch (e) { /* ignore */ }
        try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen(); } catch (e) { /* ignore */ }
    }

    downloadFrameLog(key = this.currentStation) {
        const st = this.getStation(key);
        const csv = st.getFrameLogCSV ? st.getFrameLogCSV() : '';
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `silver-hyrox-framelog-${STATIONS[key].cfgKey}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    updateCalibUI() {
        const station = this.getStation();
        const overlay = document.getElementById('overlayStatus');
        const fg = document.getElementById('calibRingFg');
        if (!overlay || !fg || station.calibFailed) return;
        const prompt = station.getCalibPrompt();
        const step = station.getCalibStep ? station.getCalibStep() : 0;
        const count = station.getCalibCount ? station.getCalibCount() : null;
        const sig = `${step}|${prompt}|${count}`;
        if (sig !== this._calibSig) {
            this._calibSig = sig;
            if (step > 0) {
                overlay.innerHTML = `<div class="calib-step">STEP ${step} OF 3</div><div class="calib-text">${esc(prompt)}</div>${count !== null ? `<div class="calib-count">${count}</div>` : ''}`;
                if (step !== this._lastCalibStep) {
                    this._lastCalibStep = step;
                    this.playTone(CONFIG.sounds.countdownFrequency, 150);
                    this.speak(prompt.replace('&', 'and'));
                }
            } else {
                overlay.innerHTML = `<div class="calib-text">${esc(prompt).replace(/\n/g, '<br>')}</div>`;
            }
        }
        const C = 2 * Math.PI * 19;
        fg.style.strokeDasharray = C.toFixed(2);
        fg.style.strokeDashoffset = (C * (1 - station.getCalibProgress())).toFixed(2);
    }

    showCalibRetry() {
        if (this._retryShown) return;
        this._retryShown = true;
        const station = this.getStation();
        document.getElementById('overlayStatus').innerHTML = `<div class="calib-text">${esc(station.calibMsg)}</div>`;
        this._calibSig = null;
        this._lastCalibStep = 0;
        document.getElementById('calibRing').hidden = true;
        document.getElementById('liveControls').innerHTML = `
            <button class="btn btn-secondary" id="btnCancel">Cancel</button>
            <button class="btn btn-primary btn-large" id="btnRetry">RETRY</button>`;
        document.getElementById('btnCancel').onclick = () => this.leaveLive();
        document.getElementById('btnRetry').onclick = () => {
            this._retryShown = false;
            document.getElementById('liveControls').innerHTML = '<button class="btn btn-secondary" id="btnCancel">Cancel</button>';
            document.getElementById('btnCancel').onclick = () => this.leaveLive();
            document.getElementById('calibRing').hidden = false;
            this.getStation().retryCalibration();
            this.poseEngine.lockSubject();
        };
    }

    // ---- CALIBRATION (2 sec, no re-render) ----
    runCalibration() {
        this._calibStarted = true;
        this._retryShown = false;
        this.phase = 'CALIB';
        const eng = this.poseEngine;
        const station = this.getStation();
        const isSP = this.currentStation === 'seatedRow';

        const overlayEl = document.getElementById('overlayStatus');
        overlayEl.parentElement.parentElement.style.display = '';
        overlayEl.classList.remove('overlay-ready');
        document.getElementById('posPanel').hidden = true;
        document.getElementById('calibRing').hidden = false;
        document.getElementById('calibHands').hidden = true; // no pose is required for either station
        document.getElementById('liveControls').innerHTML = '<button class="btn btn-secondary" id="btnCancel">Cancel</button>';
        document.getElementById('btnCancel').onclick = () => this.leaveLive();

        eng.allowReopen = false; // never re-open the stream during CALIB or TEST
        eng.overlayFn = station.drawCalibOverlay ? (ctx, e) => { if (this.phase === 'CALIB') station.drawCalibOverlay(ctx, e); } : null;
        eng.lockSubject(); // lock the largest person closest to the centre
        station.reset();
        station.logEnabled = this.debugMode;
        station.startCalibration();
        this._calibSig = null;
        this._lastCalibStep = 0;
        this.updateCalibUI();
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

        overlay.parentElement.parentElement.style.display = 'none';
        controls.innerHTML = '<button class="btn btn-danger btn-large" id="btnStop">STOP</button>';
        document.getElementById('btnStop').onclick = () => this.manualStop();

        const show = isSP ? ['lrCounts', 'meterL', 'meterR'] : ['heightGauge'];
        show.forEach(id => { const el = document.getElementById(id); if (el) el.hidden = false; });

        this._lastRepCount = 0;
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
                        fill.style.height = `${Math.round(hud[k].s * 100)}%`;
                        fill.style.background = `hsl(${8 + hud[k].s * 130}deg 90% 55%)`;
                    }
                    const c = document.getElementById(`cnt${k}`);
                    if (c) { c.textContent = hud[k].count; c.classList.toggle('flash', !!hud[k].flash); }
                    const mt = document.getElementById(`meter${k}`);
                    if (mt) mt.classList.toggle('extended', hud[k].state === 'ARMED');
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
                const g = station.getGauge(now);
                const mk = document.getElementById('gaugeMarker');
                if (g && mk) {
                    const f = Math.max(0, Math.min(1, (g.head - g.top) / (g.bottom - g.top)));
                    mk.style.top = `${f * 100}%`;
                    mk.classList.toggle('flash', g.flash);
                }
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
        this.exitFullscreen();
        clearInterval(this.testTimer);
        this.phase = 'DONE';
        this.playCompleteSound();
        this.poseEngine.stopCamera();
        this._calibStarted = false;

        const station = this.getStation();
        const stationResults = station.getResults();
        const bio = station.bio.getSummary(this.anthro);

        if (this.currentStation === 'sitToStand') {
            this.sitToStandCompleted = true;
            this.sitToStandResults = stationResults;
            this.bioSitToStand = bio;
        } else {
            this.seatedRowCompleted = true;
            this.seatedRowResults = stationResults;
            this.bioSeatedRow = bio;
        }

        // Detailed analysis only at the end: both stations done -> straight to the report
        this.setState(this.sitToStandCompleted && this.seatedRowCompleted ? 'FINAL_RESULTS' : 'STATION_RESULTS');
    }

    // ========== STATION RESULTS ==========
    renderStationResults() {
        const isWB = this.currentStation === 'sitToStand';
        const results = isWB ? this.sitToStandResults : this.seatedRowResults;
        const otherKey = isWB ? 'seatedRow' : 'sitToStand';
        const other = STATIONS[otherKey];
        const lr = !isWB ? `<p class="lr-line">L ${this.seatedRow.armCounts.L} · R ${this.seatedRow.armCounts.R}</p>` : '';
        this.container.innerHTML = `
            <div class="screen results-screen">
                ${this.stepperHTML()}
                <img class="station-icon station-icon-lg" src="${STATIONS[this.currentStation].icon}" alt="" width="96" height="96">
                <h2 class="icon-heading">${ICONS.trophy}<span>${STATIONS[this.currentStation].name.toUpperCase()} COMPLETE</span></h2>
                <div class="big-score"><span class="big-number">${results.reps}</span><span class="big-label">REPS</span></div>
                ${lr}
                ${results.manualStop ? `<p class="manual-stop-note">Stopped manually — ${results.elapsedTime}s</p>` : ''}
                <p class="next-hint">Your full performance report appears after both stations.</p>
                <div class="form-actions">
                    <button class="btn btn-primary btn-large" id="btnNextStation">NEXT: ${other.name}</button>
                    <button class="btn btn-secondary" id="btnRedo">Redo station</button>
                    <button class="btn btn-secondary" id="btnDashboard">Dashboard</button>
                    ${this.debugMode ? '<button class="btn btn-link" id="btnFrameLog">Download frame log (CSV)</button>' : ''}
                </div>
            </div>`;
        if (document.getElementById('btnFrameLog')) document.getElementById('btnFrameLog').onclick = () => this.downloadFrameLog();
        document.getElementById('btnNextStation').onclick = () => { this.currentStation = otherKey; this.setState('INSTRUCTIONS'); };
        document.getElementById('btnDashboard').onclick = () => this.setState('CHALLENGE_DASHBOARD');
        document.getElementById('btnRedo').onclick = async () => {
            if (!await this.confirmModal(`Redo ${STATIONS[this.currentStation].name}?`, 'The current result for this station will be replaced.', 'Redo')) return;
            if (isWB) { this.sitToStandCompleted = false; this.sitToStandResults = null; this.bioSitToStand = null; }
            else { this.seatedRowCompleted = false; this.seatedRowResults = null; this.bioSeatedRow = null; }
            this.getStation().reset();
            this.setState('INSTRUCTIONS');
        };
    }

    // ========== FINAL RESULTS ==========
    renderFinalResults() {
        const totalScore = (this.sitToStandResults?.reps || 0) + (this.seatedRowResults?.reps || 0);
        const sessionResult = this.results.buildSessionResult(this.participant, this.sitToStandResults, this.seatedRowResults);
        const profile = this.results.getFitnessProfile(sessionResult);
        const stsR = this.sitToStandResults, rowR = this.seatedRowResults;
        const wb = this.bioSitToStand, sp = this.bioSeatedRow, mass = this.anthro.massKg;
        const insights = BiomechInsights.generate(wb, sp);
        const when = new Date(sessionResult.timestamp);
        const F = BiomechView.f;

        const timing = (r, extra = '') => `
            <details class="bio-details"><summary>View detailed metrics</summary><div class="results-metrics">
                <div class="metric-card"><span class="metric-title">Elapsed time</span><span class="metric-val">${r.elapsedTime}s</span></div>
                <div class="metric-card"><span class="metric-title">Avg rep time</span><span class="metric-val">${r.averageRepTime}s</span></div>
                <div class="metric-card"><span class="metric-title">Fastest rep</span><span class="metric-val">${r.fastestRep}s</span></div>
                <div class="metric-card"><span class="metric-title">Slowest rep</span><span class="metric-val">${r.slowestRep}s</span></div>
                <div class="metric-card"><span class="metric-title">Consistency</span><span class="metric-val">${r.consistency}</span></div>${extra}
            </div></details>`;

        const wbHasData = wb && wb.session && wb.validReps > 0;
        const spHasData = sp && sp.session && sp.pulls.length > 0;

        const wbSection = `
            <section class="report-section report-card" id="secWB">
                <h3 class="section-title"><img class="station-icon" src="${STATIONS.sitToStand.icon}" alt="" width="40" height="40"> WALL BALLS ANALYSIS <span class="section-reps">${stsR?.reps || 0} reps</span></h3>
                ${wbHasData ? `
                <div class="bio-tiles">${BiomechView.wallBallsTiles(wb, mass)}</div>
                ${BiomechView.wallBallsExtra(wb, mass)}
                <div class="chart-grid">
                    <div class="bio-chart-wrap chart-wide"><div class="bio-chart-title"><span>Head height over 30 s (STAND / SIT lines, rep markers)</span></div><canvas id="cWbHead" class="bio-chart"></canvas></div>
                    <div class="bio-chart-wrap"><div class="bio-chart-title"><span>Mean power per rep (${mass ? 'W' : 'W/kg'})</span><span class="bio-legend"><span class="lg lg-trend">trend</span></span></div><canvas id="cWbPower" class="bio-chart"></canvas></div>
                    <div class="bio-chart-wrap"><div class="bio-chart-title"><span>Reps per 10 s</span></div><canvas id="cWb10" class="bio-chart"></canvas></div>
                </div>
                <details class="bio-details"><summary>Per-rep table</summary><div class="bio-table-wrap">${BiomechView.wallBallsTable(wb, mass)}</div></details>`
                : '<p class="bio-empty">No valid reps were recorded, so there is nothing to analyse for this station.</p>'}
                ${timing(stsR)}
            </section>`;

        const spSection = `
            <section class="report-section report-card" id="secSP">
                <h3 class="section-title"><img class="station-icon" src="${STATIONS.seatedRow.icon}" alt="" width="40" height="40"> SLED PULL ANALYSIS <span class="section-reps">${rowR?.reps || 0} pulls</span></h3>
                ${spHasData ? `
                <div class="bio-tiles">${BiomechView.sledPullTiles(sp)}</div>
                ${BiomechView.sledPullExtra(sp)}
                <div class="chart-grid">
                    <div class="bio-chart-wrap chart-wide"><div class="bio-chart-title"><span>L / R hand position over 30 s (✔ counted, ✖ rejected)</span><span class="bio-legend"><span class="lg lg-L">L</span><span class="lg lg-R">R</span></span></div><canvas id="cSpTime" class="bio-chart"></canvas></div>
                    <div class="bio-chart-wrap"><div class="bio-chart-title"><span>Hand path per pull (m)</span><span class="bio-legend"><span class="lg lg-L">L</span><span class="lg lg-R">R</span></span></div><canvas id="cSpPath" class="bio-chart"></canvas></div>
                    <div class="bio-chart-wrap"><div class="bio-chart-title"><span>Mean pull velocity (m/s) with trend</span></div><canvas id="cSpVel" class="bio-chart"></canvas></div>
                </div>
                <details class="bio-details"><summary>Per-pull table</summary><div class="bio-table-wrap">${BiomechView.sledPullTable(sp)}</div></details>`
                : '<p class="bio-empty">No counted pulls were recorded, so there is nothing to analyse for this station.</p>'}
                ${timing(rowR, rowR?.averageReach ? `<div class="metric-card"><span class="metric-title">Avg reach</span><span class="metric-val">${rowR.averageReach}× torso</span></div>` : '')}
            </section>`;

        this.container.innerHTML = `
            <div class="screen final-results-screen report">
                ${this.stepperHTML()}
                <h2>PERFORMANCE REPORT</h2>
                <div class="report-grid">
                    <section class="report-card">
                        <h3 class="section-title">SUMMARY</h3>
                        <p class="report-meta"><strong>${esc(this.participant.nickname)}</strong>${this.participant.age ? ` · age ${esc(this.participant.age)}` : ''}<br>${esc(when.toLocaleDateString())} ${esc(when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</p>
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
                    </section>
                    <section class="report-card">
                        <h3 class="section-title">KEY INSIGHTS</h3>
                        <ul class="insight-list">${insights.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
                        <p class="bio-foot">Automatic, rule-based observations from camera estimates. They describe this session only.</p>
                    </section>
                </div>
                ${wbSection}
                ${spSection}
                <section class="report-card report-section">
                    <h3 class="section-title">ABOUT THESE NUMBERS</h3>
                    ${BiomechView.glossary()}
                    <p class="bio-foot">${BIOMECH_FOOTNOTE}</p>
                </section>
                <div class="form-actions report-actions no-print">
                    <button class="btn btn-primary" id="btnSave">SAVE RESULTS</button>
                    <button class="btn btn-secondary" id="btnPrint">PRINT / SAVE PDF</button>
                    <button class="btn btn-secondary" id="btnJson">DOWNLOAD DATA (JSON)</button>
                    <button class="btn btn-secondary" id="btnNew">NEW CHALLENGE</button>
                </div>
                ${this.footerHTML()}
            </div>`;

        const drawCharts = () => {
            if (wbHasData) {
                BiomechView.headTrace(document.getElementById('cWbHead'), wb);
                BiomechView.wbPowerBars(document.getElementById('cWbPower'), wb, mass);
                BiomechView.per10Bars(document.getElementById('cWb10'), wb.per10s);
            }
            if (spHasData) {
                BiomechView.handTimeline(document.getElementById('cSpTime'), sp);
                BiomechView.spPathBars(document.getElementById('cSpPath'), sp);
                BiomechView.spVelBars(document.getElementById('cSpVel'), sp);
            }
        };
        drawCharts();
        window.onresize = drawCharts;

        document.getElementById('btnSave').onclick = () => {
            this.results.saveChallengeResult(sessionResult, BiomechExport.flatten(wb, sp));
            // Biomech goes ONLY to its own localStorage key (never Sheets / results records)
            BiomechStore.save(sessionResult.timestamp, wb, sp, this.anthro);
            const b = document.getElementById('btnSave');
            b.disabled = true;
            b.innerHTML = `${ICONS.check} SAVED`;
        };
        document.getElementById('btnPrint').onclick = () => this.printReport();
        document.getElementById('btnJson').onclick = () => this.downloadJson(sessionResult, wb, sp, insights);
        document.getElementById('btnNew').onclick = () => this.setState('HOME');
    }

    printReport() {
        // Charts become images for printing; details sections are opened
        document.querySelectorAll('.report .print-img').forEach(i => i.remove());
        document.querySelectorAll('.report canvas.bio-chart').forEach(c => {
            const img = new Image();
            img.className = 'print-img';
            // Charts use light strokes, so give the image a dark panel to stay readable on white paper
            const o = document.createElement('canvas');
            o.width = c.width; o.height = c.height;
            const x = o.getContext('2d');
            x.fillStyle = '#0a0e1f';
            x.fillRect(0, 0, o.width, o.height);
            x.drawImage(c, 0, 0);
            img.src = o.toDataURL('image/png');
            c.after(img);
        });
        document.querySelectorAll('.report details').forEach(d => { d.open = true; });
        setTimeout(() => window.print(), 80);
    }

    downloadJson(sessionResult, wb, sp, insights) {
        const data = {
            app: CONFIG.app.name, version: CONFIG.app.version, exportedAt: new Date().toISOString(),
            results: sessionResult, anthropometrics: this.anthro, insights,
            biomechanics: { wallBalls: wb, sledPull: sp }
        };
        const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `silver-hyrox-${(this.participant.nickname || 'session').replace(/[^a-z0-9_-]+/gi, '_')}-${sessionResult.timestamp.slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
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
    playCountdownSound() { this.playTone(CONFIG.sounds.countdownFrequency, CONFIG.sounds.countdownDuration); }
    playGoSound() { this.playTone(CONFIG.sounds.goFrequency, CONFIG.sounds.goDuration); }
    playWarningSound() { this.playTone(CONFIG.sounds.warningFrequency, CONFIG.sounds.warningDuration); }
    playCompleteSound() { this.playTone(1200, 300); setTimeout(() => this.playTone(1500, 400), 200); }
}

// Init
const app = new App();
window.app = app;
