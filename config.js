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
        version: '1.3.0'
    },

    // Spoken prompts during Wall Balls calibration (speechSynthesis; skipped if unsupported or sound is off)
    voicePrompts: true,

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
        seatedMinMs: 3000,         // step 1 never shorter than this (visible 3-2-1)
        seatedRecordMs: 1500,      // head/shoulder recorded over the last part of step 1
        seatedMaxMs: 8000,         // step 1 may extend this long until the head is detected
        standDetectFrac: 0.04,     // head must rise this much (fraction of frame height) = "stood up"
        standRecordMs: 1000,       // record this long once the stand is detected
        standPercentile: 0.20,     // standing height = 20th percentile of headY (the highest values)
        calibTimeoutMs: 12000,     // step 2 timeout
        sitBackMaxMs: 4000,        // step 3 maximum
        minRangeFrac: 0.04,        // seated - standing head height must be at least this
        topTolerance: 0.35,        // reaching 65% of the way up counts
        bottomTolerance: 0.30,     // re-arm in the lower 30% band
        statePersistenceMs: 100,
        minRepIntervalMs: 600,
        adaptLines: true,
        adaptAlpha: 0.2,
        nearMissLowering: true,    // 2 consecutive near-miss rises lower the standing line
        nearMissAlpha: 0.5,
        maxLoweringFrac: 0.30,     // total lowering capped at 30% of the calibrated range
        noseMinVis: 0.4
    },

    // STATION 2 - Sled Pull (front-facing, alternating hands). App state key stays `seatedRow`.
    sledPull: {
        durationSeconds: 30,
        armsCheckMs: 1000,         // arms check window
        armsCheckPass: 0.70,       // share of frames with all 6 joints visible
        armsCheckMaxMs: 6000,      // proceed anyway after this
        normWindowMs: 2500,        // rolling self-normalisation window per hand per cue
        cueWeights: { upperArm: 0.35, depth: 0.25, size: 0.20, drop: 0.20 },
        cueMinRange: { upperArm: 0.08, depth: 0.04, size: 0.03, drop: 0.08 },
        cueMinVis: 0.35,
        backThresh: 0.60,          // p >= this = pulled back (counts)
        forwardThresh: 0.40,       // p <= this = reset forward
        holdMs: 50,
        minWristMove: 0.08,        // x shoulder width
        minDepthMove: 0.03,        // metres
        minUpperArmMove: 0.06,     // x shoulder width
        minPullIntervalMs: 300,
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
            headroomMin: 0.18,              // seated nose.y (portrait stream gives more room)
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
