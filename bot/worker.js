// Bot de Telegram "Mis Tareas" — Cloudflare Worker + Durable Object + Gemini
// Secretos necesarios (Settings → Variables and Secrets): TELEGRAM_TOKEN, GEMINI_KEY
import { DurableObject } from 'cloudflare:workers';

// ---------- Almacenamiento (un único objeto con todo el estado) ----------
export class Store extends DurableObject {
  async load() { return (await this.ctx.storage.get('state')) || { owner: null, tasks: [], hist: [], last: null }; }
  async save(s) { await this.ctx.storage.put('state', s); }
}
const store = env => env.STORE.get(env.STORE.idFromName('main'));

// ---------- Fechas (Uruguay: UTC-3 fijo) ----------
const pad = n => String(n).padStart(2, '0');
function nowL() { const d = new Date(Date.now() - 3 * 3600e3); return { ymd: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes(), hhmm: d.toISOString().slice(11, 16), iso: d.toISOString().slice(0, 19), dow: d.getUTCDay(), date: d }; }
const dowOf = ymd => new Date(ymd + 'T12:00:00Z').getUTCDay();
const addDays = (ymd, k) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const DN = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DNL = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const tMin = t => t.hora ? +t.hora.slice(0, 2) * 60 + +t.hora.slice(3, 5) : 9999;
function fmtDate(ymd) {
  const n = nowL().ymd; if (ymd === n) return 'hoy'; if (ymd === addDays(n, 1)) return 'mañana'; if (ymd === addDays(n, -1)) return 'ayer';
  return `${DN[dowOf(ymd)]} ${+ymd.slice(8)}/${+ymd.slice(5, 7)}`;
}
function occurs(t, ymd) {
  if (t.repetir === 'diario') return true;
  if (t.repetir === 'semanal') return (t.dias || []).includes(dowOf(ymd));
  if (t.repetir === 'mensual') return +ymd.slice(8) === +t.dia_mes;
  return t.fecha === ymd;
}
const isDone = (t, ymd) => t.repetir === 'no' ? !!t.done : !!(t.doneLog || {})[ymd];
function desc(t) {
  let s;
  if (t.repetir === 'diario') s = 'todos los días';
  else if (t.repetir === 'semanal') { const d = [...(t.dias || [])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); s = d.join() === '1,2,3,4,5' ? 'lunes a viernes' : 'cada ' + d.map(x => DN[x]).join(', '); }
  else if (t.repetir === 'mensual') s = `el ${t.dia_mes} de cada mes`;
  else s = t.fecha ? fmtDate(t.fecha) : 'sin fecha';
  return s + (t.hora ? ' · ' + t.hora : '');
}
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const newId = () => Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5);

// ---------- Telegram ----------
async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
const send = (env, chat, text, buttons) => tg(env, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) });
async function secretOf(env) { const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mt:' + env.TELEGRAM_TOKEN)); return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 40); }

// ---------- Gemini ----------
const MODELS = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash'];
async function gemini(env, prompt, audio) {
  const parts = [{ text: prompt }]; if (audio) parts.push({ inline_data: { mime_type: audio.mime, data: audio.b64 } });
  const body = JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } });
  const models = env.GEMINI_MODEL ? [env.GEMINI_MODEL, ...MODELS] : MODELS;
  let lastErr = '';
  for (const m of models) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY }, body });
    if (r.status === 404) { lastErr = `${m}: modelo no disponible`; continue; }
    const j = await r.json();
    if (!r.ok) { lastErr = `${m}: ${j.error?.message || r.status}`; if (r.status === 404) continue; throw new Error(lastErr); }
    const txt = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '{}';
    return JSON.parse(txt.replace(/^```json\s*|```$/g, ''));
  }
  throw new Error(lastErr || 'Gemini no respondió');
}
function buildPrompt(st, n) {
  const tasks = st.tasks.map(t => ({ id: t.id, titulo: t.titulo, repetir: t.repetir, dias: t.dias, fecha: t.fecha, hora: t.hora, dia_mes: t.dia_mes, hecha_hoy: isDone(t, n.ymd) }));
  return `Sos el asistente personal de tareas del trabajo de Seba (Uruguay). Hablás en español rioplatense, breve y amigable, con algún emoji.
Ahora es ${DNL[n.dow]} ${n.ymd} ${n.hhmm} (hora de Montevideo).
Tareas actuales (JSON): ${JSON.stringify(tasks)}
Última tarea creada o mencionada: ${st.last || 'ninguna'}
Conversación reciente: ${JSON.stringify(st.hist.slice(-8))}

El mensaje del usuario viene a continuación (texto o audio). Interpretalo y respondé SOLO un JSON con esta forma:
{"transcripcion": "lo que dijo, si fue audio",
 "acciones": [
   {"tipo":"crear","titulo":"Texto corto con mayúscula inicial","repetir":"no|diario|semanal|mensual","dias":[0-6 donde 0=domingo],"fecha":"YYYY-MM-DD o null","hora":"HH:MM o null","dia_mes":número o null},
   {"tipo":"completar","id":"...","fecha":"YYYY-MM-DD"},
   {"tipo":"descompletar","id":"...","fecha":"YYYY-MM-DD"},
   {"tipo":"borrar","id":"..."},
   {"tipo":"editar","id":"...", y solo los campos que cambian (titulo, repetir, dias, fecha, hora, dia_mes)},
   {"tipo":"listar","desde":"YYYY-MM-DD","hasta":"YYYY-MM-DD"} o {"tipo":"listar","todas":true}
 ],
 "respuesta": "lo que le contestás"}
Reglas:
- Para "en X minutos/horas" calculá fecha y hora exactas sumando a la hora actual. "Al mediodía"=12:00. "A las 3" sin aclarar en horario de trabajo = 15:00.
- Si dice una hora sin día ni repetición: hoy si todavía no pasó, si no mañana.
- "Todos los martes" = semanal [2]. "De lunes a viernes" = semanal [1,2,3,4,5]. "Todos los días" = diario. "El 5 de cada mes" = mensual dia_mes 5.
- Si menciona una tarea existente (por nombre parecido o "esa", "la última"), usá su id. Nunca inventes ids.
- Si pide ver tareas ("qué tengo hoy", "qué me falta", "qué tengo esta semana") usá "listar"; la lista la arma el sistema, vos poné una respuesta corta de introducción.
- Si en un mensaje pide varias cosas, poné varias acciones.
- Si es charla o algo que no es una tarea, respondé corto sin acciones.
- Si algo es ambiguo y no se puede deducir, preguntá en "respuesta" sin acciones.
- En "respuesta" no repitas el detalle de las tareas creadas (el sistema lo muestra).`;
}

// ---------- Acciones ----------
function markDone(t, ymd, n) { if (t.repetir === 'no') { t.done = true; t.doneAt = n.iso; } else { t.doneLog = t.doneLog || {}; t.doneLog[ymd] = n.iso; } }
function listText(st, desde, hasta, todas) {
  const n = nowL();
  if (todas) {
    const act = st.tasks.filter(t => t.repetir !== 'no' || !t.done).sort((a, b) => (a.repetir === 'no' ? 1 : 0) - (b.repetir === 'no' ? 1 : 0) || tMin(a) - tMin(b));
    if (!act.length) return { text: 'No tenés tareas activas 🙌', btn: [] };
    return { text: '📋 <b>Todas tus tareas</b>\n' + act.map(t => `• ${esc(t.titulo)} — <i>${desc(t)}</i>`).join('\n'), btn: [] };
  }
  let text = '', btn = [];
  for (let d = desde; d <= hasta; d = addDays(d, 1)) {
    const items = st.tasks.filter(t => occurs(t, d) || (d === n.ymd && t.repetir === 'no' && !t.done && (!t.fecha || t.fecha < d))).sort((a, b) => tMin(a) - tMin(b));
    if (!items.length) continue;
    text += `\n📅 <b>${fmtDate(d)[0].toUpperCase() + fmtDate(d).slice(1)}</b>\n`;
    for (const t of items) {
      const done = isDone(t, d);
      text += `${done ? '✅' : '⬜'} ${t.hora ? t.hora + ' ' : ''}${done ? '<s>' + esc(t.titulo) + '</s>' : esc(t.titulo)}${t.fecha && t.fecha < d && !done ? ' <i>(atrasada)</i>' : ''}\n`;
      if (!done && btn.length < 8) btn.push([{ text: `✓ ${t.titulo.slice(0, 30)}`, callback_data: `d|${t.id}|${d}` }]);
    }
  }
  return { text: text.trim() || 'No tenés nada en esas fechas 🙌', btn };
}
async function applyActions(env, st, res, chat) {
  const n = nowL(); const created = []; let list = null; const notes = [];
  for (const a of res.acciones || []) {
    const t = a.id && st.tasks.find(x => x.id === a.id);
    if (a.tipo === 'crear' && a.titulo) {
      const nt = { id: newId(), titulo: a.titulo, repetir: ['diario', 'semanal', 'mensual'].includes(a.repetir) ? a.repetir : 'no', dias: a.dias || [], fecha: a.fecha || null, hora: a.hora || null, dia_mes: a.dia_mes || null, creada: n.iso, done: false, doneLog: {} };
      if (nt.repetir !== 'no') nt.fecha = null;
      st.tasks.push(nt); created.push(nt); st.last = `${nt.id} (${nt.titulo})`;
    } else if (a.tipo === 'completar' && t) { markDone(t, a.fecha || n.ymd, n); notes.push(`✅ <b>${esc(t.titulo)}</b> hecha a las ${n.hhmm}`); st.last = `${t.id} (${t.titulo})`; }
    else if (a.tipo === 'descompletar' && t) { if (t.repetir === 'no') { t.done = false; t.doneAt = null; } else delete (t.doneLog || {})[a.fecha || n.ymd]; notes.push(`↩️ <b>${esc(t.titulo)}</b> vuelve a pendiente`); }
    else if (a.tipo === 'borrar' && t) { st.tasks = st.tasks.filter(x => x !== t); notes.push(`🗑️ Borré <b>${esc(t.titulo)}</b>`); }
    else if (a.tipo === 'editar' && t) { for (const k of ['titulo', 'repetir', 'dias', 'fecha', 'hora', 'dia_mes']) if (k in a) t[k] = a[k]; if (t.repetir !== 'no') t.fecha = null; t.notified = null; notes.push(`✏️ <b>${esc(t.titulo)}</b> → ${desc(t)}`); st.last = `${t.id} (${t.titulo})`; }
    else if (a.tipo === 'listar') list = a.todas ? listText(st, null, null, true) : listText(st, a.desde || n.ymd, a.hasta || a.desde || n.ymd);
  }
  let text = esc(res.respuesta || (created.length ? 'Listo ✅' : '👍'));
  for (const c of created) text += `\n📌 <b>${esc(c.titulo)}</b> — <i>${desc(c)}</i>${c.repetir !== 'no' ? ' 🔁' : ''}`;
  if (notes.length) text += '\n' + notes.join('\n');
  let btn = created.length === 1 ? [[{ text: '↩️ Deshacer', callback_data: `u|${created[0].id}` }]] : null;
  if (list) { text += '\n\n' + list.text; if (list.btn.length) btn = list.btn; }
  await send(env, chat, text, btn);
  return text;
}

// ---------- Manejo de mensajes ----------
async function onMessage(env, msg) {
  const chat = msg.chat.id, S = store(env); const st = await S.load();
  if (!st.owner) { st.owner = chat; await S.save(st); }
  if (st.owner !== chat) return send(env, chat, 'Este bot es privado 🔒');
  const text = (msg.text || '').trim();
  const n = nowL();
  if (text === '/start' || text === '/ayuda') return send(env, chat, '¡Hola Seba! 👋 Soy tu asistente de tareas.\n\nMandame un <b>audio</b> o escribime, por ejemplo:\n• "Contar bolsas todos los martes a las 14"\n• "Avisame en 10 minutos de llamar a Edu"\n• "¿Qué tengo hoy?" / "¿qué tengo esta semana?"\n• "Ya hice contar bolsas"\n• "Pasá la de las bolsas a las 15"\n• "Borrá la de las bolsas"\n\nComandos: /hoy /manana /semana /todas');
  if (text === '/hoy' || text === '/manana' || text === '/semana' || text === '/todas') {
    const l = text === '/todas' ? listText(st, null, null, true) : text === '/hoy' ? listText(st, n.ymd, n.ymd) : text === '/manana' ? listText(st, addDays(n.ymd, 1), addDays(n.ymd, 1)) : listText(st, n.ymd, addDays(n.ymd, 6));
    return send(env, chat, l.text, l.btn.length ? l.btn : null);
  }
  let audio = null;
  const media = msg.voice || msg.audio || msg.video_note;
  if (media) {
    const f = await tg(env, 'getFile', { file_id: media.file_id });
    const bin = await (await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${f.result.file_path}`)).arrayBuffer();
    let s = ''; const u = new Uint8Array(bin); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    audio = { mime: msg.video_note ? 'video/mp4' : (media.mime_type || 'audio/ogg'), b64: btoa(s) };
  } else if (!text) return send(env, chat, 'Por ahora entiendo texto y audios 🙂');
  tg(env, 'sendChatAction', { chat_id: chat, action: 'typing' });
  let res;
  try { res = await gemini(env, buildPrompt(st, n) + (audio ? '\n\n[El usuario mandó un audio, adjunto.]' : `\n\nMensaje del usuario: ${text}`), audio); }
  catch (e) { return send(env, chat, '⚠️ No pude procesarlo con la IA: ' + esc(e.message)); }
  const said = audio ? (res.transcripcion || '(audio)') : text;
  const out = await applyActions(env, st, res, chat);
  st.hist.push({ u: said, b: out.replace(/<[^>]+>/g, '').slice(0, 300) }); st.hist = st.hist.slice(-10);
  await S.save(st);
}
async function onCallback(env, cq) {
  const S = store(env); const st = await S.load(); const chat = cq.message.chat.id;
  if (st.owner !== chat) return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  const [k, id, d] = cq.data.split('|'); const t = st.tasks.find(x => x.id === id); const n = nowL();
  let note = '';
  if (!t) note = 'Esa tarea ya no existe';
  else if (k === 'd') { markDone(t, d || n.ymd, n); note = `✅ ${t.titulo} — hecha ${n.hhmm}`; }
  else if (k === 'u') { st.tasks = st.tasks.filter(x => x !== t); note = `↩️ Saqué "${t.titulo}"`; }
  else if (k === 's' || k === 'S') {
    const mins = k === 's' ? 10 : 60; const dd = new Date(Date.now() - 3 * 3600e3 + mins * 60000);
    st.tasks.push({ id: newId(), titulo: t.titulo, repetir: 'no', dias: [], fecha: dd.toISOString().slice(0, 10), hora: dd.toISOString().slice(11, 16), creada: n.iso, done: false, doneLog: {}, snoozeOf: t.id });
    if (t.repetir === 'no') { t.done = true; t.doneAt = null; t.postergada = true; }
    note = `⏰ Te lo recuerdo a las ${dd.toISOString().slice(11, 16)}`;
  }
  await S.save(st);
  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: note });
  if (t && cq.message.reply_markup) {
    const kb = cq.message.reply_markup.inline_keyboard.filter(row => !row.some(b => b.callback_data === cq.data) && !(k !== 'd' && row.some(b => b.callback_data?.includes('|' + id))));
    await tg(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: kb } });
  }
  await send(env, chat, esc(note));
}

// ---------- Recordatorios (cada minuto) ----------
async function tick(env) {
  const S = store(env); const st = await S.load(); if (!st.owner) return;
  const n = nowL(); let changed = false;
  for (const t of st.tasks) {
    if (!t.hora || !occurs(t, n.ymd) || isDone(t, n.ymd) || t.notified === n.ymd) continue;
    const m = tMin(t);
    if (n.min >= m && n.min - m <= 180) {
      t.notified = n.ymd; changed = true;
      await send(env, st.owner, `⏰ <b>Recordatorio:</b> ${esc(t.titulo)}${t.repetir !== 'no' ? ' 🔁' : ''}`, [[{ text: '✓ Hecha', callback_data: `d|${t.id}|${n.ymd}` }, { text: '+10 min', callback_data: `s|${t.id}` }, { text: '+1 h', callback_data: `S|${t.id}` }]]);
    }
  }
  // limpieza: tareas puntuales hechas hace más de 60 días
  const lim = addDays(n.ymd, -60); const before = st.tasks.length;
  st.tasks = st.tasks.filter(t => !(t.repetir === 'no' && t.done && (t.doneAt || t.creada || '').slice(0, 10) < lim));
  if (st.tasks.length !== before) changed = true;
  if (changed) await S.save(st);
}

// Limpia espacios, saltos de línea o comillas pegadas sin querer en los secretos
const cleanEnv = env => ({ ...env, TELEGRAM_TOKEN: String(env.TELEGRAM_TOKEN || '').replace(/[\s"']/g, '').replace(/^bot/, ''), GEMINI_KEY: String(env.GEMINI_KEY || '').replace(/[\s"']/g, ''), STORE: env.STORE });

export default {
  async fetch(req, env, ctx) {
    env = cleanEnv(env);
    const url = new URL(req.url);
    if (!env.TELEGRAM_TOKEN || !env.GEMINI_KEY) return new Response('Faltan los secretos TELEGRAM_TOKEN y/o GEMINI_KEY', { status: 500 });
    if (url.pathname === '/setup') {
      const r = await tg(env, 'setWebhook', { url: `${url.origin}/tg`, secret_token: await secretOf(env), allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
      await tg(env, 'setMyCommands', { commands: [{ command: 'hoy', description: 'Tareas de hoy' }, { command: 'manana', description: 'Tareas de mañana' }, { command: 'semana', description: 'Próximos 7 días' }, { command: 'todas', description: 'Todas las tareas' }, { command: 'ayuda', description: 'Cómo usarme' }] });
      if (!r.ok) {
        const tOk = /^\d{6,}:[\w-]{30,}$/.test(env.TELEGRAM_TOKEN), gOk = /^AIza[\w-]{30,}$/.test(env.GEMINI_KEY);
        const swapped = /^AIza/.test(env.TELEGRAM_TOKEN) && /^\d+:/.test(env.GEMINI_KEY);
        return new Response(`❌ Telegram rechazó el token (${r.description}).\nFormato TELEGRAM_TOKEN: ${tOk ? 'parece correcto (quizás revocado o de otro bot)' : 'NO parece un token de bot'}\nFormato GEMINI_KEY: ${gOk ? 'parece correcto' : 'NO parece una clave de Gemini'}${swapped ? '\n⚠️ Parece que las dos claves están invertidas.' : ''}`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
      const me = await tg(env, 'getMe', {});
      return new Response(r.ok ? `✅ Listo. Abrí Telegram y mandale /start a @${me.result?.username}` : 'Error: ' + JSON.stringify(r), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (url.pathname === '/tg' && req.method === 'POST') {
      if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== await secretOf(env)) return new Response('no', { status: 401 });
      const u = await req.json();
      ctx.waitUntil((async () => {
        try { if (u.message) await onMessage(env, u.message); else if (u.callback_query) await onCallback(env, u.callback_query); }
        catch (e) { const chat = u.message?.chat.id || u.callback_query?.message.chat.id; if (chat) await send(env, chat, '⚠️ Error: ' + esc(e.message)); }
      })());
      return new Response('ok');
    }
    return new Response('Bot Mis Tareas funcionando ✅ — entrá a /setup una vez para conectarlo con Telegram.', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
  async scheduled(ev, env, ctx) { ctx.waitUntil(tick(cleanEnv(env))); },
};
