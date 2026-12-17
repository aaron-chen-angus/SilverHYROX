/**
 * Silver HYROX Home Challenge - Configuration
 *
 * These values are initial engineering parameters.
 * They REQUIRE testing and tuning with real participants.
 * Adjust thresholds based on observed performance in your environment.
 */
const CONFIG = {
    // Application metadata
    app: {
        name: 'Silver HYROX Home Challenge',
        altName: 'Silver Fitness Home Challenge', // Trademark-safe alternative
        version: '1.1.0'
    },

    // Google Sheets integration
    // Set this to your Google Apps Script Web App URL to enable auto-export
    googleSheetsWebhookUrl: 'https://script.google.com/macros/s/AKfycbzWW81mQpeOfr8cyGVDIzhRJTMaJSgQ9tPCI1NbeUUkb4J6L2DutQ61-jNnvoQ6PF2-/exec',

    // MediaPipe Pose Landmarker settings
    pose: {
        // 2 poses so we can lock onto ONE subject and ignore bystanders
        numPoses: 2,
        detectionConfidence: 0.60,
        presenceConfidence: 0.60,
        trackingConfidence: 0.60,
        // 'lite' (default, fastest) | 'full' (better arm accuracy, slower)
        modelVariant: 'lite',
        modelPaths: {
            lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
            full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task'
        }
    },

    // STATION 1 (key kept as `wallBalls`; state key in app stays `sitToStand`)
    wallBalls: {
        durationSeconds: 30,
        // Hip/shoulder rise (proportion of seated torso length) to count as standing
        hipRiseThreshold: 0.15,
        // State persistence (ms) - prevents jitter-based false reps
        statePersistenceMs: 200,
        // Calibration duration (ms)
        calibrationDurationMs: 2000,
        // Arms-overhead gate
        armsUpTorsoRatio: 0.35,   // wrist must be this many torso-lengths above the shoulder
        armsUpHoldMs: 120,        // arms must stay up this long
        minShoulderFlexion: 140   // degrees (elbow fallback); 180 = straight overhead
    },

    // STATION 2 (key kept as `sledPull`; state key in app stays `seatedRow`)
    sledPull: {
        durationSeconds: 30,
        calibrationDurationMs: 2000,
        minExtensionAngle: 145,   // default elbow angle for "arm straight" (deg)
        minReachNorm: 0.80,       // forward reach / calibrated max reach to count as extended
        pulledReachNorm: 0.40,    // reach below this = pulled back
        flexAngle: 100,           // elbow angle at or below this = pulled back (deg)
        extendHoldMs: 80,         // extension must be held this long
        minPullIntervalMs: 350,   // per arm
        requireAlternation: false,
        // Guard: calibrated max reach is never smaller than this x torso length
        // (stops a participant who did not reach during calibration from making reach trivially easy)
        minCalibReachTorsoRatio: 0.6,
        // Optional virtual load (newtons). If set, biomechanics also shows P = F * v_mean.
        virtualResistanceN: null
    },

    // Tracking settings
    tracking: {
        // One-Euro filter (applied to image AND world landmarks).
        // Image coordinates are filtered in pixel units and world coordinates in mm,
        // so `beta` acts on real speed rather than on 0..1 normalised units.
        oneEuro: { minCutoff: 1.2, beta: 0.08, dCutoff: 1.0 },
        // Warning after this many ms without the locked subject
        lostWarningMs: 750,
        // Critical loss threshold
        lostCriticalMs: 2000,
        // Max normalised hip-midpoint jump when matching the locked subject between frames
        lockMaxJump: 0.30,
        // Minimum visibility for a landmark to be drawn
        drawMinVisibility: 0.35
    },

    // Positional check (runs before START; lenient)
    positioning: {
        windowMs: 1000,           // rolling window
        passFraction: 0.70,       // required share of passing frames in the window
        minWindowSpanMs: 600,     // window must hold at least this much data
        startAnywayMs: 6000,      // show "Start anyway" after this long without READY
        minVisibility: 0.5,
        wallBalls: {
            sizeMin: 0.28, sizeMax: 0.80,     // nose -> lowest visible ankle/knee, fraction of frame height
            headroomMin: 0.18,                // seated nose.y
            hipXMin: 0.12, hipXMax: 0.88,
            sideOnMax: 0.6,                   // |Lshoulder.x - Rshoulder.x| / torso2D (warn only)
            lightingMin: 0.6,                 // mean landmark visibility (warn only)
            box: { x0: 0.12, x1: 0.88, y0: 0.14, y1: 0.97 }
        },
        sledPull: {
            noseHipMin: 0.18,                 // nose -> hip, fraction of frame height
            hipXMin: 0.10, hipXMax: 0.90,
            frontSpaceTorso: 0.9,             // shoulder -> frame edge (facing dir) >= this x torso2D
            sideOnMax: 0.6,
            lightingMin: 0.6,
            box: { x0: 0.10, x1: 0.90, y0: 0.18, y1: 0.80 }
        }
    },

    // Countdown settings
    countdown: {
        durationSeconds: 3
    },

    // Sound settings
    sounds: {
        enabled: true,
        repBeepFrequency: 800,
        repBeepDuration: 100,
        countdownFrequency: 600,
        countdownDuration: 200,
        goFrequency: 1000,
        goDuration: 400,
        warningFrequency: 500,
        warningDuration: 300,
        completeFrequency: 1200,
        completeDuration: 600,
        noRepFrequency: 260,
        noRepDuration: 220
    },

    // Visual design
    ui: {
        defaultFitMode: 'contain', // 'contain' = operator sees exactly what the model sees
        buttonMinHeight: '48px'
    },

    // Age bands for future normative data
    ageBands: {
        // Currently empty - do NOT fabricate normative values
        sitToStand: [],
        seatedRow: []
    },

    // Landmark indices (MediaPipe Pose)
    landmarks: {
        NOSE: 0,
        LEFT_SHOULDER: 11,
        RIGHT_SHOULDER: 12,
        LEFT_ELBOW: 13,
        RIGHT_ELBOW: 14,
        LEFT_WRIST: 15,
        RIGHT_WRIST: 16,
        LEFT_HIP: 23,
        RIGHT_HIP: 24,
        LEFT_KNEE: 25,
        RIGHT_KNEE: 26,
        LEFT_ANKLE: 27,
        RIGHT_ANKLE: 28
    }
};
