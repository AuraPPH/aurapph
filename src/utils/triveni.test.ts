import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_STATES,
  EMOTIVE_CHECKLIST,
  PAD_MAX_ML,
  PAD_MIN_ML,
  SESSION_PRESETS,
  SIMULATOR_MAX_ML,
  SIMULATOR_MIN_ML,
  SIMULATOR_PRESETS,
  classifyStateByMidpoint,
  computePadEstimate,
  computeSimulation,
  formatMl,
  rangeFromVolume,
  summariseSession,
  shouldShowUnderestimationInsight,
} from './triveni';

test('always outputs a strict blood-loss range, never a single mL value', () => {
  for (let vol = 100; vol <= 1400; vol += 50) {
    const res = computeSimulation({ trueVolumeMl: vol, lighting: 'daylight', tilted: false });
    assert.ok(res.lowMl < res.highMl, `Expected lowMl < highMl for ${vol}`);
    assert.match(res.rangeLabel, /\d[\d,]*–\d[\d,]* mL/);
  }
});

test('dim room and tilted capture each widen the output range', () => {
  const base = computeSimulation({ trueVolumeMl: 600, lighting: 'daylight', tilted: false });
  const dim = computeSimulation({ trueVolumeMl: 600, lighting: 'dim', tilted: false });
  const tilted = computeSimulation({ trueVolumeMl: 600, lighting: 'daylight', tilted: true });
  const both = computeSimulation({ trueVolumeMl: 600, lighting: 'dim', tilted: true });

  const baseSpan = base.highMl - base.lowMl;
  const dimSpan = dim.highMl - dim.lowMl;
  const tiltedSpan = tilted.highMl - tilted.lowMl;
  const bothSpan = both.highMl - both.lowMl;

  assert.ok(dimSpan > baseSpan, 'Dim room should widen range');
  assert.ok(tiltedSpan > baseSpan, 'Tilted capture should widen range');
  assert.ok(bothSpan > dimSpan && bothSpan > tiltedSpan, 'Both conditions should widen range most');
});

test('state classification strictly obeys BLUE < 350, AMBER 350-500, RED 500-1000, DARK RED > 1000', () => {
  assert.equal(classifyStateByMidpoint(100), 'BLUE');
  assert.equal(classifyStateByMidpoint(349), 'BLUE');
  assert.equal(classifyStateByMidpoint(350), 'AMBER');
  assert.equal(classifyStateByMidpoint(500), 'AMBER');
  assert.equal(classifyStateByMidpoint(501), 'RED');
  assert.equal(classifyStateByMidpoint(1000), 'RED');
  assert.equal(classifyStateByMidpoint(1001), 'DARK_RED');
  assert.equal(classifyStateByMidpoint(1400), 'DARK_RED');
});

test('presets match their exact state and clean daylight range', () => {
  for (const preset of SIMULATOR_PRESETS) {
    const res = computeSimulation({
      trueVolumeMl: preset.volumeMl,
      lighting: 'daylight',
      tilted: false,
    });
    assert.equal(res.state.id, preset.expectedState, `Preset ${preset.id} state mismatch`);
    assert.ok(
      preset.label.startsWith(res.rangeLabel),
      `Preset ${preset.id} label "${preset.label}" should start with "${res.rangeLabel}"`
    );
  }
});

test('TRIVENI hard rules: no green state and never uses forbidden reassurance words', () => {
  const forbidden = /\b(safe|normal|all clear|green)\b/i;
  for (const meta of Object.values(ALERT_STATES)) {
    assert.doesNotMatch(meta.labelEn, forbidden);
    assert.doesNotMatch(meta.sublineEn, forbidden);
    assert.notEqual(meta.colorHex.toLowerCase(), '#00ff00');
  }
  assert.equal(Object.keys(ALERT_STATES).length, 4);
});

test('checklist is hidden for BLUE and shown for AMBER, RED, and DARK_RED', () => {
  const blue = computeSimulation({ trueVolumeMl: 250, lighting: 'daylight', tilted: false });
  const amber = computeSimulation({ trueVolumeMl: 430, lighting: 'daylight', tilted: false });
  const red = computeSimulation({ trueVolumeMl: 700, lighting: 'daylight', tilted: false });
  const darkRed = computeSimulation({ trueVolumeMl: 1200, lighting: 'daylight', tilted: false });

  assert.equal(blue.showChecklist, false);
  assert.equal(amber.showChecklist, true);
  assert.equal(red.showChecklist, true);
  assert.equal(darkRed.showChecklist, true);
  assert.equal(EMOTIVE_CHECKLIST.length, 6);
});

test('underestimation insight shows only after guessing AND revealing TRIVENI', () => {
  assert.equal(shouldShowUnderestimationInsight(false, false), false);
  assert.equal(shouldShowUnderestimationInsight(true, false), false);
  assert.equal(shouldShowUnderestimationInsight(false, true), false);
  assert.equal(shouldShowUnderestimationInsight(true, true), true);
});

test('non-finite simulator input never renders NaN or a phantom DARK RED', () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    const res = computeSimulation({ trueVolumeMl: bad, lighting: 'daylight', tilted: false });
    assert.ok(Number.isFinite(res.lowMl) && Number.isFinite(res.highMl));
    assert.ok(res.lowMl < res.highMl);
    assert.doesNotMatch(res.rangeLabel, /NaN|∞/);
  }
  assert.equal(
    computeSimulation({ trueVolumeMl: NaN, lighting: 'daylight', tilted: false }).state.id,
    'BLUE',
  );
  const pad = computePadEstimate(NaN, 'dim', true);
  assert.ok(Number.isFinite(pad.lowMl) && pad.lowMl < pad.highMl);
  assert.throws(() => classifyStateByMidpoint(NaN));
  assert.equal(formatMl(NaN), '—');
  assert.equal(formatMl(Infinity), '—');
  assert.equal(formatMl(1234.6), '1,235');
});

test('session summary ignores invalid pads and returns null when none are valid', () => {
  assert.equal(summariseSession([], false), null);
  assert.equal(summariseSession([{ lowMl: NaN, highMl: 100 }], false), null);
  assert.equal(summariseSession([{ lowMl: 200, highMl: 100 }], false), null);
  const mixed = summariseSession(
    [
      { lowMl: 100, highMl: 140 },
      { lowMl: NaN, highMl: 999 },
      { lowMl: -50, highMl: 50 },
    ],
    false,
  );
  assert.ok(mixed !== null);
  assert.equal(mixed.padCount, 1);
  assert.equal(mixed.lowMl, 100);
  assert.equal(mixed.highMl, 140);
});

test('session summary rejects zero-width pads and fails closed on overflow instead of throwing', () => {
  // A zero-width pad would render as a single value ("100–100 mL"), breaking
  // the always-a-range rule; 0–0 must not read as a reassuring BLUE.
  assert.equal(summariseSession([{ lowMl: 100, highMl: 100 }], false), null);
  assert.equal(summariseSession([{ lowMl: 0, highMl: 0 }], false), null);
  const mixed = summariseSession(
    [
      { lowMl: 100, highMl: 140 },
      { lowMl: 500, highMl: 500 },
    ],
    false,
  );
  assert.ok(mixed !== null);
  assert.equal(mixed.padCount, 1);
  assert.ok(mixed.lowMl < mixed.highMl);
  // Individually finite pads whose sum (or midpoint) overflows must return
  // null, not throw from classifyStateByMidpoint during render.
  assert.equal(
    summariseSession(
      [
        { lowMl: 1e308, highMl: 1.1e308 },
        { lowMl: 1e308, highMl: 1.1e308 },
      ],
      false,
    ),
    null,
  );
  assert.equal(summariseSession([{ lowMl: 1.6e308, highMl: 1.7e308 }], false), null);
});

test('session presets land in their labelled state; abnormal vitals bump one level, capped', () => {
  for (const preset of SESSION_PRESETS) {
    const pads = preset.padVolumesMl.map((v) => computePadEstimate(v, 'daylight', false));
    const summary = summariseSession(pads, false);
    assert.ok(summary !== null);
    assert.equal(summary.state.id, preset.expectedState, `Preset ${preset.id} state mismatch`);
    assert.equal(summary.padCount, preset.padVolumesMl.length);
  }
  const blue = summariseSession([{ lowMl: 100, highMl: 140 }], true);
  assert.equal(blue?.state.id, 'AMBER');
  const capped = summariseSession([{ lowMl: 1100, highMl: 1300 }], true);
  assert.equal(capped?.state.id, 'DARK_RED');
});

test('range math: midpoint always inside the range and spread widens per condition', () => {
  const conditions = [
    { lighting: 'daylight', tilted: false, spreadPct: 12 },
    { lighting: 'dim', tilted: false, spreadPct: 17 },
    { lighting: 'daylight', tilted: true, spreadPct: 18 },
    { lighting: 'dim', tilted: true, spreadPct: 23 },
  ] as const;
  for (const { lighting, tilted, spreadPct } of conditions) {
    for (let vol = 0; vol <= 1500; vol += 25) {
      const r = rangeFromVolume(vol, lighting, tilted);
      assert.ok(r.lowMl < r.highMl, `range must stay open at ${vol} mL`);
      assert.ok(r.lowMl <= r.midpointMl && r.midpointMl <= r.highMl);
      assert.equal(r.spreadPct, spreadPct);
    }
  }
  // Zero / negative / non-finite volumes floor at the 50 mL low bound
  // instead of rendering a negative or NaN range.
  for (const bad of [0, -200, NaN, Infinity, -Infinity]) {
    const r = rangeFromVolume(bad, 'daylight', false);
    assert.equal(r.lowMl, 50);
    assert.ok(Number.isFinite(r.highMl) && r.highMl > r.lowMl);
  }
});

test('pad and simulator inputs clamp to their documented bounds', () => {
  assert.deepEqual(
    computePadEstimate(PAD_MIN_ML - 40, 'daylight', false),
    computePadEstimate(PAD_MIN_ML, 'daylight', false),
  );
  assert.deepEqual(
    computePadEstimate(PAD_MAX_ML + 700, 'daylight', false),
    computePadEstimate(PAD_MAX_ML, 'daylight', false),
  );
  const below = computeSimulation({ trueVolumeMl: 5, lighting: 'daylight', tilted: false });
  const atMin = computeSimulation({
    trueVolumeMl: SIMULATOR_MIN_ML,
    lighting: 'daylight',
    tilted: false,
  });
  assert.deepEqual(below, atMin);
  const above = computeSimulation({ trueVolumeMl: 99999, lighting: 'daylight', tilted: false });
  const atMax = computeSimulation({
    trueVolumeMl: SIMULATOR_MAX_ML,
    lighting: 'daylight',
    tilted: false,
  });
  assert.deepEqual(above, atMax);
});

test('preset catalogues are internally consistent', () => {
  const sessionIds = SESSION_PRESETS.map((p) => p.id);
  assert.equal(new Set(sessionIds).size, sessionIds.length, 'session preset ids must be unique');
  for (const preset of SESSION_PRESETS) {
    assert.ok(preset.padVolumesMl.length >= 2, 'a session preset is a multi-pad ledger');
    for (const v of preset.padVolumesMl) {
      assert.ok(v >= PAD_MIN_ML && v <= PAD_MAX_ML, `${preset.id} pad ${v} outside pad bounds`);
    }
  }
  const simIds = SIMULATOR_PRESETS.map((p) => p.id);
  assert.equal(new Set(simIds).size, simIds.length, 'simulator preset ids must be unique');
  for (const preset of SIMULATOR_PRESETS) {
    assert.ok(preset.volumeMl >= SIMULATOR_MIN_ML && preset.volumeMl <= SIMULATOR_MAX_ML);
  }
});

test('checklist steps are sequential, uniquely keyed, and bilingual', () => {
  const ids = EMOTIVE_CHECKLIST.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  EMOTIVE_CHECKLIST.forEach((item, i) => {
    assert.equal(item.step, String(i + 1).padStart(2, '0'));
    assert.ok(item.en.length > 0 && item.hi.length > 0 && item.detailEn.length > 0);
  });
});

test('every alert state pairs a readable text colour with its background', () => {
  const luminance = (hex: string): number => {
    const channel = (i: number): number => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  };
  for (const meta of Object.values(ALERT_STATES)) {
    const [lighter, darker] = [luminance(meta.colorHex), luminance(meta.textColorHex)].sort(
      (a, b) => b - a,
    );
    const contrast = (lighter + 0.05) / (darker + 0.05);
    assert.ok(contrast >= 4.5, `${meta.id} contrast ${contrast.toFixed(2)} below WCAG AA 4.5`);
    assert.ok(meta.labelHi.length > 0 && meta.sublineHi.length > 0, `${meta.id} missing Hindi`);
  }
});

test('session summary is order-independent and vitals override reveals the checklist', () => {
  const pads = [
    { lowMl: 90, highMl: 110 },
    { lowMl: 140, highMl: 170 },
    { lowMl: 60, highMl: 80 },
  ];
  assert.deepEqual(summariseSession(pads, false), summariseSession([...pads].reverse(), false));
  const calm = summariseSession(pads, false);
  assert.equal(calm?.state.id, 'BLUE');
  assert.equal(calm?.showChecklist, false);
  const escalated = summariseSession(pads, true);
  assert.equal(escalated?.state.id, 'AMBER');
  assert.equal(escalated?.showChecklist, true);
  assert.equal(escalated?.rangeLabel, calm?.rangeLabel, 'vitals change state, never the range');
});
