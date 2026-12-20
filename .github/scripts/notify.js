/* Postino gratis di Polisportiva Vico.
   Gira su GitHub Actions (gratis), non su Firebase: niente piano Blaze,
   niente carta. Legge Firestore con una chiave di servizio (service account)
   e manda le notifiche push tramite Firebase Cloud Messaging.

   Tre cose controllate, una alla volta, ogni volta che gira:
   1) nuovo messaggio in "Idee & problemi"
   2) appello non fatto entro sera
   3) un bambino segnato assente
   Per non mandare la stessa notifica più volte, lo stato (cosa è già
   stato notificato) si salva in Firestore, nella collezione "_cron". */

const admin = require('firebase-admin');

const DOPO = 'Dopo scuola sportivo';
const WD = ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì'];
const FB_ADMIN = 'riccardonicchi27@gmail.com';
const ADMIN_EMAILS = ['riccardo.nicchi27@gmail.com', 'riccardonicchi27@gmail.com'];
const APP_URL = 'https://relick345.github.io/Polisportiva-Vico/';
const APPELLO_HOUR = 18; // notifica "appello non fatto" solo dopo questa ora (Europe/Rome)
const KEEP_DAYS = 30; // quanti giorni di storico tenere nello stato, per non farlo crescere all'infinito

function pad(n) { return String(n).padStart(2, '0'); }

function slug(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function romeNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Rome' }));
}

function isoDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DAY_NAMES = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];

function expandedKids(bambini) {
  const out = [...bambini];
  const dopo = {};
  bambini.forEach(k => { if (k.sport === DOPO && !dopo[k.nome]) dopo[k.nome] = k; });
  Object.values(dopo).forEach(src => {
    WD.forEach(g => {
      if (bambini.some(k => k.giorno === g && k.nome === src.nome)) return;
      out.push({ id: slug(g) + '_' + slug(src.nome), nome: src.nome, sport: DOPO, giorno: g, virt: src.id });
    });
  });
  return out;
}

async function main() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) {
    console.log('Manca il secret FIREBASE_SERVICE_ACCOUNT: nessuna notifica inviata.');
    return;
  }
  const svc = JSON.parse(raw);
  admin.initializeApp({ credential: admin.credential.cert(svc) });
  const db = admin.firestore();
  const messaging = admin.messaging();

  const now = romeNow();
  const today = isoDate(now);
  const cutoff = isoDate(new Date(now.getTime() - KEEP_DAYS * 86400000));

  const [stateSnap, tokensSnap, usersSnap, bambiniSnap, feedbackSnap] = await Promise.all([
    db.collection('_cron').doc('state').get(),
    db.collection('fcmTokens').get(),
    db.collection('users').get(),
    db.collection('bambini').get(),
    db.collection('feedback').get(),
  ]);

  const state = stateSnap.exists ? stateSnap.data() : {};
  state.feedback = state.feedback || {};
  state.appelloDates = (state.appelloDates || []).filter(d => d >= cutoff);
  state.assenti = (state.assenti || []).filter(k => k.slice(0, 10) >= cutoff);

  const roleByUid = {};
  usersSnap.forEach(d => { roleByUid[d.id] = d.data().ruolo || 'utente'; });

  const tokens = [];
  tokensSnap.forEach(d => {
    const x = d.data();
    if (!x.token) return;
    const email = (x.email || '').toLowerCase();
    const ruolo = roleByUid[d.id] || (ADMIN_EMAILS.includes(email) ? 'admin' : 'utente');
    const prefs = Object.assign({ chat: true, appello: true, assente: true }, x.prefs || {});
    tokens.push({ uid: d.id, token: x.token, email, ruolo, prefs, admin: ADMIN_EMAILS.includes(email) || ruolo === 'admin' });
  });

  const messages = []; // {token, title, body}
  const seenTokens = new Set(); // evita doppioni se un token compare due volte

  function queue(tok, title, body) {
    if (seenTokens.has(tok.token + '|' + title + '|' + body)) return;
    seenTokens.add(tok.token + '|' + title + '|' + body);
    messages.push({ token: tok.token, notification: { title, body } });
  }

  /* ---------- 1) Nuovo messaggio in "Idee & problemi" ---------- */
  feedbackSnap.forEach(d => {
    const x = d.data();
    const tid = d.id;
    const ts = x.ts && x.ts.toMillis ? x.ts.toMillis() : 0;
    if (!ts) return;
    const last = state.feedback[tid] || 0;
    if (ts <= last) return;
    if (x.unreadAdmin) {
      const admins = tokens.filter(t => t.email === FB_ADMIN && t.prefs.chat);
      admins.forEach(t => queue(t, 'Nuovo messaggio: Idee & problemi', (x.nome || x.email || 'Un utente') + ' ha scritto' + (x.ultimo ? ': ' + x.ultimo.slice(0, 100) : '')));
    }
    if (x.unreadUser) {
      const user = tokens.find(t => t.uid === tid && t.prefs.chat);
      if (user) queue(user, 'Risposta da Polisportiva Vico', x.ultimo ? x.ultimo.slice(0, 120) : 'Hai una nuova risposta');
    }
    state.feedback[tid] = ts;
  });

  /* ---------- 2) Appello non fatto entro sera ---------- */
  const dow = now.getDay();
  if (dow !== 0 && dow !== 6 && now.getHours() >= APPELLO_HOUR && !state.appelloDates.includes(today)) {
    const bambini = [];
    bambiniSnap.forEach(d => bambini.push(Object.assign({ id: d.id }, d.data())));
    const todayName = DAY_NAMES[dow];
    const kids = expandedKids(bambini).filter(k => k.giorno === todayName);
    if (kids.length) {
      const presSnap = await db.collection('presenze').where('date', '==', today).get();
      const stato = {};
      presSnap.forEach(d => { stato[d.data().kidId] = d.data().stato; });
      let p = 0, a = 0, b = 0;
      kids.forEach(k => {
        const s = stato[k.id];
        if (s === 'presente') p++; else if (s === 'assente') a++; else if (s === 'barrato') b++;
      });
      const eff = kids.length - b, done = p + a;
      if (eff > 0 && done < eff) {
        const recipients = tokens.filter(t => t.prefs.appello && (t.admin || t.ruolo === 'allenatore'));
        recipients.forEach(t => queue(t, 'Appello non fatto', `Mancano ancora ${eff - done} bambini da segnare oggi`));
      }
      state.appelloDates.push(today);
    }
  }

  /* ---------- 3) Bambino segnato assente ---------- */
  {
    const bambini = [];
    bambiniSnap.forEach(d => bambini.push(Object.assign({ id: d.id }, d.data())));
    const kidMap = {};
    expandedKids(bambini).forEach(k => { kidMap[k.id] = k.nome; });
    const presSnap = await db.collection('presenze').where('date', '==', today).where('stato', '==', 'assente').get();
    const seen = new Set(state.assenti);
    presSnap.forEach(d => {
      if (seen.has(d.id)) return;
      const x = d.data();
      const nome = kidMap[x.kidId] || 'Un bambino';
      const recipients = tokens.filter(t => t.prefs.assente && (t.admin || t.ruolo === 'allenatore') && t.email !== (x.by || '').toLowerCase());
      recipients.forEach(t => queue(t, 'Bambino assente', `${nome} è stato segnato assente oggi`));
      seen.add(d.id);
    });
    state.assenti = Array.from(seen).filter(k => k.slice(0, 10) >= cutoff);
  }

  /* ---------- invio ---------- */
  if (messages.length) {
    const toSend = messages.map(m => ({
      token: m.token,
      notification: m.notification,
      webpush: { fcmOptions: { link: APP_URL }, notification: { icon: 'icon-192.png' } },
    }));
    const res = await messaging.sendEach(toSend);
    console.log(`Inviate ${res.successCount}/${toSend.length} notifiche.`);
    const badTokens = new Set();
    res.responses.forEach((r, i) => {
      if (!r.success && r.error && (r.error.code === 'messaging/registration-token-not-registered' || r.error.code === 'messaging/invalid-argument')) {
        badTokens.add(toSend[i].token);
      }
    });
    if (badTokens.size) {
      const stale = tokensSnap.docs.filter(d => badTokens.has((d.data() || {}).token));
      await Promise.all(stale.map(d => d.ref.delete().catch(() => {})));
      console.log(`Rimossi ${stale.length} token non più validi.`);
    }
  } else {
    console.log('Niente da notificare questa volta.');
  }

  await db.collection('_cron').doc('state').set(state);
}

main().catch(e => { console.error(e); process.exit(1); });
