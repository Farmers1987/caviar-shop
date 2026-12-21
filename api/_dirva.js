// Dirva's opening hours (Dominikonų g. 11), used to tell pickup customers when they can collect.
// Regular hours as on senatoriupasazas.lt; SPECIAL overrides single dates (longer hours, or null = closed).
// Lithuanian public holidays count as closed unless SPECIAL says otherwise.
const DPD = require('./_dpd.js');

const REGULAR = { 0: ['11:00', '17:00'], 1: null, 2: ['11:00', '19:00'], 3: ['11:00', '19:00'], 4: ['11:00', '19:00'], 5: ['11:00', '19:00'], 6: ['11:00', '19:00'] };
const SPECIAL = {
  // Christmas week 2026 (Steffen, 10 Dec): Mon closed, Tue–Wed until 20, Thu–Sat until 21, Sun 9–19.
  '2026-12-15': ['11:00', '20:00'], '2026-12-16': ['11:00', '20:00'],
  '2026-12-17': ['11:00', '21:00'], '2026-12-18': ['11:00', '21:00'], '2026-12-19': ['11:00', '21:00'],
  '2026-12-20': ['09:00', '19:00'],
  // Between Christmas and New Year (Aleksandr via Steffen, 21 Dec): weekdays 11–19, weekends 11–21.
  // 24–26 Dec and 1 Jan are public holidays (closed); Monday 28 Dec closed as always.
  '2026-12-27': ['11:00', '21:00'],
  '2027-01-02': ['11:00', '21:00'], '2027-01-03': ['11:00', '21:00'],
};

const weekday = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();
function hoursOn(iso) {
  if (Object.prototype.hasOwnProperty.call(SPECIAL, iso)) return SPECIAL[iso];
  if (DPD.isHoliday(iso)) return null;
  return REGULAR[weekday(iso)];
}

// First day after the order day on which Dirva is open: { date, from, to }.
function readyFrom(now = DPD.vilniusNow()) {
  let date = now.date;
  for (let i = 0; i < 21; i++) {
    date = DPD.addDays(date, 1);
    const h = hoursOn(date);
    if (h) return { date, from: h[0], to: h[1] };
  }
  return null;
}

const EN_DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EN_MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LT_DAY = ['sekmadienio', 'pirmadienio', 'antradienio', 'trečiadienio', 'ketvirtadienio', 'penktadienio', 'šeštadienio']; // genitive: used after "nuo"
const LT_MONTH = ['sausio', 'vasario', 'kovo', 'balandžio', 'gegužės', 'birželio', 'liepos', 'rugpjūčio', 'rugsėjo', 'spalio', 'lapkričio', 'gruodžio'];
const hm = (t) => t.replace(/^0/, '');
const ltT = (t) => hm(t).replace(/:00$/, ''); // Lithuanian running text: "11–19 val.", not "11:00–19:00"


// Follows "from" / "nuo": "Tuesday 15 December (open 11:00–20:00 that day)" /
// "gruodžio 15 d., antradienio (tą dieną „Dirva“ dirba 11:00–20:00)"
function formatDay(r, lang) {
  const [, m, d] = r.date.split('-').map(Number);
  const w = weekday(r.date);
  return lang === 'lt'
    ? `${LT_MONTH[m - 1]} ${d} d., ${LT_DAY[w]} (tą dieną „Dirva“ dirba ${ltT(r.from)}–${ltT(r.to)} val.)`
    : `${EN_DAY[w]} ${d} ${EN_MONTH[m - 1]} (open ${hm(r.from)}–${hm(r.to)} that day)`;
}

// The regular week, for "opening hours" lines.
const REGULAR_TEXT = { en: 'Tuesday–Saturday 11:00–19:00, Sunday 11:00–17:00, closed on Mondays', lt: 'antradieniais–šeštadieniais 11–19 val., sekmadieniais 11–17 val., pirmadieniais nedirba' };

module.exports = { hoursOn, readyFrom, formatDay, REGULAR_TEXT };
