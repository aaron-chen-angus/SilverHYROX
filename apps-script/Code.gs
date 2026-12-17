/**
 * Silver HYROX Home Challenge - Google Apps Script (v1.4.0)
 *
 * 1. doPost(e)  Web-app webhook. Appends one row per saved challenge.
 *               Columns A-R are the ORIGINAL 18 columns, unchanged and in the same order.
 *               Columns S onward are NEW (app version + biomechanics). Rows saved by older app
 *               versions simply have blanks there.
 * 2. Dashboard  Menu "Silver HYROX > Build / rebuild dashboard" creates a "Dashboard" tab (KPIs,
 *               filters, ~20 charts, statistical tables) and a hidden "Dash_Calc" helper tab.
 *               It refreshes after every saved row, when a filter changes, or from the menu.
 *
 * Runs on the V8 runtime. Written in ES5 style so it also works on the legacy runtime.
 */

// ===========================================================================
// CONFIGURATION
// ===========================================================================
var HYROX = {
  // Exact tab name of the results sheet. Leave '' to use the FIRST tab that is not Dashboard / Dash_Calc.
  DATA_SHEET_NAME: '',
  DASH: 'Dashboard',
  CALC: 'Dash_Calc',
  NAVY: '#0a0e1f', PANEL: '#1a1f3a', PANEL2: '#232a4d', CYAN: '#00e5ff', CORAL: '#ff6b57',
  GREEN: '#4cdf7c', GOLD: '#ffd700', TEXT: '#e8ecf0', MUTED: '#9aa4c4'
};

// Original 18 columns (A-R). DO NOT reorder or rename.
var BASE_COLS = [
  'timestamp', 'nickname', 'gender', 'age', 'totalScore',
  'stsReps', 'stsElapsed', 'stsAvgRepTime', 'stsFastestRep', 'stsSlowestRep', 'stsConsistency',
  'rowReps', 'rowElapsed', 'rowAvgRepTime', 'rowFastestRep', 'rowSlowestRep', 'rowConsistency', 'rowAvgReach'
];

// NEW columns (S onward). Same order as BIOMECH_EXPORT_KEYS in biomech.js.
var EXT_COLS = [
  'appVersion', 'schemaVersion', 'modelVariant', 'wbScaleMPerPx', 'spScaleMPerPx',
  'wbPartial', 'wbCompletenessPct', 'wbSitDepthPct', 'wbRiseTimeS', 'wbLowerTimeS', 'wbCycleTimeS',
  'wbHeadDispM', 'wbHipRiseM', 'wbRiseVelMps', 'wbPeakVelMps', 'wbPowerMeanWkg', 'wbPowerBestWkg', 'wbPowerPeakWkg',
  'wbKneeRomL', 'wbKneeRomR', 'wbHipRomL', 'wbHipRomR', 'wbTrunkLeanDeg', 'wbTrunkLatDeg', 'wbFppaL', 'wbFppaR',
  'wbShiftCm', 'wbSwayCm', 'wbSmoothPeaks', 'wbFatiguePowerPct', 'wbFatigueVelPct', 'wbRhythmCvPct',
  'wbSymKneePct', 'wbSymHipPct', 'wbSymFppaPct', 'wbReps0to10', 'wbReps10to20', 'wbReps20to30', 'wbEquationPowerW',
  'spPullsL', 'spPullsR', 'spAlternationPct', 'spPullTimeS', 'spResetTimeS', 'spPathM', 'spDepthExcM', 'spVertExcM',
  'spAmplitudeM', 'spVelMps', 'spPeakVelMps', 'spElbowRomL', 'spElbowRomR', 'spShoRomL', 'spShoRomR',
  'spTrunkRotDeg', 'spTrunkLatDeg', 'spCadencePpm', 'spRhythmCvPct', 'spTimingSymPct',
  'spSymCountPct', 'spSymPathPct', 'spSymVelPct', 'spSymElbowPct', 'spSymShoPct',
  'spFatigueVelPct', 'spFatiguePathPct', 'spPulls0to10', 'spPulls10to20', 'spPulls20to30'
];
var ALL_COLS = BASE_COLS.concat(EXT_COLS);
var TEXT_COLS = { timestamp: 1, nickname: 1, gender: 1, stsConsistency: 1, rowConsistency: 1, appVersion: 1, modelVariant: 1 };

// ===========================================================================
// WEBHOOK
// ===========================================================================
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var data = JSON.parse(e.postData.contents);
    var sheet = getDataSheet_();
    ensureHeaders_(sheet);

    var row = ALL_COLS.map(function (k) { return cellValue_(k, data); });
    sheet.appendRow(row);

    // The dashboard must never make a save fail.
    try { refreshDashboard_(); } catch (err) { console.error('Dashboard refresh failed: ' + err); }

    return json_({ status: 'success' });
  } catch (error) {
    return json_({ status: 'error', message: error.toString() });
  } finally {
    try { lock.releaseLock(); } catch (x) { /* not held */ }
  }
}

function doGet(e) {
  return ContentService.createTextOutput('Silver HYROX webhook is active (v1.4.0).')
    .setMimeType(ContentService.MimeType.TEXT);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Same defaults as the original script for the 18 base columns; blank for everything else. */
function cellValue_(key, data) {
  var v = data[key];
  if (key === 'timestamp') return v || new Date().toISOString();
  if (key === 'totalScore' || key === 'stsReps' || key === 'rowReps') return v || 0;
  if (v === undefined || v === null) return '';
  return v;
}

function getDataSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (HYROX.DATA_SHEET_NAME) {
    var named = ss.getSheetByName(HYROX.DATA_SHEET_NAME);
    if (named) return named;
  }
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var n = sheets[i].getName();
    if (n !== HYROX.DASH && n !== HYROX.CALC) return sheets[i];
  }
  return ss.insertSheet('Results');
}

/**
 * Makes sure row 1 holds a header for every column. Existing headers are never changed;
 * only EMPTY header cells are filled (so the original A-R headers are preserved).
 */
function ensureHeaders_(sheet) {
  var width = ALL_COLS.length;
  if (sheet.getMaxColumns() < width) sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
  var range = sheet.getRange(1, 1, 1, width);
  var hdr = range.getValues()[0];
  var added = [];
  for (var i = 0; i < width; i++) {
    if (hdr[i] === '' || hdr[i] === null) { hdr[i] = ALL_COLS[i]; added.push(i); }
  }
  if (!added.length) return 0;
  range.setValues([hdr]);
  for (var j = 0; j < added.length; j++) {
    var c = sheet.getRange(1, added[j] + 1);
    c.setFontWeight('bold').setBackground(added[j] >= BASE_COLS.length ? '#d9f7fb' : '#eeeeee');
  }
  return added.length;
}

/** Menu action: add any missing headers (S onward) without sending a row. */
function addMissingColumns() {
  var n = ensureHeaders_(getDataSheet_());
  SpreadsheetApp.getUi().alert(n ? ('Added ' + n + ' header(s).') : 'All headers already present.');
}

// ===========================================================================
// MENU AND TRIGGERS
// ===========================================================================
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Silver HYROX')
    .addItem('Build / rebuild dashboard', 'buildDashboard')
    .addItem('Refresh dashboard', 'refreshDashboardMenu')
    .addSeparator()
    .addItem('Add missing data columns', 'addMissingColumns')
    .addToUi();
}

/** Simple trigger: re-run the dashboard when a filter cell (row 6) is edited. */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    var sh = e.range.getSheet();
    if (sh.getName() !== HYROX.DASH) return;
    if (e.range.getRow() === 6 && e.range.getColumn() >= 2 && e.range.getColumn() <= 12) refreshDashboard_();
  } catch (err) { console.error(err); }
}

function refreshDashboardMenu() {
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HYROX.DASH)) { buildDashboard(); return; }
  refreshDashboard_();
  SpreadsheetApp.getActiveSpreadsheet().toast('Dashboard refreshed', 'Silver HYROX', 3);
}

// ===========================================================================
// STATISTICS HELPERS
// ===========================================================================
function toNum_(v) {
  if (v === '' || v === null || v === undefined || v === true || v === false) return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}
function toDate_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' && v) { var d = new Date(v); return isNaN(d.getTime()) ? null : d; }
  return null;
}
function nums_(a) { return a.filter(function (v) { return v !== null && v !== undefined && isFinite(v); }); }
function mean_(a) { a = nums_(a); if (!a.length) return null; return a.reduce(function (s, v) { return s + v; }, 0) / a.length; }
function sd_(a) {
  a = nums_(a); if (a.length < 2) return null;
  var m = mean_(a);
  return Math.sqrt(a.reduce(function (s, v) { return s + (v - m) * (v - m); }, 0) / (a.length - 1));
}
function quantile_(a, q) {
  a = nums_(a).slice().sort(function (x, y) { return x - y; });
  if (!a.length) return null;
  var pos = (a.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}
function min_(a) { a = nums_(a); return a.length ? Math.min.apply(null, a) : null; }
function max_(a) { a = nums_(a); return a.length ? Math.max.apply(null, a) : null; }
function pearson_(xs, ys) {
  var X = [], Y = [];
  for (var i = 0; i < xs.length; i++) {
    if (xs[i] !== null && ys[i] !== null && isFinite(xs[i]) && isFinite(ys[i])) { X.push(xs[i]); Y.push(ys[i]); }
  }
  var n = X.length;
  if (n < 3) return { n: n, r: null };
  var mx = mean_(X), my = mean_(Y), sxy = 0, sxx = 0, syy = 0;
  for (var j = 0; j < n; j++) { sxy += (X[j] - mx) * (Y[j] - my); sxx += (X[j] - mx) * (X[j] - mx); syy += (Y[j] - my) * (Y[j] - my); }
  if (sxx === 0 || syy === 0) return { n: n, r: null };
  return { n: n, r: sxy / Math.sqrt(sxx * syy) };
}
function fmt_(v, d) { return (v === null || v === undefined || !isFinite(v)) ? '\u2014' : Number(v).toFixed(d); }
function col_(rows, key) { return rows.map(function (r) { return r[key]; }); }
function uniq_(a) { var o = {}, out = []; a.forEach(function (v) { if (v !== '' && v !== null && !o[v]) { o[v] = 1; out.push(v); } }); return out; }

var BAND_ORDER = ['<65', '65-74', '75-84', '85+', 'Unknown'];
function ageBand_(a) {
  if (a === null) return 'Unknown';
  if (a < 65) return '<65';
  if (a < 75) return '65-74';
  if (a < 85) return '75-84';
  return '85+';
}
function strength_(r) {
  var a = Math.abs(r);
  var s = a < 0.1 ? 'negligible' : a < 0.3 ? 'weak' : a < 0.5 ? 'moderate' : a < 0.7 ? 'strong' : 'very strong';
  return a < 0.1 ? s : (s + (r > 0 ? ' positive' : ' negative'));
}

// ===========================================================================
// DATA LOADING AND FILTERING
// ===========================================================================
function loadRecords_() {
  var sheet = getDataSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var width = Math.min(ALL_COLS.length, sheet.getMaxColumns());
  var vals = sheet.getRange(2, 1, last - 1, width).getValues();
  var out = [];
  for (var r = 0; r < vals.length; r++) {
    var rec = {};
    for (var i = 0; i < ALL_COLS.length; i++) {
      var k = ALL_COLS[i], v = i < width ? vals[r][i] : '';
      rec[k] = TEXT_COLS[k] ? v : toNum_(v);
    }
    rec._ts = toDate_(vals[r][0]);
    if (!rec._ts && !rec.nickname) continue;
    rec.nickname = rec.nickname === '' ? '(blank)' : String(rec.nickname);
    rec._age = rec.age;
    rec._band = ageBand_(rec.age);
    rec._ver = rec.appVersion ? String(rec.appVersion) : 'legacy';
    rec._gender = rec.gender ? String(rec.gender) : 'unknown';
    rec._pulls = (rec.spPullsL !== null && rec.spPullsR !== null) ? rec.spPullsL + rec.spPullsR : null;
    out.push(rec);
  }
  return out;
}

function readFilters_(dash) {
  var v = dash.getRange('B6:L6').getValues()[0];
  var norm = function (x) { return (x === '' || x === null || x === undefined) ? 'All' : String(x); };
  var from = toDate_(v[0]), to = toDate_(v[2]);
  if (to) to = new Date(to.getTime() + 24 * 3600 * 1000 - 1); // inclusive end of day
  return { from: from, to: to, gender: norm(v[4]), band: norm(v[6]), part: norm(v[8]), ver: norm(v[10]) };
}

function applyFilters_(rows, f, ignoreParticipant) {
  return rows.filter(function (r) {
    if (f.from && (!r._ts || r._ts < f.from)) return false;
    if (f.to && (!r._ts || r._ts > f.to)) return false;
    if (f.gender !== 'All' && r._gender !== f.gender) return false;
    if (f.band !== 'All' && r._band !== f.band) return false;
    if (!ignoreParticipant && f.part !== 'All' && r.nickname !== f.part) return false;
    if (f.ver !== 'All' && r._ver !== f.ver) return false;
    return true;
  });
}

// ===========================================================================
// DASHBOARD: STATIC LAYOUT (run once from the menu)
// ===========================================================================
var TILE_COLS = [2, 4, 6, 8, 10, 12];
var KPI_ROWS = [8, 12];
var TABLE_ROW = 180;

function buildDashboard() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var data = getDataSheet_();
  ensureHeaders_(data);

  var dash = ss.getSheetByName(HYROX.DASH);
  if (!dash) dash = ss.insertSheet(HYROX.DASH, data.getIndex()); // directly AFTER the data tab (R / Shiny read the first tab)
  dash.getCharts().forEach(function (c) { dash.removeChart(c); });
  dash.getRange(1, 1, dash.getMaxRows(), dash.getMaxColumns()).breakApart();
  dash.clear();
  dash.clearConditionalFormatRules();
  var calc = ss.getSheetByName(HYROX.CALC) || ss.insertSheet(HYROX.CALC);

  if (dash.getMaxRows() < 340) dash.insertRowsAfter(dash.getMaxRows(), 340 - dash.getMaxRows());
  if (dash.getMaxColumns() < 14) dash.insertColumnsAfter(dash.getMaxColumns(), 14 - dash.getMaxColumns());

  dash.setHiddenGridlines(true);
  dash.setTabColor(HYROX.CYAN);
  dash.getRange(1, 1, 340, 14).setBackground(HYROX.NAVY).setFontColor(HYROX.TEXT).setFontSize(10).setVerticalAlignment('middle');
  try { dash.getRange(1, 1, 340, 14).setFontFamily('Roboto'); } catch (e) { /* ignore */ }
  dash.setColumnWidth(1, 20);
  for (var c = 2; c <= 13; c++) dash.setColumnWidth(c, 110);
  dash.setColumnWidth(14, 20);
  dash.setFrozenRows(0);

  // Banner
  dash.getRange('B2:M2').merge().setValue('SILVER HYROX  \u2022  ANALYTICS DASHBOARD')
    .setBackground(HYROX.PANEL).setFontColor(HYROX.CYAN).setFontSize(22).setFontWeight('bold')
    .setHorizontalAlignment('center');
  try { dash.getRange('B2').setFontFamily('Orbitron'); } catch (e2) { /* font optional */ }
  dash.setRowHeight(2, 52);
  dash.getRange('B3:M3').merge().setBackground(HYROX.NAVY).setFontColor(HYROX.MUTED).setHorizontalAlignment('center').setFontStyle('italic');

  // Filters (row 5 = labels, row 6 = inputs)
  var labels = { 2: 'FROM DATE', 4: 'TO DATE', 6: 'GENDER', 8: 'AGE BAND', 10: 'PARTICIPANT', 12: 'APP VERSION' };
  Object.keys(labels).forEach(function (k) {
    var col = Number(k);
    dash.getRange(5, col, 1, 2).merge().setValue(labels[k]).setFontColor(HYROX.MUTED).setFontSize(8).setFontWeight('bold').setHorizontalAlignment('center');
    var cell = dash.getRange(6, col, 1, 1);
    cell.setBackground(HYROX.PANEL2).setFontColor(HYROX.CYAN).setFontWeight('bold').setHorizontalAlignment('center')
      .setBorder(true, true, true, true, false, false, HYROX.CYAN, SpreadsheetApp.BorderStyle.SOLID);
    dash.getRange(6, col + 1, 1, 1).setBackground(HYROX.NAVY);
  });
  dash.getRange('B6').setNumberFormat('yyyy-mm-dd').setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  dash.getRange('D6').setNumberFormat('yyyy-mm-dd').setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  dash.getRange('F6').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['All', 'male', 'female', 'other', 'prefer_not_to_say', 'unknown'], true).setAllowInvalid(false).build()).setValue('All');
  dash.getRange('H6').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['All'].concat(BAND_ORDER), true).setAllowInvalid(false).build()).setValue('All');
  dash.getRange('J6').setValue('All');
  dash.getRange('L6').setValue('All');
  dash.getRange('B7:M7').merge().setValue('Leave a filter on "All" (or clear the dates) to include everything. Changing a filter refreshes the dashboard automatically.')
    .setFontColor(HYROX.MUTED).setFontSize(8).setHorizontalAlignment('center');

  // KPI tiles
  KPI_ROWS.forEach(function (r) {
    TILE_COLS.forEach(function (c) {
      dash.getRange(r, c, 1, 2).merge().setFontColor(HYROX.MUTED).setFontSize(8).setFontWeight('bold').setHorizontalAlignment('center');
      dash.getRange(r + 1, c, 1, 2).merge().setFontColor(HYROX.CYAN).setFontSize(22).setFontWeight('bold').setHorizontalAlignment('center');
      dash.getRange(r + 2, c, 1, 2).merge().setFontColor(HYROX.MUTED).setFontSize(8).setHorizontalAlignment('center');
      dash.getRange(r, c, 3, 2).setBackground(HYROX.PANEL)
        .setBorder(true, true, true, true, false, false, '#2f3a73', SpreadsheetApp.BorderStyle.SOLID);
    });
    dash.setRowHeight(r + 1, 40);
  });

  // Section headers
  var sections = [[16, 'PERFORMANCE OVERVIEW'], [65, 'WALL BALLS \u2022 BIOMECHANICS'], [114, 'SLED PULL \u2022 BIOMECHANICS'],
    [147, 'COHORT COMPOSITION & DATA QUALITY'], [TABLE_ROW, 'STATISTICAL SUMMARY']];
  sections.forEach(function (s) {
    dash.getRange(s[0], 2, 1, 12).merge().setValue(s[1]).setBackground(HYROX.PANEL).setFontColor(HYROX.CYAN)
      .setFontWeight('bold').setFontSize(12).setHorizontalAlignment('left');
  });

  calc.hideSheet();
  ss.setActiveSheet(dash);
  refreshDashboard_();
  ss.toast('Dashboard built', 'Silver HYROX', 4);
}

// ===========================================================================
// DASHBOARD: REFRESH
// ===========================================================================
function refreshDashboard_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var dash = ss.getSheetByName(HYROX.DASH);
  if (!dash) return;
  var calc = ss.getSheetByName(HYROX.CALC) || ss.insertSheet(HYROX.CALC);

  var all = loadRecords_();
  updateFilterLists_(dash, all);
  var f = readFilters_(dash);
  var rows = applyFilters_(all, f, false);
  var cohort = applyFilters_(all, f, true);
  var tz = ss.getSpreadsheetTimeZone();

  dash.getRange('B3').setValue('Showing ' + rows.length + ' of ' + all.length + ' sessions  \u2022  last refreshed ' +
    Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'));

  writeKpis_(dash, rows, all);
  var blocks = writeCalc_(calc, rows, tz);
  drawCharts_(dash, calc, blocks);
  writeTables_(dash, rows, cohort, all, f);
}

function updateFilterLists_(dash, all) {
  var people = uniq_(all.map(function (r) { return r.nickname; })).sort();
  var versions = uniq_(all.map(function (r) { return r._ver; })).sort();
  var rule = function (list) {
    return SpreadsheetApp.newDataValidation().requireValueInList(['All'].concat(list), true).setAllowInvalid(true).build();
  };
  dash.getRange('J6').setDataValidation(rule(people.slice(0, 480)));
  dash.getRange('L6').setDataValidation(rule(versions));
}

// ---------------------------------------------------------------------------
// KPI tiles
// ---------------------------------------------------------------------------
function writeKpis_(dash, rows, all) {
  var people = uniq_(rows.map(function (r) { return r.nickname; })).length;
  var tot = col_(rows, 'totalScore'), wb = col_(rows, 'stsReps'), sp = col_(rows, 'rowReps');
  var best = null;
  rows.forEach(function (r) { if (r.totalScore !== null && (best === null || r.totalScore > best.totalScore)) best = r; });
  var kneeL = mean_(col_(rows, 'wbKneeRomL')), kneeR = mean_(col_(rows, 'wbKneeRomR'));
  var kpis = [
    ['SESSIONS', String(rows.length), 'of ' + all.length + ' in the sheet'],
    ['PARTICIPANTS', String(people), people ? fmt_(rows.length / people, 1) + ' sessions each' : ''],
    ['MEAN TOTAL SCORE', fmt_(mean_(tot), 1), 'SD ' + fmt_(sd_(tot), 1) + ' \u2022 median ' + fmt_(quantile_(tot, 0.5), 1)],
    ['WALL BALLS \u2022 MEAN REPS', fmt_(mean_(wb), 1), 'best ' + fmt_(max_(wb), 0) + ' \u2022 SD ' + fmt_(sd_(wb), 1)],
    ['SLED PULL \u2022 MEAN REPS', fmt_(mean_(sp), 1), 'best ' + fmt_(max_(sp), 0) + ' \u2022 SD ' + fmt_(sd_(sp), 1)],
    ['BEST TOTAL SCORE', best ? String(best.totalScore) : '\u2014', best ? (best.nickname + (best._age !== null ? ' (' + best._age + ')' : '')) : ''],
    ['MEAN RISE POWER', fmt_(mean_(col_(rows, 'wbPowerMeanWkg')), 2), 'W/kg \u2022 n=' + nums_(col_(rows, 'wbPowerMeanWkg')).length],
    ['KNEE ROM  L / R', kneeL === null ? '\u2014' : fmt_(kneeL, 0) + ' / ' + fmt_(kneeR, 0), 'degrees (3D)'],
    ['MEAN PULL VELOCITY', fmt_(mean_(col_(rows, 'spVelMps')), 2), 'm/s \u2022 peak ' + fmt_(mean_(col_(rows, 'spPeakVelMps')), 2)],
    ['PULL CADENCE', fmt_(mean_(col_(rows, 'spCadencePpm')), 0), 'pulls/min \u2022 L ' + fmt_(mean_(col_(rows, 'spPullsL')), 1) + ' R ' + fmt_(mean_(col_(rows, 'spPullsR')), 1)],
    ['RISE POWER FATIGUE', fmt_(mean_(col_(rows, 'wbFatiguePowerPct')), 1) + (mean_(col_(rows, 'wbFatiguePowerPct')) === null ? '' : '%'), 'first 3 vs last 3 reps'],
    ['HAND ALTERNATION', fmt_(mean_(col_(rows, 'spAlternationPct')), 0) + (mean_(col_(rows, 'spAlternationPct')) === null ? '' : '%'), 'informational only']
  ];
  kpis.forEach(function (k, i) {
    var r = KPI_ROWS[Math.floor(i / 6)], c = TILE_COLS[i % 6];
    dash.getRange(r, c).setValue(k[0]);
    dash.getRange(r + 1, c).setValue(k[1]);
    dash.getRange(r + 2, c).setValue(k[2]);
  });
}

// ---------------------------------------------------------------------------
// Helper blocks in Dash_Calc (charts read from here)
// ---------------------------------------------------------------------------
function Blocks_(calc) { this.calc = calc; this.col = 1; }
Blocks_.prototype.add = function (header, rows) {
  if (!rows.length) return null;
  var data = [header].concat(rows.map(function (r) { return r.map(function (v) { return v === null || v === undefined ? '' : v; }); }));
  this.calc.getRange(1, this.col, data.length, header.length).setValues(data);
  var b = { col: this.col, nr: data.length, nc: header.length };
  this.col += header.length + 1;
  return b;
};

function groupBy_(rows, fn, order) {
  var g = {};
  rows.forEach(function (r) { var k = fn(r); if (k === null) return; (g[k] = g[k] || []).push(r); });
  var keys = order ? order.filter(function (k) { return g[k]; }) : Object.keys(g).sort();
  return { g: g, keys: keys };
}

function writeCalc_(calc, rows, tz) {
  calc.clear();
  var B = new Blocks_(calc), b = {};
  var cleanPairs = function (xs, ys, x, y) {
    return rows.filter(function (r) { return r[x] !== null && r[y] !== null; }).map(function (r) { return [r[x], r[y]]; });
  };
  var vals = function (key) { return nums_(col_(rows, key)).map(function (v) { return [v]; }); };

  b.hist = B.add(['Total score'], vals('totalScore'));
  var byBand = groupBy_(rows, function (r) { return r._band; }, BAND_ORDER);
  b.band = B.add(['Age band', 'Wall Balls', 'Sled Pull'], byBand.keys.map(function (k) {
    return [k, mean_(col_(byBand.g[k], 'stsReps')), mean_(col_(byBand.g[k], 'rowReps'))];
  }));
  var byGender = groupBy_(rows, function (r) { return r._gender; });
  b.gender = B.add(['Gender', 'Wall Balls', 'Sled Pull', 'Total'], byGender.keys.map(function (k) {
    return [k, mean_(col_(byGender.g[k], 'stsReps')), mean_(col_(byGender.g[k], 'rowReps')), mean_(col_(byGender.g[k], 'totalScore'))];
  }));
  var byDay = groupBy_(rows.filter(function (r) { return r._ts; }), function (r) { return Utilities.formatDate(r._ts, tz, 'yyyy-MM-dd'); });
  b.trend = B.add(['Date', 'Total', 'Wall Balls', 'Sled Pull'], byDay.keys.map(function (k) {
    return [k, mean_(col_(byDay.g[k], 'totalScore')), mean_(col_(byDay.g[k], 'stsReps')), mean_(col_(byDay.g[k], 'rowReps'))];
  }));
  b.days = B.add(['Date', 'Sessions'], byDay.keys.map(function (k) { return [k, byDay.g[k].length]; }));
  b.ageScore = B.add(['Age', 'Total score'], cleanPairs(0, 0, '_age', 'totalScore'));
  b.wbsp = B.add(['Wall Balls reps', 'Sled Pull reps'], cleanPairs(0, 0, 'stsReps', 'rowReps'));
  b.powReps = B.add(['Wall Balls reps', 'Rise power (W/kg)'], cleanPairs(0, 0, 'stsReps', 'wbPowerMeanWkg'));
  b.powBand = B.add(['Age band', 'Mean rise power (W/kg)'], byBand.keys.map(function (k) { return [k, mean_(col_(byBand.g[k], 'wbPowerMeanWkg'))]; })
    .filter(function (r) { return r[1] !== null; }));
  var m = function (k) { return mean_(col_(rows, k)); };
  b.wbJoints = B.add(['Joint (degrees)', 'Left', 'Right'], [['Knee ROM', m('wbKneeRomL'), m('wbKneeRomR')], ['Hip ROM', m('wbHipRomL'), m('wbHipRomR')],
    ['Knee FPPA (+ = inward)', m('wbFppaL'), m('wbFppaR')]].filter(function (r) { return r[1] !== null || r[2] !== null; }));
  b.wbFat = B.add(['Rise power fatigue (%)'], vals('wbFatiguePowerPct'));
  b.per10 = B.add(['Window', 'Wall Balls', 'Sled Pull'], [['0-10 s', m('wbReps0to10'), m('spPulls0to10')], ['10-20 s', m('wbReps10to20'), m('spPulls10to20')],
    ['20-30 s', m('wbReps20to30'), m('spPulls20to30')]].filter(function (r) { return r[1] !== null || r[2] !== null; }));
  b.sym = B.add(['Symmetry index (%, lower = more symmetrical)', 'Mean'], [['WB knee ROM', m('wbSymKneePct')], ['WB hip ROM', m('wbSymHipPct')],
    ['WB knee FPPA', m('wbSymFppaPct')], ['SP pull count', m('spSymCountPct')], ['SP hand path', m('spSymPathPct')], ['SP velocity', m('spSymVelPct')],
    ['SP elbow ROM', m('spSymElbowPct')], ['SP shoulder ROM', m('spSymShoPct')]].filter(function (r) { return r[1] !== null; }));
  b.pullsBand = B.add(['Age band', 'Left pulls', 'Right pulls'], byBand.keys.map(function (k) { return [k, mean_(col_(byBand.g[k], 'spPullsL')), mean_(col_(byBand.g[k], 'spPullsR'))]; })
    .filter(function (r) { return r[1] !== null || r[2] !== null; }));
  b.velPulls = B.add(['Pulls (L+R)', 'Mean pull velocity (m/s)'], cleanPairs(0, 0, '_pulls', 'spVelMps'));
  b.spJoints = B.add(['Joint (degrees)', 'Left', 'Right'], [['Elbow ROM', m('spElbowRomL'), m('spElbowRomR')], ['Shoulder ROM', m('spShoRomL'), m('spShoRomR')]]
    .filter(function (r) { return r[1] !== null || r[2] !== null; }));
  b.cad = B.add(['Cadence (pulls/min)'], vals('spCadencePpm'));
  b.spFat = B.add(['Pull velocity fatigue (%)'], vals('spFatigueVelPct'));

  // Fitness-profile distribution (same thresholds as results.js getFitnessProfile)
  var prof = { lower: { Strong: 0, Good: 0, Developing: 0 }, upper: { Strong: 0, Good: 0, Developing: 0 }, cons: { Strong: 0, Good: 0, Developing: 0 } };
  rows.forEach(function (r) {
    var s = r.stsReps || 0, p = r.rowReps || 0;
    prof.lower[s >= 14 ? 'Strong' : s >= 10 ? 'Good' : 'Developing']++;
    prof.upper[p >= 22 ? 'Strong' : p >= 16 ? 'Good' : 'Developing']++;
    var a = r.stsConsistency || 'N/A', c = r.rowConsistency || 'N/A';
    prof.cons[(a === 'Excellent' && c === 'Excellent') ? 'Strong' : (a !== 'Variable' && c !== 'Variable') ? 'Good' : 'Developing']++;
  });
  b.profile = rows.length ? B.add(['Dimension', 'Strong', 'Good', 'Developing'], [
    ['Lower-body', prof.lower.Strong, prof.lower.Good, prof.lower.Developing],
    ['Upper-body', prof.upper.Strong, prof.upper.Good, prof.upper.Developing],
    ['Consistency', prof.cons.Strong, prof.cons.Good, prof.cons.Developing]]) : null;
  var bands = ['Excellent', 'Good', 'Variable', 'N/A'];
  b.cons = rows.length ? B.add(['Consistency band', 'Wall Balls', 'Sled Pull'], bands.map(function (k) {
    return [k, rows.filter(function (r) { return (r.stsConsistency || 'N/A') === k; }).length, rows.filter(function (r) { return (r.rowConsistency || 'N/A') === k; }).length];
  })) : null;
  return b;
}

// ---------------------------------------------------------------------------
// Charts (rebuilt on each refresh so their ranges always match the data)
// ---------------------------------------------------------------------------
function drawCharts_(dash, calc, b) {
  dash.getCharts().forEach(function (c) { dash.removeChart(c); });
  var L = 2, R = 8;
  var C = HYROX;
  var add = function (block, type, title, row, col, o) {
    o = o || {};
    var ph = dash.getRange(row + 6, col, 1, 6);
    ph.breakApart().clearContent();
    if (!block) { // placeholder
      dash.getRange(row + 6, col, 1, 6).merge().setValue('No data yet for: ' + title).setFontColor(HYROX.MUTED).setHorizontalAlignment('center').setFontStyle('italic');
      return;
    }
    var cb = dash.newChart().setChartType(type)
      .addRange(calc.getRange(1, block.col, block.nr, block.nc)).setNumHeaders(1)
      .setPosition(row, col, 0, 0)
      .setOption('title', title).setOption('width', 650).setOption('height', 300)
      .setOption('backgroundColor', C.NAVY)
      .setOption('titleTextStyle.color', C.CYAN).setOption('titleTextStyle.fontSize', 13)
      .setOption('legend.position', o.noLegend ? 'none' : 'bottom').setOption('legend.textStyle.color', C.TEXT)
      .setOption('hAxis.textStyle.color', C.TEXT).setOption('vAxis.textStyle.color', C.TEXT)
      .setOption('hAxis.titleTextStyle.color', C.MUTED).setOption('vAxis.titleTextStyle.color', C.MUTED)
      .setOption('hAxis.gridlines.color', '#2a3160').setOption('vAxis.gridlines.color', '#2a3160')
      .setOption('colors', o.colors || [C.CYAN, C.CORAL, C.GREEN, C.GOLD]);
    if (o.h) cb.setOption('hAxis.title', o.h);
    if (o.v) cb.setOption('vAxis.title', o.v);
    if (o.bucket) cb.setOption('histogram.bucketSize', o.bucket);
    if (o.stacked) cb.setOption('isStacked', true);
    if (o.trend) {
      cb.setOption('trendlines.0.type', 'linear').setOption('trendlines.0.color', '#ffffff')
        .setOption('trendlines.0.showR2', true).setOption('trendlines.0.visibleInLegend', true).setOption('pointSize', 6);
    }
    if (o.line) cb.setOption('curveType', 'none').setOption('pointSize', 5);
    dash.insertChart(cb.build());
  };
  var T = Charts.ChartType;

  add(b.hist, T.HISTOGRAM, 'Total score distribution', 17, L, { h: 'Total score (reps)', v: 'Sessions', bucket: 2, noLegend: true });
  add(b.band, T.COLUMN, 'Mean reps by age band', 17, R, { h: 'Age band', v: 'Mean reps' });
  add(b.gender, T.COLUMN, 'Mean reps by gender', 33, L, { h: 'Gender', v: 'Mean reps', colors: [C.CYAN, C.CORAL, C.GREEN] });
  add(b.trend, T.LINE, 'Mean score over time', 33, R, { h: 'Date', v: 'Mean reps', line: true });
  add(b.ageScore, T.SCATTER, 'Age vs total score (with linear trend)', 49, L, { h: 'Age (years)', v: 'Total score', trend: true, noLegend: false });
  add(b.wbsp, T.SCATTER, 'Wall Balls vs Sled Pull reps', 49, R, { h: 'Wall Balls reps', v: 'Sled Pull reps', trend: true });

  add(b.powReps, T.SCATTER, 'Rise power vs Wall Balls reps', 66, L, { h: 'Wall Balls reps', v: 'Mean rise power (W/kg)', trend: true });
  add(b.powBand, T.COLUMN, 'Rise power by age band', 66, R, { h: 'Age band', v: 'W/kg', noLegend: true, colors: [C.GREEN] });
  add(b.wbJoints, T.COLUMN, 'Wall Balls: joint ROM and knee alignment (L vs R)', 82, L, { v: 'Degrees', colors: [C.CYAN, C.CORAL] });
  add(b.wbFat, T.HISTOGRAM, 'Rise power fatigue index (first 3 vs last 3 reps)', 82, R, { h: 'Power drop (%)  (negative = improved)', v: 'Sessions', bucket: 10, noLegend: true, colors: [C.CORAL] });
  add(b.per10, T.COLUMN, 'Reps per 10-second window', 98, L, { h: 'Window', v: 'Mean reps / pulls' });
  add(b.sym, T.BAR, 'L/R symmetry indices (lower = more symmetrical)', 98, R, { v: 'Symmetry index (%)', noLegend: true, colors: [C.GOLD] });

  add(b.pullsBand, T.COLUMN, 'Sled Pull: mean pulls by hand and age band', 115, L, { h: 'Age band', v: 'Mean pulls', colors: [C.CYAN, C.CORAL] });
  add(b.velPulls, T.SCATTER, 'Pull velocity vs number of pulls', 115, R, { h: 'Pulls (L+R)', v: 'Mean pull velocity (m/s)', trend: true });
  add(b.spJoints, T.COLUMN, 'Sled Pull: elbow and shoulder ROM (L vs R)', 131, L, { v: 'Degrees', colors: [C.CYAN, C.CORAL] });
  add(b.cad, T.HISTOGRAM, 'Pull cadence distribution', 131, R, { h: 'Pulls per minute', v: 'Sessions', bucket: 5, noLegend: true, colors: [C.GREEN] });

  add(b.profile, T.BAR, 'Fitness profile distribution (sessions)', 148, L, { v: 'Sessions', stacked: true, colors: [C.GREEN, C.CYAN, C.CORAL] });
  add(b.cons, T.COLUMN, 'Rep-time consistency bands', 148, R, { h: 'Band', v: 'Sessions', colors: [C.CYAN, C.CORAL] });
  add(b.days, T.COLUMN, 'Sessions per day', 164, L, { h: 'Date', v: 'Sessions', noLegend: true });
  add(b.spFat, T.HISTOGRAM, 'Pull velocity fatigue index (first 3 vs last 3 pulls)', 164, R, { h: 'Velocity drop (%)  (negative = improved)', v: 'Sessions', bucket: 10, noLegend: true, colors: [C.CORAL] });
}

// ---------------------------------------------------------------------------
// Tables (descriptive statistics, correlations, leaderboard, participant vs cohort, data quality)
// ---------------------------------------------------------------------------
function tableHeader_(dash, row, title, header) {
  dash.getRange(row, 2).setValue(title).setFontColor(HYROX.CYAN).setFontWeight('bold').setFontSize(11);
  var h = dash.getRange(row + 1, 2, 1, header.length);
  h.setValues([header]).setBackground(HYROX.PANEL2).setFontColor(HYROX.CYAN).setFontWeight('bold').setFontSize(9).setHorizontalAlignment('center');
  dash.getRange(row + 1, 2).setHorizontalAlignment('left');
}
function tableBody_(dash, row, rows, width) {
  if (!rows.length) return row;
  var rg = dash.getRange(row, 2, rows.length, width);
  rg.setValues(rows).setFontColor(HYROX.TEXT).setFontSize(9).setHorizontalAlignment('center');
  dash.getRange(row, 2, rows.length, 1).setHorizontalAlignment('left');
  for (var i = 0; i < rows.length; i++) dash.getRange(row + i, 2, 1, width).setBackground(i % 2 ? HYROX.NAVY : '#12172e');
  return row + rows.length;
}

var DESC_VARS = [
  ['Age (years)', '_age', 0], ['Total score', 'totalScore', 1], ['Wall Balls reps', 'stsReps', 1], ['Sled Pull reps', 'rowReps', 1],
  ['WB avg rep time (s)', 'stsAvgRepTime', 2], ['SP avg rep time (s)', 'rowAvgRepTime', 2], ['SP avg reach (x torso)', 'rowAvgReach', 2],
  ['WB rise power (W/kg)', 'wbPowerMeanWkg', 2], ['WB rise velocity (m/s)', 'wbRiseVelMps', 2], ['WB rise completeness (%)', 'wbCompletenessPct', 1],
  ['WB knee ROM L (deg)', 'wbKneeRomL', 1], ['WB knee ROM R (deg)', 'wbKneeRomR', 1], ['WB hip ROM L (deg)', 'wbHipRomL', 1], ['WB hip ROM R (deg)', 'wbHipRomR', 1],
  ['WB trunk lean (deg)', 'wbTrunkLeanDeg', 1], ['WB knee FPPA L (deg)', 'wbFppaL', 1], ['WB knee FPPA R (deg)', 'wbFppaR', 1],
  ['WB fatigue index (%)', 'wbFatiguePowerPct', 1], ['WB rhythm CV (%)', 'wbRhythmCvPct', 1],
  ['SP pull velocity (m/s)', 'spVelMps', 2], ['SP hand path (m)', 'spPathM', 2], ['SP amplitude (m)', 'spAmplitudeM', 2],
  ['SP elbow ROM L (deg)', 'spElbowRomL', 1], ['SP elbow ROM R (deg)', 'spElbowRomR', 1], ['SP cadence (pulls/min)', 'spCadencePpm', 1],
  ['SP rhythm CV (%)', 'spRhythmCvPct', 1], ['SP velocity fatigue (%)', 'spFatigueVelPct', 1]
];
var CORR_PAIRS = [
  ['Age vs total score', '_age', 'totalScore'], ['Age vs Wall Balls reps', '_age', 'stsReps'], ['Age vs Sled Pull reps', '_age', 'rowReps'],
  ['Wall Balls vs Sled Pull reps', 'stsReps', 'rowReps'], ['Rise power vs WB reps', 'wbPowerMeanWkg', 'stsReps'],
  ['Rise completeness vs WB reps', 'wbCompletenessPct', 'stsReps'], ['WB fatigue vs WB reps', 'wbFatiguePowerPct', 'stsReps'],
  ['Age vs rise power', '_age', 'wbPowerMeanWkg'], ['Pull velocity vs SP reps', 'spVelMps', 'rowReps'],
  ['Pull cadence vs SP reps', 'spCadencePpm', 'rowReps'], ['Hand path vs SP reps', 'spPathM', 'rowReps'], ['Age vs pull velocity', '_age', 'spVelMps']
];
var PVC_VARS = [['Total score', 'totalScore', 1], ['Wall Balls reps', 'stsReps', 1], ['Sled Pull reps', 'rowReps', 1], ['Rise power (W/kg)', 'wbPowerMeanWkg', 2],
  ['Pull velocity (m/s)', 'spVelMps', 2], ['Knee ROM L (deg)', 'wbKneeRomL', 1], ['Knee ROM R (deg)', 'wbKneeRomR', 1], ['Pull cadence (/min)', 'spCadencePpm', 1]];

function writeTables_(dash, rows, cohort, all, f) {
  dash.getRange(TABLE_ROW + 1, 1, 150, 14).clearContent().setBackground(HYROX.NAVY).setFontColor(HYROX.TEXT);
  var row = TABLE_ROW + 2;

  // 1. Descriptive statistics (columns: B label, D n, E mean, F SD, G median, H min, I P25, J P75, K max)
  dash.getRange(row, 2).setValue('Descriptive statistics (filtered sessions)').setFontColor(HYROX.CYAN).setFontWeight('bold');
  var hdr = ['Variable', '', 'n', 'Mean', 'SD', 'Median', 'Min', 'P25', 'P75', 'Max'];
  dash.getRange(row + 1, 2, 1, hdr.length).setValues([hdr]).setBackground(HYROX.PANEL2).setFontColor(HYROX.CYAN).setFontWeight('bold').setFontSize(9).setHorizontalAlignment('center');
  dash.getRange(row + 1, 2).setHorizontalAlignment('left');
  var body = DESC_VARS.map(function (v) {
    var a = nums_(col_(rows, v[1])), d = v[2];
    return [v[0], '', a.length, fmt_(mean_(a), d), fmt_(sd_(a), d), fmt_(quantile_(a, 0.5), d), fmt_(min_(a), d), fmt_(quantile_(a, 0.25), d), fmt_(quantile_(a, 0.75), d), fmt_(max_(a), d)];
  });
  row = tableBody_(dash, row + 2, body, hdr.length) + 2;

  // 2. Correlations
  dash.getRange(row, 2).setValue('Pearson correlations (filtered sessions; interpret with caution when n < 10; correlation is not causation)').setFontColor(HYROX.CYAN).setFontWeight('bold');
  var h2 = ['Pair', '', 'n', 'r', 'r\u00B2', 'Strength / direction', '', 'Note'];
  dash.getRange(row + 1, 2, 1, h2.length).setValues([h2]).setBackground(HYROX.PANEL2).setFontColor(HYROX.CYAN).setFontWeight('bold').setFontSize(9).setHorizontalAlignment('center');
  dash.getRange(row + 1, 2).setHorizontalAlignment('left');
  var body2 = CORR_PAIRS.map(function (p) {
    var res = pearson_(col_(rows, p[1]), col_(rows, p[2]));
    return [p[0], '', res.n, fmt_(res.r, 2), res.r === null ? '\u2014' : fmt_(res.r * res.r, 2), res.r === null ? 'n/a' : strength_(res.r), '', res.n < 10 ? 'small n' : ''];
  });
  row = tableBody_(dash, row + 2, body2, h2.length) + 2;

  // 3. Leaderboard
  dash.getRange(row, 2).setValue('Leaderboard: top 10 sessions by total score').setFontColor(HYROX.CYAN).setFontWeight('bold');
  var h3 = ['Rank', 'Participant', 'Age', 'Total', 'Wall Balls', 'Sled Pull', 'Date'];
  dash.getRange(row + 1, 2, 1, h3.length).setValues([h3]).setBackground(HYROX.PANEL2).setFontColor(HYROX.CYAN).setFontWeight('bold').setFontSize(9).setHorizontalAlignment('center');
  var top = rows.filter(function (r) { return r.totalScore !== null; }).sort(function (a, b) { return b.totalScore - a.totalScore; }).slice(0, 10);
  var tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  var body3 = top.map(function (r, i) {
    return [i + 1, r.nickname, r._age === null ? '' : r._age, r.totalScore, r.stsReps, r.rowReps, r._ts ? Utilities.formatDate(r._ts, tz, 'yyyy-MM-dd') : ''];
  });
  row = tableBody_(dash, row + 2, body3, h3.length) + 2;

  // 4. Participant vs cohort
  dash.getRange(row, 2).setValue('Selected participant vs cohort (cohort = all sessions that match the other filters)').setFontColor(HYROX.CYAN).setFontWeight('bold');
  if (f.part === 'All') {
    dash.getRange(row + 1, 2).setValue('Select a participant in the filter bar to compare them with the cohort.').setFontColor(HYROX.MUTED).setFontStyle('italic');
    row += 3;
  } else {
    var h4 = ['Metric', '', 'Participant mean', 'Cohort mean', 'Difference', 'Percentile'];
    dash.getRange(row + 1, 2, 1, h4.length).setValues([h4]).setBackground(HYROX.PANEL2).setFontColor(HYROX.CYAN).setFontWeight('bold').setFontSize(9).setHorizontalAlignment('center');
    dash.getRange(row + 1, 2).setHorizontalAlignment('left');
    var body4 = PVC_VARS.map(function (v) {
      var pm = mean_(col_(rows, v[1])), cv = nums_(col_(cohort, v[1])), cm = mean_(cv);
      var pct = (pm === null || !cv.length) ? null : cv.filter(function (x) { return x <= pm; }).length / cv.length * 100;
      return [v[0], '', fmt_(pm, v[2]), fmt_(cm, v[2]), (pm === null || cm === null) ? '\u2014' : fmt_(pm - cm, v[2]), pct === null ? '\u2014' : fmt_(pct, 0) + 'th'];
    });
    row = tableBody_(dash, row + 2, body4, h4.length) + 2;
  }

  // 5. Data quality
  dash.getRange(row, 2).setValue('Data quality').setFontColor(HYROX.CYAN).setFontWeight('bold');
  var withBio = rows.filter(function (r) { return r.wbPowerMeanWkg !== null || r.spVelMps !== null; }).length;
  var noAge = rows.filter(function (r) { return r._age === null; }).length;
  var zero = rows.filter(function (r) { return !r.stsReps || !r.rowReps; }).length;
  var dupes = 0;
  var sorted = rows.filter(function (r) { return r._ts; }).sort(function (a, b) { return a._ts - b._ts; });
  for (var i = 1; i < sorted.length; i++) if (sorted[i].nickname === sorted[i - 1].nickname && sorted[i]._ts - sorted[i - 1]._ts < 120000) dupes++;
  var vers = {}; rows.forEach(function (r) { vers[r._ver] = (vers[r._ver] || 0) + 1; });
  var body5 = [
    ['Sessions with biomechanics data', '', withBio + ' of ' + rows.length],
    ['Sessions missing age', '', String(noAge)],
    ['Sessions with a zero-rep station', '', String(zero)],
    ['Possible duplicate saves (same name < 2 min apart)', '', String(dupes)],
    ['Sessions by app version', '', Object.keys(vers).sort().map(function (k) { return k + ': ' + vers[k]; }).join('   ')]
  ];
  tableBody_(dash, row + 1, body5, 3);
}

// ===========================================================================
// SELF-TEST (run from the Apps Script editor; delete the TEST row afterwards)
// ===========================================================================
/**
 * Simulates a full v1.4 save (18 base fields + biomechanics columns) without the app.
 * Run it from the editor, then check that a "TEST_SESSION" row appears with every column filled,
 * and that the Dashboard refreshed. Delete that row when you are done.
 */
function testAppendSampleRow() {
  var sample = {
    timestamp: new Date().toISOString(), nickname: 'TEST_SESSION', gender: 'female', age: 72, totalScore: 31,
    stsReps: 12, stsElapsed: '30.0', stsAvgRepTime: '2.45', stsFastestRep: '1.90', stsSlowestRep: '3.10', stsConsistency: 'Good',
    rowReps: 19, rowElapsed: '30.0', rowAvgRepTime: '1.55', rowFastestRep: '0.90', rowSlowestRep: '2.40', rowConsistency: 'Good', rowAvgReach: '0.31',
    appVersion: '1.4.0', schemaVersion: 3, modelVariant: 'lite', wbScaleMPerPx: 0.0011, spScaleMPerPx: 0.0011,
    wbPartial: 1, wbCompletenessPct: 82.5, wbSitDepthPct: 96, wbPowerMeanWkg: 2.4, wbPowerPeakWkg: 4.1, wbKneeRomL: 72, wbKneeRomR: 70,
    wbHipRomL: 65, wbHipRomR: 66, wbFppaL: 4.2, wbFppaR: 2.1, wbFatiguePowerPct: 12.5, wbReps0to10: 4, wbReps10to20: 4, wbReps20to30: 4,
    spPullsL: 9, spPullsR: 10, spAlternationPct: 88, spVelMps: 0.62, spPeakVelMps: 1.4, spPathM: 0.41, spElbowRomL: 55, spElbowRomR: 52,
    spCadencePpm: 38, spFatigueVelPct: 6.1, spPulls0to10: 7, spPulls10to20: 6, spPulls20to30: 6
  };
  var res = doPost({ postData: { contents: JSON.stringify(sample) } });
  Logger.log(res.getContent());
  SpreadsheetApp.getActiveSpreadsheet().toast('Test row written. Delete the TEST_SESSION row when done.', 'Silver HYROX', 6);
}
