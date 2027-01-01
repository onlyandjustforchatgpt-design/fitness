// Run before every push:  node test/app.test.mjs
// Loads the app's script in Node with a fake browser (so a crash on startup fails here), then checks the maths
// you make decisions from: maintenance, supplement doses, muscle guesses, exercise-name matching, logged sets.
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.search(/<script>\r?\n\{/); assert.ok(start > 0, 'app script not found');
let js = html.slice(html.indexOf('{', start), html.lastIndexOf('</script>'));
// hand the functions under test out of the app's block scope (the script ends with the block's closing brace)
js = js.slice(0, js.lastIndexOf('}')) + 'globalThis.T = {S, nk, autoN, musAuto, maintenance, logged, lifted, setPath, totals, LAB, setPer, perShown, cook, prOf, setTxt, switchTo, exSets, hasSets, sessions};\n}';

// a stand-in that accepts any property, call or `new` and returns itself: enough for the DOM and Supabase at startup
const any = new Proxy(function () {}, {
  get: (_, k) => k === Symbol.toPrimitive ? () => '' : k === Symbol.iterator ? function* () {} : k === 'then' ? undefined : any,
  set: () => true, apply: () => any, construct: () => any,
});
const ctx = {document: any, window: any, supabase: any, ResizeObserver: any, DOMParser: any, CSS: any, matchMedia: () => ({matches: false}),
  location: {hash: '', pathname: '/', search: ''}, sessionStorage: {}, addEventListener() {}, scrollTo() {}, scrollBy() {},
  requestAnimationFrame() {}, cancelAnimationFrame() {}, fetch: () => Promise.reject(new Error('offline in tests')),
  setTimeout, clearTimeout, structuredClone, console};
vm.createContext(ctx);
vm.runInContext(js, ctx); // throws on any startup error, e.g. using something before it is defined
const {S, nk, autoN, musAuto, maintenance, logged, lifted, setPath, setPer, perShown: shown, cook, totals, prOf, setTxt, switchTo, exSets, hasSets, sessions} = ctx.T;

const plain = x => x == null ? x : JSON.parse(JSON.stringify(x)); // objects from the app's sandbox compare as plain data
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

t('exercise names match across days', () => {
  assert.equal(nk('Lateral raises'), nk('Lateral raise'));
  assert.equal(nk('Cable lateral-raise'), nk('cable  Lateral Raise'));
  assert.notEqual(nk('DB lateral raise'), nk('Lateral raise'));
});

t('supplement doses read from the dose text', () => {
  const amt = (name, dose) => plain(autoN({name, dose})?.n);
  assert.deepEqual(amt('Vitamin D', '5000 IU'), {vd: 125});
  assert.deepEqual(amt('Vitamin C', '1000mg'), {vc: 1000});
  assert.deepEqual(amt('Vitamin K', '100mcg'), {vk: 100});
  assert.deepEqual(amt('Magnesium glycinate', '2 x 200mg'), {mg: 400});
  assert.equal(Math.round(amt('Fish oil', '1000mg').om3), 300);             // estimate: 30% EPA+DHA
  assert.equal(amt('Fish oil', '360mg EPA 240mg DHA').om3, 600);           // exact label numbers win
  assert.equal(amt('Zinc', '2 capsules'), undefined);                       // no amount, not counted
  assert.equal(amt('NAC', '600mg'), undefined);                             // not a nutrient
});

t('muscle guesses', () => {
  const m = n => { const r = musAuto(n); return r ? [r.m, ...r.s].join('+') : null; };
  assert.equal(m('Incline DB press'), 'chest+fdelt+tri');
  assert.equal(m('Wide-grip lat pulldown'), 'lats+bi');
  assert.equal(m('Reverse-grip curl'), 'fore+bi');
  assert.equal(m('Cable lateral raise'), 'sdelt');
  assert.equal(m('Leg extension'), 'quad');
  assert.equal(m('Seated leg curl'), 'ham');
  assert.equal(m('Overhead extension'), 'tri');
  assert.equal(m('Mystery machine'), null);                                 // 'machine' contains 'chin'
  assert.equal(m('Dead hang'), null);
});

t('a set counts as logged with weight, reps or a tick', () => {
  assert.equal(logged({kg: 50}), true); assert.equal(logged({done: true}), true);
  assert.equal(lifted({done: true}), false); assert.ok(!logged(null)); assert.ok(!logged({}));
});

t('setPath writes nested values and clears with blank', () => {
  const o = {}; setPath(o, 'tr|ex|Bench|1|kg', 80);
  assert.deepEqual(plain(o), {tr: {ex: {Bench: [null, {kg: 80}]}}});
  setPath(o, 'tr|ex|Bench|1|kg', ''); assert.deepEqual(plain(o.tr.ex.Bench[1]), {});
});

// maintenance: eat 2,735 kcal/day with a true maintenance of 3,000 (a 265 kcal/day deficit), noisy weigh-ins and two one-off spikes
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function fakeDays(waterDrop) {
  let seed = 4; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  S.d = {'foods/diet': {name: 'Diet', kcal: 2735}};
  for (let i = 1; i <= 56; i++) {
    const d = new Date(); d.setDate(d.getDate() - i); const day = 56 - i;
    let w = 112 - 265 / 7700 * day + (rnd() - 0.5) * 0.8;
    if (day === 15 || day === 40) w += 2.2;
    if (waterDrop && day >= 30) w -= 2.5;
    S.d['days/' + iso(d)] = {weight: Math.round(w * 10) / 10, meals: {lunch: [{food: 'diet', g: 100}]}};
  }
}
t('maintenance ignores spikes', () => {
  fakeDays(false);
  for (const win of [28, 56]) { S.mwin = win; const r = maintenance(); assert.ok(Math.abs(r.maint - 3000) < 250, `${win} days: ${Math.round(r.maint)}`); assert.equal(r.steps.length, 0); }
});
t('maintenance removes a sudden 2.5 kg water drop', () => {
  fakeDays(true); S.mwin = 56; const r = maintenance();
  assert.equal(r.steps.length, 1); assert.ok(Math.abs(r.steps[0].kg + 2.5) < 0.6, 'drop ' + r.steps[0].kg);
  assert.ok(Math.abs(r.maint - 3000) < 250, 'maint ' + Math.round(r.maint));
});
t('maintenance waits for enough data', () => {
  S.d = {}; S.mwin = 28; assert.equal(maintenance().need, 1);
});

t('label per 45 g serving is stored per 100 g', () => {
  const o = {}; setPer(o, 45); o.kcal = 180 * 100 / 45;                       // typed 180 kcal per 45 g
  assert.equal(o.kcal, 400); assert.equal(shown(o, 'kcal'), 180);
  setPer(o, 1700); assert.equal(shown(o, 'kcal'), 180);                      // changing the weight keeps the number on screen
  setPer(o, undefined); assert.equal(o.per, undefined); assert.equal(shown(o, 'kcal'), 180);
});
t('recipe works out per 100 g and per serving', () => {
  S.d = {'foods/rice': {name: 'Rice', kcal: 360, c: 80}, 'foods/chick': {name: 'Chicken', kcal: 120, p: 23}};
  const r = {ing: [{food: 'rice', g: 500}, {food: 'chick', g: 1000}, {food: 'gone', g: 50}], yield: 5};
  cook(r);                                                                    // 1800 + 1200 kcal over 1550 g raw
  assert.equal(Math.round(r.kcal * 1550 / 100), 3000); assert.equal(r.serv, 310);
  r.cooked = 1200; cook(r);                                                   // water cooked off: same food, less weight
  assert.equal(r.kcal, 250); assert.equal(r.p, 23000 / 1200); assert.equal(r.serv, 240);
  S.d['foods/stew'] = r; S.d['days/2026-01-01'] = {meals: {dinner: [{food: 'stew', s: 1}]}};
  assert.equal(totals('2026-01-01').kcal, 600);                               // 1 of 5 servings
});

t('PR is the best set before today', () => {
  S.d = {'days/2026-12-01': {tr: {ex: {'Pec deck': [{kg: 20, reps: 8}]}}}, 'days/2026-12-10': {tr: {ex: {'Pec decks': [{kg: 22, reps: 6}, {kg: 22, reps: 7}]}}},
    'days/2026-12-20': {tr: {ex: {'Pec deck': [{kg: 21, reps: 10}]}}}, 'days/2026-12-30': {tr: {ex: {'Pec deck': [{kg: 30, reps: 5}]}}}};
  assert.deepEqual(plain(prOf('Pec deck', '2026-12-30')), {id: '2026-12-10', set: {kg: 22, reps: 7}}); // today's 30 doesn't count yet
  assert.equal(prOf('Pec deck', '2026-12-01'), null);
  assert.equal(setTxt({kg: 117, reps: 8}, 'kg'), '117 kg × 8');
  assert.equal(setTxt({kg: 20, reps: 8}, 'stack +'), '20 × 8 (stack +)');
});

t('two workouts on one day keep their own sets', () => {
  const d = {tr: {day: 'mob', ex: {'Hip opener': [{done: true}]}, n: {'Hip opener': 2}}};
  switchTo(d.tr, 'mob', 'upper');                                           // tap Upper: the mobility sets step aside
  assert.deepEqual(plain(d.tr.ex), undefined);
  d.tr.ex = {'Pec deck': [{kg: 20, reps: 8}]};
  switchTo(d.tr, 'upper', 'mob');                                           // back to mobility: its sets come back, Upper's wait
  assert.deepEqual(plain(d.tr.ex), {'Hip opener': [{done: true}]});
  assert.equal(d.tr.n['Hip opener'], 2);
  assert.equal(plain(d.tr.by.upper.ex['Pec deck'][0].kg), 20);
  assert.deepEqual(plain(sessions(d).map(t => t.day)), ['mob', 'upper']);
  assert.equal(exSets(d, 'Pec deck').length, 1);                           // history still sees both workouts
  assert.ok(hasSets(d));
  switchTo(d.tr, 'mob', 'upper'); switchTo(d.tr, 'upper', 'upper');         // tapping the same day twice changes nothing
  assert.equal(plain(d.tr.ex['Pec deck'][0].reps), 8);
  assert.deepEqual(plain(Object.keys(d.tr.by)), ['mob']);
});

console.log(`\n${n} checks passed`);
