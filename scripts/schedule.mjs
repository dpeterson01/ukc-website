/* Shared pieces for the Mass schedule exceptions: validation of
 * site/bulletins/services.json and the HTML for every generated block.
 *
 * Pure functions, no I/O, no dependencies. build-schedule.mjs writes the
 * output into the pages; verify-services.mjs and the tests call validate().
 *
 * Dates, weekdays and clock times are formatted from the tables below, not
 * with Intl, so the output is byte-identical on every machine and Node version.
 */

export const CHURCHES = ['sjb', 'ic', 'both'];
export const KINDS = ['holyday', 'special', 'moved', 'cancelled', 'added'];
export const SEASONS = ['christmas', 'holyweek'];
export const MAX_ROWS = 40;
export const MAX_DAYS_OUT = 120;
export const WINDOW = { link: 7, notice: 14, upcoming: 30 };
export const NOTICE_MAX_DATES = 3;

const ROW_KEYS = new Set(['id', 'date', 'church', 'time', 'kind', 'replaces', 'name', 'reason', 'note',
  'obligation', 'vigil', 'season', 'source']);
const TEXT_LIMITS = { en: 80, es: 100 };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// ------------------------------------------------------------------ dates

const toUtc = (iso) => new Date(`${iso}T12:00:00Z`);
export const isRealDate = (iso) => ISO.test(iso ?? '') && toUtc(iso).toISOString().slice(0, 10) === iso;
export const addDays = (iso, n) => { const d = toUtc(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const weekday = (iso) => toUtc(iso).getUTCDay();

/** Today's date in Pacific time, the parish's calendar day. */
export function pacificToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// ------------------------------------------------------------------ validation

/**
 * Returns a list of problems, empty when the file is good.
 * @param data parsed services.json
 * @param today YYYY-MM-DD, the horizon is counted from here
 */
export function validate(data, today) {
  const problems = [];
  const fail = (where, msg) => problems.push(`${where}: ${msg}`);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ['services.json: must be a JSON object'];
  for (const key of Object.keys(data)) {
    if (!['version', 'updated', 'services'].includes(key)) fail('services.json', `unknown key "${key}"`);
  }
  if (data.version !== 1) fail('services.json', 'version must be 1');
  if (!isRealDate(data.updated)) fail('services.json', 'updated must be a real YYYY-MM-DD date');
  if (!Array.isArray(data.services)) return [...problems, 'services.json: services must be an array'];
  if (data.services.length > MAX_ROWS) fail('services.json', `${data.services.length} rows, at most ${MAX_ROWS} allowed`);

  const horizon = addDays(today, MAX_DAYS_OUT);
  const ids = new Set();
  data.services.forEach((row, i) => {
    const where = `row ${i + 1}${row && typeof row.id === 'string' ? ` (${row.id})` : ''}`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) { fail(where, 'must be an object'); return; }
    for (const key of Object.keys(row)) if (!ROW_KEYS.has(key)) fail(where, `unknown key "${key}"`);

    if (!isRealDate(row.date)) fail(where, 'date must be a real YYYY-MM-DD date');
    else if (row.date > horizon) fail(where, `date ${row.date} is more than ${MAX_DAYS_OUT} days after ${today}`);
    if (!CHURCHES.includes(row.church)) fail(where, `church must be one of ${CHURCHES.join(', ')}`);
    if (!KINDS.includes(row.kind)) fail(where, `kind must be one of ${KINDS.join(', ')}`);

    const cancelled = row.kind === 'cancelled';
    if (cancelled && 'time' in row) fail(where, 'a cancelled row has no time; put the standing time in replaces');
    if (!cancelled && !HHMM.test(row.time ?? '')) fail(where, 'time must be 24-hour HH:MM');
    if (['moved', 'cancelled'].includes(row.kind) && !HHMM.test(row.replaces ?? '')) fail(where, 'replaces must be the standing 24-hour HH:MM');
    if (!['moved', 'cancelled'].includes(row.kind) && 'replaces' in row) fail(where, `replaces only belongs on moved or cancelled rows`);
    if (['holyday', 'special', 'moved'].includes(row.kind) && !('name' in row)) fail(where, `a ${row.kind} row needs a name`);

    for (const key of ['name', 'reason', 'note']) {
      if (!(key in row)) continue;
      const text = row[key];
      if (!text || typeof text !== 'object' || Array.isArray(text)) { fail(where, `${key} must be { en, es }`); continue; }
      for (const k of Object.keys(text)) if (!(k in TEXT_LIMITS)) fail(where, `${key} has unknown language "${k}"`);
      for (const [lang, limit] of Object.entries(TEXT_LIMITS)) {
        const value = text[lang];
        if (typeof value !== 'string' || !value.trim()) fail(where, `${key}.${lang} is missing; both languages are required`);
        else if (value.length > limit) fail(where, `${key}.${lang} is longer than ${limit} characters`);
      }
    }
    for (const key of ['obligation', 'vigil']) {
      if (key in row && typeof row[key] !== 'boolean') fail(where, `${key} must be true or false`);
    }
    if ('season' in row && !SEASONS.includes(row.season)) fail(where, `season must be one of ${SEASONS.join(', ')}`);
    if (typeof row.source !== 'string' || !row.source.trim()) fail(where, 'source is missing; say who confirmed it');

    if (typeof row.id !== 'string') fail(where, 'id is missing');
    else {
      if (ids.has(row.id)) fail(where, 'id is already used');
      ids.add(row.id);
      if (isRealDate(row.date) && CHURCHES.includes(row.church)) {
        const stem = `svc-${row.date.replaceAll('-', '')}-${row.church}-`;
        const allowed = [row.time, row.replaces].filter((t) => HHMM.test(t ?? '')).map((t) => stem + t.replace(':', ''));
        if (allowed.length && !allowed.includes(row.id)) fail(where, `id should be ${allowed.join(' or ')}`);
      }
    }
  });
  return problems;
}

// ------------------------------------------------------------------ copy

const COPY = {
  en: {
    months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    dayMonth: (wd, d, m) => `${wd}, ${m} ${d}`,
    full: (wd, d, m, y) => `${wd}, ${m} ${d}, ${y}`,
    am: 'a.m.', pm: 'p.m.',
    church: { sjb: 'St. John the Baptist · Cle Elum', ic: 'Immaculate Conception · Roslyn', both: 'Both churches' },
    weekChanges: 'Schedule changes this week',
    noticeTitle: 'Mass changes and holy days',
    holyday: 'Holy day of obligation',
    vigil: 'Vigil Mass',
    feast: 'Our parish feast day',
    noMass: 'No Mass',
    movedTo: 'Moved to',
    was: 'was',
    seeAll: 'See all changes',
    fullSchedule: 'Full Mass schedule',
    upcomingEyebrow: 'Next 30 days',
    upcomingTitle: 'Upcoming changes and holy days',
    season: { christmas: 'Christmas', holyweek: 'Holy Week' },
    next: 'Next',
    noObligation: 'no obligation this year',
    movedMonday: 'moved to Monday, no obligation this year',
    ascensionMoved: 'moved to Sunday in our province',
    holyDays: {
      '01-01': ['January 1', 'Solemnity of Mary, Mother of God'],
      ascension: ['Seventh Sunday of Easter', 'Ascension of the Lord'],
      '08-15': ['August 15', 'Assumption of the Blessed Virgin Mary'],
      '11-01': ['November 1', 'All Saints'],
      '12-08': ['December 8', 'Immaculate Conception of the Blessed Virgin Mary'],
      '12-25': ['December 25', 'The Nativity of the Lord (Christmas)'],
    },
    mass: '/mass/',
  },
  es: {
    months: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
    weekdays: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'],
    dayMonth: (wd, d, m) => `${wd}, ${d} de ${m}`,
    full: (wd, d, m, y) => `${wd}, ${d} de ${m} de ${y}`,
    am: 'a. m.', pm: 'p. m.',
    church: { sjb: 'San Juan Bautista · Cle Elum', ic: 'Inmaculada Concepción · Roslyn', both: 'Ambas iglesias' },
    weekChanges: 'Cambios de horario esta semana',
    noticeTitle: 'Cambios de Misa y días de precepto',
    holyday: 'Día de precepto',
    vigil: 'Misa de vigilia',
    feast: 'Fiesta de nuestra parroquia',
    noMass: 'No hay Misa',
    movedTo: 'Cambia a',
    was: 'antes',
    seeAll: 'Ver todos los cambios',
    fullSchedule: 'Horario completo de Misas',
    upcomingEyebrow: 'Próximos 30 días',
    upcomingTitle: 'Próximos cambios y días de precepto',
    season: { christmas: 'Navidad', holyweek: 'Semana Santa' },
    next: 'Próxima fecha',
    noObligation: 'sin obligación este año',
    movedMonday: 'trasladada al lunes, sin obligación este año',
    ascensionMoved: 'trasladada al domingo en nuestra provincia',
    holyDays: {
      '01-01': ['1 de enero', 'Santa María, Madre de Dios'],
      ascension: ['Séptimo Domingo de Pascua', 'La Ascensión del Señor'],
      '08-15': ['15 de agosto', 'La Asunción de la Santísima Virgen María'],
      '11-01': ['1 de noviembre', 'Todos los Santos'],
      '12-08': ['8 de diciembre', 'Inmaculada Concepción de la Santísima Virgen María'],
      '12-25': ['25 de diciembre', 'La Natividad del Señor (Navidad)'],
    },
    mass: '/es/mass/',
  },
};

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function parts(iso, lang) {
  const c = COPY[lang];
  const [y, m, d] = iso.split('-').map(Number);
  return [c.weekdays[weekday(iso)], d, c.months[m - 1], y];
}
export const dayMonth = (iso, lang) => cap(COPY[lang].dayMonth(...parts(iso, lang)));
// Mid-sentence, so Spanish keeps its lowercase weekday ("Próxima fecha: viernes, ...").
export const fullDate = (iso, lang) => COPY[lang].full(...parts(iso, lang));

export function clock(hhmm, lang) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h >= 12 ? COPY[lang].pm : COPY[lang].am}`;
}

// ------------------------------------------------------------------ windows

/** Rows from today through the last day of an n-day window, in date and time order. */
export function inWindow(rows, today, days, church = null) {
  const end = addDays(today, days - 1);
  return rows
    .filter((r) => r.date >= today && r.date <= end && (!church || r.church === church || r.church === 'both'))
    .sort((a, b) => a.date.localeCompare(b.date)
      || (a.time ?? a.replaces).localeCompare(b.time ?? b.replaces)
      || a.id.localeCompare(b.id));
}

function byDate(rows) {
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.date)) out.set(r.date, []);
    out.get(r.date).push(r);
  }
  return [...out];
}

const isPatronal = (r) => (r.church === 'ic' && r.date.endsWith('-12-08')) || (r.church === 'sjb' && r.date.endsWith('-06-24'));

// ------------------------------------------------------------------ blocks

/** One service, shared by the notice and the Mass page list. */
function serviceLine(r, lang, { withChurch = true } = {}) {
  const c = COPY[lang];
  const was = (hhmm) => `<s class="svc__struck"><span class="visually-hidden">${c.was} </span>${clock(hhmm, lang)}</s>`;
  const name = r.name ? ` · ${esc(r.name[lang])}` : '';
  let what;
  if (r.kind === 'cancelled') {
    what = `${was(r.replaces)} <strong>${c.noMass}</strong>${r.reason ? ` · ${esc(r.reason[lang])}` : ''}`;
  } else if (r.kind === 'moved') {
    what = `${was(r.replaces)} <strong>${c.movedTo} ${clock(r.time, lang)}</strong>${name}`;
  } else {
    what = `<strong>${clock(r.time, lang)}</strong>${name}`;
  }
  const tags = [];
  if (r.obligation) tags.push(`<span class="svc-tag svc-tag--holy">${c.holyday}</span>`);
  if (r.vigil) tags.push(`<span class="svc-tag">${c.vigil}</span>`);
  if (isPatronal(r)) tags.push(`<span class="svc-tag svc-tag--feast">${c.feast}</span>`);
  // The feast tag already says it; a note with the same words would repeat it.
  const note = r.note && !(isPatronal(r) && r.note[lang] === c.feast) ? `<span class="svc__note">${esc(r.note[lang])}</span>` : '';
  const where = withChurch ? `<span class="svc__church svc__church--${r.church}">${c.church[r.church]}</span>` : '';
  return `<p class="svc">${where}<span class="svc__what">${what}</span>${tags.join('')}${note}</p>`;
}

/** D2: the link after the standing weekend times in the utility bar. */
export function scheduleLink(rows, today, lang) {
  if (!inWindow(rows, today, WINDOW.link).length) return '';
  const c = COPY[lang];
  return `\n        <a class="utility-bar__changes" href="${c.mass}#upcoming">${c.weekChanges} <span aria-hidden="true">→</span></a>\n        `;
}

/**
 * S1: the change notice before the page h1. No headings inside, so the page
 * still opens on its h1; the region is named by its title paragraph.
 * @param church 'sjb' or 'ic' on a parish page, null elsewhere
 * @param onMassPage links stay on the page
 */
export function notice(rows, today, lang, { church = null, onMassPage = false } = {}) {
  const days = byDate(inWindow(rows, today, WINDOW.notice, church));
  if (!days.length) return '';
  const c = COPY[lang];
  const base = onMassPage ? '' : c.mass;
  const items = days.slice(0, NOTICE_MAX_DATES).map(([date, rs]) => `
        <li class="svc-notice__day">
          <a class="svc-notice__date" href="${base}#d-${date}">${dayMonth(date, lang)}</a>
          ${rs.map((r) => serviceLine(r, lang, { withChurch: r.church !== church })).join('\n          ')}
        </li>`).join('');
  let more = '';
  if (days.length > NOTICE_MAX_DATES) more = `<a href="${base}#upcoming">${c.seeAll}</a>`;
  else if (!onMassPage) more = `<a href="${c.mass}">${c.fullSchedule}</a>`;
  return `
    <section class="svc-notice" aria-labelledby="svc-notice-title">
      <div class="svc-notice__inner">
        <p class="svc-notice__title" id="svc-notice-title">${c.noticeTitle}</p>
        <ul class="svc-notice__list">${items}
        </ul>${more ? `\n        <p class="svc-notice__more">${more}</p>` : ''}
      </div>
    </section>
    `;
}

/** M1: the Mass page list, 30 days, seasons grouped under their own heading. */
export function upcoming(rows, today, lang) {
  const days = byDate(inWindow(rows, today, WINDOW.upcoming));
  const stamp = `\n    <!-- schedule as of ${today} -->\n    `;
  if (!days.length) return stamp;
  const c = COPY[lang];
  let html = '';
  let season = null;
  for (const [date, rs] of days) {
    const s = rs.find((r) => r.season)?.season ?? null;
    if (s !== season) {
      if (season) html += '\n      </div>';
      if (s) html += `\n      <div class="svc-season" id="${s}">\n        <h3 class="svc-season__title">${c.season[s]}</h3>`;
      season = s;
    }
    const h = season ? 'h4' : 'h3';
    html += `
        <div class="svc-day" id="d-${date}">
          <${h} class="svc-day__date">${dayMonth(date, lang)}</${h}>
          ${rs.map((r) => `<div class="svc-slot svc-slot--${r.church}">${serviceLine(r, lang)}</div>`).join('\n          ')}
        </div>`;
  }
  if (season) html += '\n      </div>';
  return `${stamp}<section class="section svc-upcoming" id="upcoming" aria-labelledby="svc-upcoming-title">
      <div class="eyebrow" style="margin-bottom: 8px;">${c.upcomingEyebrow}</div>
      <h2 id="svc-upcoming-title" style="margin-bottom: 4px;">${c.upcomingTitle}</h2>
      <hr class="rule-gold" style="margin: 0px 0px 24px;">${html}
    </section>
    `;
}

/** Western Easter (Anonymous Gregorian algorithm). */
export function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * The next celebration of each holy day on or after today, with the US rules:
 * Jan 1, Aug 15 and Nov 1 lose the obligation on a Saturday or Monday; Dec 8 on
 * a Sunday of Advent moves to Monday without obligation; the Ascension is kept on
 * the Seventh Sunday of Easter in the Province of Seattle (decisions.md, content 5).
 */
export function nextHolyDays(today) {
  const year = Number(today.slice(0, 4));
  const fixed = (mmdd) => {
    for (const y of [year, year + 1]) if (`${y}-${mmdd}` >= today) return `${y}-${mmdd}`;
    return null;
  };
  const ascension = () => {
    for (const y of [year, year + 1]) { const d = addDays(easter(y), 42); if (d >= today) return d; }
    return null;
  };
  const out = [];
  for (const key of ['01-01', 'ascension', '08-15', '11-01', '12-08', '12-25']) {
    if (key === 'ascension') { out.push({ key, date: ascension(), note: 'ascensionMoved' }); continue; }
    let date = fixed(key);
    let note = null;
    const wd = weekday(date);
    if (['01-01', '08-15', '11-01'].includes(key) && (wd === 6 || wd === 1)) note = 'noObligation';
    if (key === '12-08' && wd === 0) { date = addDays(date, 1); note = 'movedMonday'; }
    out.push({ key, date, note });
  }
  return out;
}

/** M2: the holy-day list with the next date beside each feast. */
export function holyDays(rows, today, lang) {
  const c = COPY[lang];
  const anchors = new Set(inWindow(rows, today, WINDOW.upcoming).map((r) => r.date));
  const items = nextHolyDays(today).map(({ key, date, note }) => {
    const [when, what] = c.holyDays[key];
    const label = `${c.next}: ${fullDate(date, lang)}${note ? `, ${c[note]}` : ''}`;
    const next = anchors.has(date)
      ? `<a class="holyday-next" href="#d-${date}">${label}</a>`
      : `<span class="holyday-next">${label}</span>`;
    return `\n        <li><span class="when">${when}${next}</span><span class="what">${what}</span></li>`;
  }).join('');
  return `<ul class="holyday-list">${items}\n      </ul>`;
}
