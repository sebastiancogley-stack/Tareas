// Interpreta frases en español rioplatense -> {title, time, repeat, days, date}
(function (root) {
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const DAYIDX = { domingo: 0, domingos: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6, sabados: 6 };
  const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const HW = { una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintidos: 22, veintitres: 23 };
  const H = '(\\d{1,2}|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieciseis|diecisiete|dieciocho|diecinueve|veinte|veintiuno|veintidos|veintitres)';
  const DAY = '(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)';
  const MER = '(\\s+(?:de|por)\\s+la\\s+(?:manana|tarde|noche)|\\s*(?:am|pm|a\\.\\s?m\\.?|p\\.\\s?m\\.?)(?![a-z]))?';
  const FRAC = '(\\s+y\\s+media|\\s+y\\s+cuarto|\\s+menos\\s+cuarto)?';

  function parse(input, now = new Date()) {
    const chars = [...input];
    let n = chars.map(c => { const r = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); return r.length === c.length ? r : c.toLowerCase(); }).join('');
    let o = chars.join('');
    const res = { title: '', time: null, repeat: 'none', days: [], date: null };
    const blank = (i, len) => { const s = ' '.repeat(len); n = n.slice(0, i) + s + n.slice(i + len); o = o.slice(0, i) + s + o.slice(i + len); };
    const take = (re, fn) => {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
      let hit = false;
      for (const m of [...n.matchAll(g)]) { if (fn(m) !== false) { blank(m.index, m[0].length); hit = true; } }
      return hit;
    };
    const addDays = k => { const d = new Date(now); d.setDate(d.getDate() + k); return ymd(d); };

    // Fechas explícitas: "el 20 de diciembre", "el 20/12", "el día 5"
    take(new RegExp(`\\b(?:el\\s+)?(?:dia\\s+)?(\\d{1,2})(?:\\s+de\\s+(${MONTHS.join('|')})|[/-](\\d{1,2}))\\b`), m => {
      const day = +m[1], mon = m[2] ? MONTHS.indexOf(m[2]) : +m[3] - 1;
      if (day < 1 || day > 31 || mon < 0 || mon > 11) return false;
      let d = new Date(now.getFullYear(), mon, day);
      if (ymd(d) < ymd(now)) d = new Date(now.getFullYear() + 1, mon, day);
      res.date = ymd(d);
    });
    take(/\bel\s+(?:dia\s+)?(\d{1,2})\b(?!\s*(?:hs|h|:|horas))/, m => {
      const day = +m[1]; if (day < 1 || day > 31) return false;
      let d = new Date(now.getFullYear(), now.getMonth(), day);
      if (ymd(d) < ymd(now)) d = new Date(now.getFullYear(), now.getMonth() + 1, day);
      res.date = ymd(d);
    });

    // Hora
    const setTime = (h, mi, frac, mer) => {
      h = HW[h] ?? +h; mi = mi ? +mi : 0;
      if (frac) { if (/media/.test(frac)) mi = 30; else if (/menos/.test(frac)) { h -= 1; mi = 45; } else mi = 15; }
      if (mer) { if (/tarde|noche|p/.test(mer) && h < 12) h += 12; else if (/manana|a/.test(mer) && h === 12) h = 0; }
      else if (h >= 1 && h <= 6) h += 12; // "a las 3" en horario de tienda = 15hs
      if (h > 23 || mi > 59) return false;
      res.time = `${pad(h)}:${pad(mi)}`;
    };
    // Relativo: "en 5 minutos", "dentro de media hora", "en una hora y media"
    const NW = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50 };
    const setRel = mins => { const d = new Date(now.getTime() + mins * 60000); res.date = ymd(d); res.time = `${pad(d.getHours())}:${pad(d.getMinutes())}`; res.rel = true; };
    take(/\b(?:en|dentro\s+de)\s+(?:(\d+|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|veinte|treinta|cuarenta|cincuenta)\s+(minutos?|mins?|horas?|hs?)(\s+y\s+media)?|(media\s+hora)|(un\s+cuarto\s+de\s+hora)|(un\s+ratito|un\s+rato))\b/, m => {
      if (m[4]) return setRel(30); if (m[5]) return setRel(15); if (m[6]) return setRel(m[6].includes('ratito') ? 10 : 30);
      const q = NW[m[1]] ?? +m[1]; if (!q) return false;
      setRel(/^h/.test(m[2]) ? q * 60 + (m[3] ? 30 : 0) : q);
    });
    if (!res.time) take(/\b(?:al\s+)?mediodia\b/, () => { res.time = '12:00'; });
    if (!res.time) take(/\b(?:a\s+la\s+)?medianoche\b/, () => { res.time = '00:00'; });
    if (!res.time) take(new RegExp(`\\b(?:a\\s+eso\\s+de\\s+las?|sobre\\s+las?|a\\s+las?|tipo)\\s+${H}(?:[:.](\\d{2}))?\\s*(?:hs?|hrs?|horas)?(?![a-z0-9])${FRAC}${MER}`), m => setTime(m[1], m[2], m[3], m[4]));
    if (!res.time) take(new RegExp(`\\b(\\d{1,2})(?:[:.](\\d{2}))?\\s*(?:hs|hrs|horas|h)(?![a-z])${FRAC}${MER}`), m => setTime(m[1], m[2], m[3], m[4]));
    if (!res.time) take(new RegExp(`\\b(\\d{1,2}):(\\d{2})\\b${MER}`), m => setTime(m[1], m[2], null, m[3]));

    take(/\b(?:por|a|de)\s+la\s+(?:manana|tarde|noche)\b/, () => {});

    // Hoy / mañana
    take(/\bpasado\s+manana\b/, () => { res.date = addDays(2); });
    take(/\bmanana\b/, () => { res.date = addDays(1); });
    take(/\bhoy\b/, () => { res.date = addDays(0); });

    // Repeticiones
    take(/\b(?:todos\s+los\s+dias|cada\s+dia|diariamente|a\s+diario|todas\s+las\s+jornadas)\b/, () => { res.repeat = 'daily'; });
    take(/\b(?:de\s+lunes\s+a\s+viernes|dias\s+habiles|entre\s+semana|dias\s+de\s+semana)\b/, () => { res.repeat = 'weekly'; res.days = [1, 2, 3, 4, 5]; });
    take(/\b(?:los\s+|cada\s+|todos\s+los\s+)?fines?\s+de\s+semana\b/, () => { res.repeat = 'weekly'; res.days = [6, 0]; });
    take(new RegExp(`\\b(?:todos\\s+los|cada|los)\\s+(${DAY}(?:\\s*(?:,|y|e)\\s*(?:los\\s+)?${DAY})*)\\b`), m => {
      res.repeat = 'weekly';
      for (const d of m[1].match(new RegExp(DAY, 'g'))) { const i = DAYIDX[d]; if (!res.days.includes(i)) res.days.push(i); }
    });
    if (res.repeat === 'none') take(/\b(?:cada\s+semana|semanalmente|todas\s+las\s+semanas)\b/, () => { res.repeat = 'weekly'; res.days = [now.getDay()]; });
    if (res.repeat === 'none') take(new RegExp(`\\b(?:el\\s+proximo|este|el|proximo)?\\s*(${DAY})\\b`), m => {
      const target = DAYIDX[m[1]]; let k = (target - now.getDay() + 7) % 7; if (k === 0) k = 7;
      res.date = addDays(k);
    });
    if (res.repeat !== 'none') res.date = null;

    // Muletillas
    const FILL = [
      /\b(?:necesito|quiero|preciso|precisaria)\s+(?:que\s+me\s+)?(?:pongas|crees|agregues|hagas|anotes)?\s*(?:un|una)?\s*(?:recordatorio|alerta|alarma|aviso|tarea|nota)s?\b/,
      /\b(?:ponme|poneme|pone|pon|crea|creame|crear|agrega|agregame|agregar|anota|anotame|agenda|agendame|programa|programame|hace|haceme|hazme|mandame|dame)\s+(?:un|una)?\s*(?:recordatorio|alerta|alarma|aviso|tarea|nota)?s?\b/,
      /\b(?:recordame|acordame|recuerdame|avisame|recordarme|acordarme)\b/,
      /\b(?:que\s+)?(?:me\s+)?(?:avises|recuerdes|acuerdes)\b/,
      /\bpor\s+favor\b/,
      /\b(?:un|una)?\s*(?:recordatorio|alerta|alarma|aviso)\b/,
    ];
    FILL.forEach(re => take(re, () => {}));

    const LEAD = /^(?:para|de|del|que|a|al|el|la|los|las|y|e|con|en|tengo\s+que|hay\s+que)\s+/i;
    const TRAIL = /\s+(?:para|de|del|que|a|al|el|la|los|las|y|e|con|en)$/i;
    for (let chunk of o.split(/[,.;!?\n]/)) {
      chunk = chunk.replace(/\s+/g, ' ').trim();
      let prev; do { prev = chunk; chunk = chunk.replace(LEAD, '').replace(TRAIL, '').trim(); } while (prev !== chunk);
      if (/[a-záéíóúñ]{3,}/i.test(chunk)) { res.title = chunk.charAt(0).toUpperCase() + chunk.slice(1); break; }
    }
    if (!res.title) res.title = input.trim();

    // Hora sin fecha ni repetición -> hoy o mañana
    if (res.repeat === 'none' && !res.date && res.time) {
      const [h, mi] = res.time.split(':').map(Number);
      res.date = (now.getHours() * 60 + now.getMinutes() < h * 60 + mi) ? addDays(0) : addDays(1);
    }
    res.days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    return res;
  }
  root.parseTarea = parse;
  if (typeof module !== 'undefined') module.exports = parse;
})(typeof window !== 'undefined' ? window : globalThis);
