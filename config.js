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
        version: '1.2.0'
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

    // STATION 1 - Wall Balls (front-facing, head-height counting). App state key stays `sitToStand`.
    wallBalls: {
        durationSeconds: 30,
        seatedHoldMs: 1500,        // seated calibration: record this long
        standHoldMs: 1000,         // standing calibration: record this long
        standDetectFrac: 0.05,     // head must rise this much (fraction of frame height) to count as "standing up"
        standStableStd: 0.008,     // head y std-dev over 0.6 s must be below this
        calibTimeoutMs: 10000,     // give up waiting for the stand
        minRangeFrac: 0.06,        // seated - standing head height must be at least this
        topTolerance: 0.15,        // reaching 85% of standing height counts
        bottomTolerance: 0.15,
        statePersistenceMs: 120,
        minRepIntervalMs: 600,
        adaptLines: true,
        adaptAlpha: 0.2,
        adaptClamp: 0.2
    },

    // STATION 2 - Sled Pull (front-facing, alternating hands). App state key stays `seatedRow`.
    sledPull: {
        durationSeconds: 30,
        calibHoldMs: 1500,
        calibTimeoutMs: 8000,
        cueWeights: { height: 0.45, depth: 0.35, size: 0.20 },
        sizeBackRatio: 0.70,
        forwardThresh: 0.70,
        backThresh: 0.35,
        holdMs: 60,
        otherHandMin: 0.45,
        simultaneousWindowMs: 250, // two pulls finishing within this window = "both hands together"
        requireAlternation: true,
        minPullIntervalMs: 300,
        adaptRefs: true,
        adaptAlpha: 0.15,
        adaptClamp: 0.25,
        virtualResistanceN: null
    },

    // Tracking settings
    tracking: {
        // One-Euro filter (applied to image AND world landmarks).
        oneEuro: { minCutoff: 1.2, beta: 0.08, dCutoff: 1.0 },
        lostWarningMs: 750,
        lostCriticalMs: 2000,
        lockMaxJump: 0.30,
        drawMinVisibility: 0.35
    },

    // Positional check (front-facing, lenient; runs before START)
    positioning: {
        windowMs: 1000,
        passFraction: 0.70,
        minWindowSpanMs: 600,
        startAnywayMs: 6000,
        minVisibility: 0.5,
        wallBalls: {
            sizeMin: 0.25, sizeMax: 0.75,   // nose -> lowest visible ankle/knee, fraction of frame height
            headroomMin: 0.22,              // seated nose.y
            hipXMin: 0.15, hipXMax: 0.85,
            facingMin: 0.40,                // shoulder width px / torso px (warn only)
            lightingMin: 0.6,               // mean visibility (warn only)
            box: { x0: 0.18, x1: 0.82, y0: 0.20, y1: 0.97 }
        },
        sledPull: {
            noseHipMin: 0.15,               // nose -> hip-mid, fraction of frame height
            headroomMin: 0.08,
            hipXMin: 0.15, hipXMax: 0.85,
            facingMin: 0.40,
            lightingMin: 0.6,
            box: { x0: 0.12, x1: 0.88, y0: 0.10, y1: 0.78 }
        }
    },

    // Rule-based report insights (plain-language, non-diagnostic)
    insights: {
        max: 6,
        fatigueDropPct: 15,        // first-3 vs last-3 drop worth mentioning
        fppaDiffDeg: 4,            // L vs R knee FPPA difference
        pathDiffPct: 10,           // hand path asymmetry
        symmetryPct: 15,           // generic L/R symmetry index
        alternationGoodPct: 90,
        alternationLowPct: 80,
        completenessLowPct: 90,    // average rise completeness
        leanHighDeg: 25,           // forward trunk lean
        smoothnessPeaks: 2.5,      // average velocity peaks per rise
        cvHighPct: 25,             // rhythm CV
        trunkRotationDeg: 15,
        partialMin: 2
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
        completeDuration: 600
    },

    // Visual design
    ui: {
        defaultFitMode: 'contain',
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
