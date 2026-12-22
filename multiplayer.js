/* =====================================================================
   GasGame — multiplayer.js
   Moteur multijoueur en ligne (JavaScript natif, aucun build).
   Firebase Realtime Database + Authentification anonyme.

   Le SDK Firebase est chargé à la demande depuis le CDN officiel (gstatic),
   uniquement quand on ouvre le mode "En ligne" : les parties solo restent
   100 % hors-ligne et inchangées.

   Principe : une partie = un "salon" (room) dans la base.
     rooms/<code>/players/{p1..p5}  les places (uid anonyme + pseudo) : 2 pour un duel, 2 à 5 pour un jeu à plusieurs ("max")
     rooms/<code>/moves/<n>         journal des coups (jamais modifié)
     rooms/<code>/turn, moveCount   à qui de jouer, nombre de coups
     rooms/<code>/result            fin de partie (écrit une seule fois)
     rooms/<code>/chat/{p1..p5}/<n> messages du chat : chacun n'écrit QUE dans son dossier
     rooms/<code>/sec, rev          (bataille navale) empreinte de la flotte, puis révélation en fin de partie
   Tous les navigateurs rejouent le même journal avec les mêmes règles de jeu :
   chacun CONTRÔLE les coups des autres (voir "limites" dans MULTIJOUEUR.md).

   Chaque page de jeu fournit un "adaptateur" (voir GasMP.register).
   ===================================================================== */
(function () {
'use strict';

/* ───────────── Constantes ───────────── */
const SDK_BASE = 'https://www.gstatic.com/firebasejs/10.14.1/';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';        // 32 symboles, sans 0/O/1/I
const CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;                       // 12 x 5 bits = 60 bits d'aléa
const ROOM_TTL = 24 * 60 * 60 * 1000;                         // un salon expire après 24 h
const NAME_MAX = 20;
const CLAIM_AFTER = 30000;                                    // adversaire hors-ligne depuis 30 s => on peut réclamer
const CHAT_MAX = 300;                                         // caractères par message (les règles Firebase imposent la même limite)
const CHAT_LIMIT = 100;                                       // messages par joueur et par salon (idem dans les règles : n < 100)
const CHAT_GAP = 700;                                         // délai minimum entre deux messages (ms), côté navigateur
const PAGES = { connect4: 'puissance4.html', chess: 'echecs_dames.html', checkers: 'echecs_dames.html', morpion: 'morpion.html', pendu: 'pendu.html', mastermind: 'mastermind.html', bataille: 'bataille.html', colonnes: 'colonnes.html', couleurs: 'couleurs.html' };
const LABELS = { connect4: 'Puissance 4', chess: 'Échecs', checkers: 'Dames', morpion: 'Morpion', pendu: 'Pendu', mastermind: 'Mastermind', bataille: 'Bataille navale', colonnes: 'Colonnes', couleurs: 'Couleurs' };
const MAX_SEATS = 5;                                          // jeux à plusieurs : 2 à 5 joueurs (les règles Firebase imposent la même limite)

/* ───────────── État global ───────────── */
let sdk = null, db = null, user = null, ready = null;
let serverOffset = 0, connected = true;
const games = {};          // game -> configuration enregistrée par la page
let S = null;              // session en cours (une seule à la fois)
let modal = null, modalGame = null, bar = null, toastBox = null, barRefs = null, booted = false;
let chatWanted = false;    // panneau de chat ouvert ? (gardé d'un salon à l'autre : la revanche le laisse ouvert)

/* ───────────── Petits outils ───────────── */
class GErr extends Error { constructor(code, msg) { super(msg); this.code = code; } }

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of kids) if (c != null) el.append(c);          // append(string) = texte, jamais du HTML
  return el;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isDenied = e => /permission_denied/i.test(String(e && (e.code || e.message)));
const serverNow = () => Date.now() + serverOffset;

function toast(msg, kind) {
  if (!toastBox) { toastBox = h('div', { class: 'gasmp-toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastBox); }
  const t = h('div', { class: 'gasmp-toast ' + (kind || '') }, msg);
  toastBox.append(t);
  setTimeout(() => t.remove(), 4800);
}
async function copy(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch (e) { window.prompt('Copie ceci :', text); }
}

function explain(e) {
  if (e instanceof GErr) return e.message;
  const txt = String((e && (e.code || '')) + ' ' + (e && e.message || e));
  if (/operation-not-allowed|admin-restricted/i.test(txt)) return 'La connexion anonyme est désactivée : active-la dans Firebase → Authentication → Sign-in method.';
  if (/invalid-api-key|api-key-not-valid/i.test(txt)) return 'Clé API Firebase invalide : vérifie firebase-config.js.';
  if (/network/i.test(txt)) return 'Réseau indisponible. Vérifie ta connexion puis réessaie.';
  if (/unauthorized-domain/i.test(txt)) return 'Domaine non autorisé : ajoute ton domaine GitHub Pages dans Firebase → Authentication → Settings → Authorized domains.';
  if (isDenied(e)) return 'Action refusée par le serveur (salon plein, expiré, partie finie ou ce n’est pas ton tour).';
  return 'Erreur : ' + txt.trim().slice(0, 140);
}

/* ───────────── Pseudo ───────────── */
function cleanName(s) {
  return String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}
function getName() {
  let n = '';
  try { n = cleanName(localStorage.getItem('gasgame_pseudo')); } catch (e) {}
  if (!n) { n = 'Joueur' + (1000 + Math.floor(Math.random() * 9000)); saveName(n); }
  return n;
}
function saveName(n) { try { localStorage.setItem('gasgame_pseudo', n); } catch (e) {} }
async function setName(raw) {
  const n = cleanName(raw);
  if (!n) return getName();
  saveName(n);
  if (S && !S.left && sdk) {
    try { await sdk.set(ref(S, 'players/p' + S.seat + '/name'), n); }
    catch (e) { toast('Pseudo non synchronisé : ' + explain(e), 'err'); }
  }
  return n;
}

/* ───────────── Codes de salon ───────────── */
function newRoomId() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, x => ALPHABET[x & 31]).join('');      // 256 % 32 == 0 : tirage uniforme
}
const formatCode = id => id.replace(/(.{4})(?=.)/g, '$1-');
function parseCode(raw) {
  let s = String(raw || '').trim();
  const m = s.match(/[?&]room=([^&#\s]+)/i);                  // accepte un lien complet collé
  if (m) s = m[1];
  s = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return CODE_RE.test(s) ? s : null;
}
const inviteLink = id => location.origin + location.pathname + '?room=' + id;
function roomFromUrl() { try { return parseCode(new URLSearchParams(location.search).get('room')); } catch (e) { return null; } }

/* ───────────── Score "en ligne" (local à cet appareil) ───────────── */
function readScore(game) {
  try { const s = JSON.parse(localStorage.getItem('gasmp_score_' + game)); if (s && typeof s.w === 'number') return s; } catch (e) {}
  return { w: 0, l: 0, d: 0 };
}
function bumpScore(game, k) {
  const s = readScore(game); s[k]++;
  try { localStorage.setItem('gasmp_score_' + game, JSON.stringify(s)); } catch (e) {}
}
function resetScore(game) {
  game = game || (S && S.game); if (!game) return;
  try { localStorage.removeItem('gasmp_score_' + game); } catch (e) {}
  render();
}
function markScored(id) {                                     // true la première fois seulement (évite de compter 2 fois après un rechargement)
  let list = [];
  try { list = JSON.parse(localStorage.getItem('gasmp_scored')) || []; } catch (e) {}
  if (list.includes(id)) return false;
  list.push(id);
  try { localStorage.setItem('gasmp_scored', JSON.stringify(list.slice(-60))); } catch (e) {}
  return true;
}

/* ───────────── Secret caché (pendu / mastermind) : engagement par hash ───────────── */
async function sha256(str) {
  if (!(window.crypto && crypto.subtle)) throw new GErr('crypto', 'Contexte non sécurisé : ouvre le site en HTTPS (GitHub Pages) pour jouer en ligne à ce jeu.');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}
function randomHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); }

/* ───────────── Firebase : chargement, connexion anonyme ───────────── */
function isConfigured() {
  const c = window.GASGAME_FIREBASE_CONFIG;
  return !!(c && c.apiKey && c.databaseURL && !/REMPLACE|YOUR_|xxx/i.test(c.apiKey + c.databaseURL));
}
async function loadSdk() {
  if (sdk) return sdk;
  if (window.__gasmpSdk) { sdk = window.__gasmpSdk; return sdk; }        // point d'entrée pour les tests
  const [a, d, u] = await Promise.all([
    import(SDK_BASE + 'firebase-app.js'),
    import(SDK_BASE + 'firebase-database.js'),
    import(SDK_BASE + 'firebase-auth.js')
  ]);
  sdk = Object.assign({}, a, d, u);
  return sdk;
}
function ensureReady() {
  if (ready) return ready;
  ready = (async () => {
    if (!isConfigured()) throw new GErr('config', 'Le multijoueur n’est pas encore configuré : renseigne firebase-config.js (voir MULTIJOUEUR.md).');
    const s = await loadSdk();
    const app = s.initializeApp(window.GASGAME_FIREBASE_CONFIG);
    db = s.getDatabase(app);
    const auth = s.getAuth(app);
    await new Promise((resolve, reject) => {
      const off = s.onAuthStateChanged(auth, u => { if (u) { off(); user = u; resolve(); } }, reject);
      s.signInAnonymously(auth).catch(reject);
    });
    s.onValue(s.ref(db, '.info/serverTimeOffset'), snap => { serverOffset = snap.val() || 0; });
    s.onValue(s.ref(db, '.info/connected'), snap => { connected = snap.val() === true; render(); });
  })();
  ready.catch(() => { ready = null; });                                    // on pourra réessayer
  return ready;
}
const ref = (T, path) => sdk.ref(db, 'rooms/' + T.id + (path ? '/' + path : ''));

/* ───────────── Création / jonction d'un salon ───────────── */
async function createRoom(game, seat, first, opts, max) {
  await ensureReady();
  for (let i = 0; i < 4; i++) {
    const id = newRoomId(), me = 'p' + seat;
    const room = {
      game: game, createdAt: sdk.serverTimestamp(), turn: 'p' + first, moveCount: 0,
      players: { [me]: { uid: user.uid, name: getName() } },
      presence: { [me]: true }
    };
    if (max) room.max = max;                                                // uniquement pour les jeux à plusieurs (absent = duel à 2)
    if (opts && Object.keys(opts).length) room.opts = opts;
    try { await sdk.set(sdk.ref(db, 'rooms/' + id), room); return id; }   // une seule écriture : le salon naît d'un coup
    catch (e) { if (!isDenied(e) || i === 3) throw e; }                   // collision d'identifiant (quasi impossible) : on retente
  }
}

async function joinRoom(id, isKnown) {
  await ensureReady();
  let snap;
  try { snap = await sdk.get(sdk.ref(db, 'rooms/' + id)); }
  catch (e) { if (isDenied(e)) throw new GErr('full', 'Ce salon est complet ou inaccessible.'); throw e; }
  if (!snap.exists()) throw new GErr('notfound', 'Salon introuvable : code incorrect ou salon supprimé.');
  const room = snap.val();
  if (isKnown && !isKnown(room.game)) {
    const ge = new GErr('wrongGame', 'Ce code est pour « ' + (LABELS[room.game] || room.game) + ' » : ouvre la page ' + (PAGES[room.game] || '') + ' avec ce même code.');
    ge.game = room.game;
    throw ge;                                                              // la fenêtre de salon redirige alors vers la bonne page
  }
  const players = room.players || {};
  const max = room.max || 2;
  const mine = Object.keys(players).find(k => /^p[1-5]$/.test(k) && players[k] && players[k].uid === user.uid);
  if (typeof room.createdAt === 'number' && serverNow() > room.createdAt + ROOM_TTL && !room.result) {
    throw new GErr('expired', 'Ce salon a expiré (24 h sans fin de partie).');
  }
  if (mine) return { room, seat: Number(mine[1]), resumed: true };         // reprise après rechargement / changement d'onglet
  if (room.result) throw new GErr('finished', 'Cette partie est déjà terminée.');
  let free = 0;
  for (let k = 1; k <= max && !free; k++) if (!players['p' + k]) free = k;
  if (!free) throw new GErr('full', 'Ce salon est déjà complet (' + max + ' joueurs).');
  let r;
  try {
    // Transaction : si deux personnes cliquent en même temps, une seule obtient la place.
    r = await sdk.runTransaction(sdk.ref(db, 'rooms/' + id + '/players/p' + free),
      cur => cur === null ? { uid: user.uid, name: getName() } : undefined);
  } catch (e) { if (isDenied(e)) throw new GErr('full', 'Impossible de rejoindre : salon complet, expiré ou terminé.'); throw e; }
  if (!r.committed) throw new GErr('full', 'Quelqu’un vient de prendre la place : le salon est complet.');
  return { room, seat: free };
}

/* ───────────── Session de jeu ───────────── */
const nm = (T, k) => T.names[k] || ('Joueur ' + k);
const seatKey = k => 'p' + k;
const seatNo = k => (typeof k === 'string' && /^p[1-5]$/.test(k)) ? Number(k[1]) : 0;                       // 'p3' -> 3 (0 si invalide)
const seatsOf = T => { const a = []; for (let k = 1; k <= T.max; k++) a.push(k); return a; };               // [1..max]
const othersOf = T => seatsOf(T).filter(k => k !== T.seat);
const allSeated = T => seatsOf(T).every(k => T.seated[k]);
const seatedCount = T => seatsOf(T).filter(k => T.seated[k]).length;
const ctxOf = T => ({ seat: T.seat, id: T.id, game: T.game, opts: T.opts, max: T.max, party: T.party, name: k => nm(T, k) });
// joueur qui a la main après un coup : l'adaptateur peut imposer "next" ; sinon duel = l'autre joueur, jeu à plusieurs = place suivante
function nextAfter(T, by, out) {
  const n = out && out.next;
  if (Number.isInteger(n) && n >= 1 && n <= T.max) return n;
  return T.party ? (by % T.max) + 1 : 3 - by;
}

async function enter(game, id, seat, max) {
  const cfg = games[game], ad = cfg.adapter;
  const T = {
    id, seat, game, ad, cfg, opts: {},
    max: max || 2, party: !!cfg.party,                                       // nombre de places ; jeu à plusieurs = fin "interrompue" possible, pas de forfait
    over: false, result: null, left: false,
    applied: 0, turn: ad.first || 1,
    names: {}, seated: {}, present: {}, lastSeen: {}, warn: '',
    synced: false, pending: new Map(), optimistic: new Set(),
    offs: [], timers: [], nextRoom: null, offlineSince: 0,
    commit: null, revealed: null, remoteResult: null, roomTurn: null, turnStrikes: 0, inflight: 0, ready: false, seenCommit: '', seenReveal: '',
    sec: {}, rev: {}, seenSec: {}, seenRev: {},
    chat: [], chatKeys: new Set(), chatInit: false, chatSeen: 0, chatOpen: false, chatNext: 0, chatLast: 0
  };
  for (let k = 1; k <= T.max; k++) { T.names[k] = ''; T.seated[k] = false; T.present[k] = false; T.lastSeen[k] = 0; }
  S = T;
  if (cfg.onEnter) cfg.onEnter();
  document.body.classList.add('gasmp-on');
  buildBar(T);
  try {
    const snap = await sdk.get(ref(T));
    if (!snap.exists()) throw new GErr('notfound', 'Salon introuvable.');
    const room = snap.val();
    T.opts = room.opts || {};
    T.commit = room.commit || null; T.revealed = room.reveal || null;
    T.sec = room.sec || {}; T.rev = room.rev || {};
    T.remoteResult = room.result || null; T.roomTurn = room.turn || null;
    T.nextRoom = room.nextRoom || null;
    applyPlayers(T, room.players);
    applyPresence(T, room.presence);
    bindPresence(T);
    resetAdapter(T);
    loadMoves(T, room.moves);
    drain(T);
    T.synced = true;
    if (T.remoteResult && !T.over) handleRemoteResult(T, T.remoteResult);
    if (T.over && !T.remoteResult && T.result && /^(rules|illegal)$/.test(T.result.reason)) claimResult(T, T.result);
    if (T.over && T.revealed) forwardReveal(T);
    if (T.over) forwardRevs(T);
    attach(T);
    try { localStorage.setItem('gasmp_last', JSON.stringify({ game, id })); } catch (e) {}
    if (!T.over) { ad.onTurn && ad.onTurn(T.turn); ad.onIdle && ad.onIdle(); }
    if (allSeated(T) && !T.ready) { T.ready = true; ad.onReady && ad.onReady(); }
    render();
  } catch (e) {
    console.warn(e);
    toast(explain(e), 'err');
    await leave({ quiet: true });
  }
}

function resetAdapter(T) {
  T.applied = 0; T.turn = T.ad.first || 1; T.over = false; T.result = null;
  T.pending.clear(); T.optimistic.clear();
  T.ad.reset(ctxOf(T));
  if (T.commit) { T.seenCommit = JSON.stringify(T.commit); T.ad.onCommit && T.ad.onCommit(T.commit); }
  T.seenSec = {}; T.seenRev = {};
  forwardSecrets(T);                                                         // engagements déjà présents (reprise après rechargement)
}
function loadMoves(T, moves) {
  const arr = moves ? Object.values(moves).filter(m => m && typeof m.n === 'number') : [];
  arr.forEach(m => T.pending.set(m.n, m));
}

function applyPlayers(T, players) {
  players = players || {};
  for (const k of seatsOf(T)) {
    const p = players[seatKey(k)];
    T.seated[k] = !!p;
    T.names[k] = p ? (cleanName(p.name) || 'Joueur ' + k) : '';
  }
}
// présence : true = en ligne ; un nombre = date (écrite par le SERVEUR) de la dernière déconnexion
function applyPresence(T, v) {
  v = v || {};
  for (const k of seatsOf(T)) {
    const x = v['p' + k];
    T.present[k] = x === true;
    T.lastSeen[k] = typeof x === 'number' ? x : 0;
  }
  // depuis quand (au plus tôt) un autre joueur est-il hors-ligne ? 0 = tout le monde est là
  const since = othersOf(T).filter(k => T.seated[k] && !T.present[k]).map(k => T.lastSeen[k] || T.offlineSince || serverNow());
  T.offlineSince = since.length ? Math.min(...since) : 0;
}

function bindPresence(T) {
  const pRef = ref(T, 'presence/p' + T.seat);
  T.presRef = pRef;
  const off = sdk.onValue(sdk.ref(db, '.info/connected'), snap => {
    if (snap.val() !== true || S !== T || T.left) return;
    // à chaque (re)connexion : on s'annonce présent ; si on coupe, le SERVEUR écrit lui-même l'heure de départ
    sdk.onDisconnect(pRef).set(sdk.serverTimestamp()).then(() => sdk.set(pRef, true)).catch(() => {});
  });
  T.offs.push(off);
}

function attach(T) {
  const on = (path, cb) => {
    const off = sdk.onValue(ref(T, path), snap => { if (S === T && !T.left) cb(snap.val()); }, err => onListenError(T, err));
    T.offs.push(off);
  };
  on('players', v => {
    applyPlayers(T, v);
    T.ad.onNames && T.ad.onNames();
    if (allSeated(T) && !T.ready) { T.ready = true; T.ad.onReady && T.ad.onReady(); if (T.synced && !T.over) { T.ad.onTurn && T.ad.onTurn(T.turn); T.ad.onIdle && T.ad.onIdle(); } }
    render();
    renderChat(T);                                                          // un pseudo a pu changer : les messages l'affichent
  });
  on('chat', v => applyChat(T, v));
  on('presence', v => { applyPresence(T, v); render(); });
  on('result', v => { if (v) { T.remoteResult = v; handleRemoteResult(T, v); } });
  on('turn', v => { T.roomTurn = v; scheduleTurnCheck(T); });
  on('nextRoom', v => {
    if (v && v !== T.id && v !== T.nextRoom) { T.nextRoom = v; if (T.over) toast('🔁 Revanche proposée ! Clique sur « Rejoindre la revanche ».'); }
    else if (v) T.nextRoom = v;
    render();
  });
  on('commit', v => {
    if (!v) return;
    const j = JSON.stringify(v);
    if (j === T.seenCommit) return;
    T.seenCommit = j; T.commit = v;
    T.ad.onCommit && T.ad.onCommit(v);
    render();
  });
  on('reveal', v => { if (!v) return; T.revealed = v; if (T.over) forwardReveal(T); });
  on('sec', v => { if (!v) return; T.sec = v; forwardSecrets(T); render(); });                       // bataille navale : engagements des flottes
  on('rev', v => { if (!v) return; T.rev = v; if (T.over) forwardRevs(T); });                       // … et révélations (une fois la partie finie)
  // Nouveaux coups : les anciens sont ignorés (déjà joués grâce au get() initial)
  const off = sdk.onChildAdded(ref(T, 'moves'), snap => {
    if (S !== T || T.left) return;
    const m = snap.val();
    if (!m || typeof m.n !== 'number') return;
    if (m.n < T.applied) { T.optimistic.delete(m.n); return; }          // écho d'un coup déjà joué localement
    T.pending.set(m.n, m);
    if (T.synced) drain(T);
  }, err => onListenError(T, err));
  T.offs.push(off);
  T.timers.push(setInterval(() => { if (T.offlineSince) render(); }, 2000));
}

function onListenError(T, err) {
  if (S !== T) return;
  console.warn(err);
  toast(isDenied(err) ? 'Accès au salon refusé.' : explain(err), 'err');
  if (isDenied(err)) leave({ quiet: true });
}

function forwardReveal(T) {
  const j = JSON.stringify(T.revealed);
  if (j === T.seenReveal) return;
  T.seenReveal = j;
  try { T.ad.onReveal && T.ad.onReveal(T.revealed); } catch (e) { console.error(e); }
}
// Secrets par joueur (bataille navale) : l'adaptateur reçoit chaque engagement / révélation une seule fois
function forwardSecrets(T) {
  for (const k of [1, 2]) {
    const c = T.sec && T.sec[seatKey(k)];
    if (!c) continue;
    const j = JSON.stringify(c);
    if (T.seenSec[k] === j) continue;
    T.seenSec[k] = j;
    try { T.ad.onSecret && T.ad.onSecret(k, c); } catch (e) { console.error(e); }
  }
}
function forwardRevs(T) {
  for (const k of [1, 2]) {
    const r = T.rev && T.rev[seatKey(k)];
    if (!r) continue;
    const j = JSON.stringify(r);
    if (T.seenRev[k] === j) continue;
    T.seenRev[k] = j;
    try { T.ad.onSecretReveal && T.ad.onSecretReveal(k, r); } catch (e) { console.error(e); }
  }
}

/* ───────────── Rejeu des coups ───────────── */
function drain(T) {
  while (!T.left && T.pending.has(T.applied)) {
    const m = T.pending.get(T.applied);
    T.pending.delete(T.applied);
    if (T.over) { T.applied++; continue; }                                // coups après la fin : ignorés
    const by = seatNo(m.by) <= T.max ? seatNo(m.by) : 0;
    let legal = false;
    try { legal = by === T.turn && T.ad.isLegal(m.d || {}, by); } catch (e) { legal = false; }
    if (!legal) { T.applied++; cheat(T, 'Coup refusé par les règles', by); return; }
    let out;
    try { out = T.ad.applyMove(m.d || {}, by); } catch (e) { console.error(e); T.applied++; cheat(T, 'Coup invalide', by); return; }
    T.applied++;
    T.turn = nextAfter(T, by, out);                                       // duel : toujours l'autre joueur (imposé par les règles Firebase) ; jeu à plusieurs : "next" de l'adaptateur
    if (out.result) finish(T, { winner: out.result.winner, reason: 'rules', ranking: out.result.ranking }, true);
    try { T.ad.afterApply && T.ad.afterApply(m.d, by, out); } catch (e) { console.error(e); }
  }
  if (T.synced) {
    if (!T.over) T.ad.onTurn && T.ad.onTurn(T.turn);
    try { T.ad.onIdle && T.ad.onIdle(); } catch (e) { console.error(e); }
    scheduleTurnCheck(T);
    render();
  }
}

/* Le "turn" stocké sur le serveur doit toujours être celui que nos règles calculent.
   Sinon l'adversaire a écrit autre chose que ce qu'impose le jeu (triche ou bug). */
function scheduleTurnCheck(T) {
  clearTimeout(T.turnTimer);
  T.turnTimer = setTimeout(() => {
    if (S !== T || !T.synced || T.over || T.pending.size || T.inflight || !T.roomTurn) return;
    if (T.roomTurn === seatKey(T.turn)) { T.turnStrikes = 0; return; }
    T.turnStrikes++;
    if (T.turnStrikes === 1) { toast('Désynchronisation détectée : resynchronisation…', 'err'); resync(T); }
    else cheat(T, 'Tour incohérent');
  }, 2500);
}

function cheat(T, why, by) {
  if (T.over) return;
  if (T.party) {                                                            // jeu à plusieurs : pas de "disqualification" (trop facile à retourner contre un innocent) → partie interrompue, sans score
    toast('⚠ ' + why + (by === T.seat ? ' (ton coup)' : ' (' + (by ? nm(T, by) : 'un joueur') + ')') + ' : partie interrompue.', 'err');
    finish(T, { winner: 0, reason: 'illegal', by: by }, true);
    return;
  }
  if (by === T.seat) {                                                      // c'est NOTRE propre coup qui est invalide (bug ou client modifié) :
    toast('⚠ ' + why + ' : ton coup n’est pas valide, partie perdue.', 'err');   // on ne se déclare jamais vainqueur, on perd
    finish(T, { winner: 3 - T.seat, reason: 'forfeit' }, true);
    return;
  }
  toast('⚠ ' + why + ' : l’adversaire est disqualifié.', 'err');
  finish(T, { winner: T.seat, reason: 'illegal' }, true);
}

async function resync(T) {
  if (S !== T || T.resyncing) return;
  T.resyncing = true;
  try {
    T.synced = false;
    const snap = await sdk.get(ref(T));
    const room = snap.val() || {};
    T.commit = room.commit || T.commit; T.revealed = room.reveal || T.revealed; T.roomTurn = room.turn || null;
    resetAdapter(T);
    loadMoves(T, room.moves);
    drain(T);
    T.synced = true;
    if (room.result) { T.remoteResult = room.result; if (!T.over) handleRemoteResult(T, room.result); }
    if (T.over && !T.remoteResult && T.result && /^(rules|illegal)$/.test(T.result.reason)) claimResult(T, T.result);
    if (T.over && T.revealed) { T.seenReveal = ''; forwardReveal(T); }
    drain(T);
  } catch (e) { toast(explain(e), 'err'); }
  finally { T.resyncing = false; render(); }
}

/* ───────────── Envoi d'un coup ───────────── */
function canPlayT(T) {
  return !!(T && !T.left && T.synced && !T.over && allSeated(T) && T.turn === T.seat && (!T.ad.canPlay || T.ad.canPlay()));
}

async function send(d) {
  const T = S;
  if (!canPlayT(T)) return false;
  let ok = false;
  try { ok = T.ad.isLegal(d, T.seat); } catch (e) {}
  if (!ok) return false;
  const idx = T.applied;
  let out;
  try { out = T.ad.applyMove(d, T.seat); }                                  // on joue tout de suite chez nous (fluide)
  catch (e) { console.error(e); return false; }
  const nextSeat = nextAfter(T, T.seat, out);
  T.applied = idx + 1; T.optimistic.add(idx); T.turn = nextSeat;
  if (out.result) finish(T, { winner: out.result.winner, reason: 'rules', ranking: out.result.ranking }, false);   // le résultat est écrit APRÈS le coup
  const b = 'rooms/' + T.id + '/', upd = {};
  upd[b + 'moves/' + idx] = { n: idx, by: seatKey(T.seat), d: d };
  upd[b + 'moveCount'] = idx + 1;
  upd[b + 'turn'] = seatKey(nextSeat);
  T.inflight++;
  try { await sdk.update(sdk.ref(db), upd); }                               // atomique : coup + compteur + tour
  catch (e) {
    console.warn(e);
    toast(explain(e), 'err');
    T.inflight--;
    resync(T);                                                              // on repart du journal du serveur
    return false;
  }
  T.inflight--;
  if (out.result) claimResult(T, { winner: out.result.winner, reason: 'rules' });
  try { T.ad.onIdle && T.ad.onIdle(); } catch (e) {}
  scheduleTurnCheck(T);
  render();
  return true;
}

/* ───────────── Fin de partie ───────────── */
const winnerKey = w => w === 0 || w === 'draw' ? 'draw' : seatKey(w);
const winnerSeat = k => seatNo(k);                                           // 'draw' / valeur invalide -> 0
const NO_SCORE = /^(abort|illegal|timeout|disputed)$/;                      // jeu à plusieurs : une partie interrompue ne compte pas

function textOf(T, r) {
  const rr = Object.assign({ seat: T.seat }, r);
  let custom = '';
  try { custom = T.ad.endText ? T.ad.endText(rr, ctxOf(T)) : ''; } catch (e) { console.error(e); }
  return custom || endText(rr, T);
}

function finish(T, r, claim) {
  if (T.over) return;
  T.over = true; T.result = r;
  const countable = !r.disputed && !(T.party && NO_SCORE.test(r.reason));
  const fresh = countable ? markScored(T.id) : false;                       // une partie contestée / interrompue n'est jamais comptée
  if (fresh) bumpScore(T.game, r.winner === 0 ? 'd' : r.winner === T.seat ? 'w' : 'l');
  const names = {}; seatsOf(T).forEach(k => { names[k] = nm(T, k); });
  try { T.ad.onEnd(Object.assign({}, r, { seat: T.seat, fresh, replay: !T.synced, text: textOf(T, r), names })); }
  catch (e) { console.error(e); }
  if (claim && T.synced !== false) claimResult(T, r);
  if (T.revealed) forwardReveal(T);
  forwardRevs(T);
  render();
}

// Transaction : le résultat n'est écrit qu'une seule fois, même si les deux navigateurs le détectent en même temps.
async function claimResult(T, r) {
  if (T.remoteResult) return;
  const val = { winner: winnerKey(r.winner), reason: r.reason === 'disputed' ? 'abort' : r.reason, by: seatKey(T.seat) };
  try { await sdk.runTransaction(ref(T, 'result'), cur => cur === null ? val : undefined); }
  catch (e) { if (!isDenied(e)) console.warn(e); else if (r.reason === 'timeout') toast('L’adversaire s’est reconnecté : réclamation refusée.', 'err'); }
}

/* Le serveur garantit lui-même "abandon" (écrit par celui qui part) et "absence" (date de déconnexion écrite
   par le serveur) : on les accepte. En revanche "fin normale" et "coup illégal" sont des affirmations d'un client :
   on ne les croit que si NOTRE propre rejeu du journal des coups arrive à la même conclusion. */
function handleRemoteResult(T, v, attempt) {
  const w = winnerSeat(v.winner);
  if (v.reason === 'forfeit' || v.reason === 'timeout' || v.reason === 'abort') { finish(T, { winner: w, reason: v.reason, by: seatNo(v.by) }, false); return; }
  if (T.over) {
    if (!T.result.disputed && T.result.winner !== w) toast('⚠ ' + (T.party ? 'Un joueur' : 'L’adversaire') + ' a déclaré un autre résultat que celui calculé ici : ton rejeu des règles fait foi.', 'err');
    return;
  }
  attempt = attempt || 0;
  clearTimeout(T.disputeTimer);
  T.disputeTimer = setTimeout(() => {                                      // on laisse le temps aux derniers coups d'arriver
    if (S !== T || T.over) return;
    if ((T.pending.size || T.inflight || !T.synced) && attempt < 4) { handleRemoteResult(T, v, attempt + 1); return; }
    if (T.over) return;
    finish(T, { winner: 0, reason: 'disputed', disputed: true }, false);   // notre rejeu ne confirme pas : partie annulée, pas de score
  }, 2500);
}

// texte de fin de partie, identique pour tous les jeux
function endText(r, T) {
  if (!r) return 'Partie terminée';
  if (r.disputed) return '⚠ Résultat contesté — partie annulée';
  const who = T && r.by ? ' par ' + nm(T, r.by) : '';
  if (r.reason === 'abort') return '⛔ Partie interrompue' + who;
  if (T && T.party && r.reason === 'illegal') return '⛔ Partie interrompue (coup illégal' + who + ')';
  if (T && T.party && r.reason === 'timeout') return '⛔ Partie interrompue (joueur absent)';
  if (r.winner === 0) return '🤝 Match nul';
  const won = r.winner === r.seat;
  let t = won ? '🏆 Victoire !' : '💀 Défaite';
  if (r.reason === 'forfeit') t += won ? ' (abandon adverse)' : ' (abandon)';
  else if (r.reason === 'timeout') t += won ? ' (adversaire absent)' : ' (absence)';
  else if (r.reason === 'illegal') t += won ? ' (coup illégal adverse)' : ' (coup illégal)';
  return t;
}
function warn(msg) {
  if (!S) return;
  S.warn = msg; toast('⚠ ' + msg, 'err'); render();
}

async function claimTimeout() {
  const T = S;
  if (!T || T.over) return;
  const away = othersOf(T).filter(k => T.seated[k] && !T.present[k]);
  if (!away.length) { toast(T.party ? 'Tout le monde est de retour.' : 'L’adversaire est de retour.'); return; }
  // Le serveur n'accepte cette réclamation que si la présence de l'absent est réellement périmée (voir les règles).
  // La fin de partie s'affiche quand le résultat revient de la base.
  await claimResult(T, { winner: T.party ? 0 : T.seat, reason: 'timeout' });
}

/* ───────────── Quitter / revanche ───────────── */
async function leave(o) {
  o = o || {};
  const T = S;
  if (!T) return true;
  if (o.confirm && !T.over && allSeated(T)) {
    if (!window.confirm(T.party ? 'Quitter la partie ? Elle sera interrompue pour tous les joueurs.' : 'Quitter la partie ? Tu perdras par abandon.')) return false;
  }
  S = null; T.left = true;
  T.offs.forEach(f => { try { f(); } catch (e) {} });
  T.timers.forEach(t => clearInterval(t));
  clearTimeout(T.turnTimer); clearTimeout(T.disputeTimer); clearTimeout(T.peekTimer);
  try {
    if (sdk && db) {
      const opp = 3 - T.seat, others = othersOf(T);
      let removed = false, vacated = false;
      try { await sdk.onDisconnect(T.presRef).cancel(); } catch (e) {}
      if (!allSeated(T)) {                                                              // la partie n'a pas commencé (salle d'attente)
        if (!others.some(k => T.seated[k])) {                                           // personne d'autre : on supprime le salon
          try { await sdk.remove(ref(T)); removed = true; } catch (e) { /* quelqu'un vient d'arriver : on ne supprime pas */ }
        }
        if (!removed && T.party) {                                                      // jeu à plusieurs : on libère juste sa place pour qu'un autre la prenne
          try {
            await sdk.update(sdk.ref(db), { ['rooms/' + T.id + '/players/' + seatKey(T.seat)]: null, ['rooms/' + T.id + '/presence/' + seatKey(T.seat)]: null });
            vacated = true;
          } catch (e) { /* salle devenue pleine entre-temps : on reste, la partie sera interrompue */ }
        }
      } else if (!T.over && !T.remoteResult) {                                          // partie en cours
        if (T.party) {                                                                  // jeu à plusieurs : quitter = interrompre (pas de score pour personne)
          await sdk.runTransaction(ref(T, 'result'), cur => cur === null ? { winner: 'draw', reason: 'abort', by: seatKey(T.seat) } : undefined);
        } else {                                                                        // duel : quitter = abandon
          if (markScored(T.id)) bumpScore(T.game, 'l');
          await sdk.runTransaction(ref(T, 'result'), cur => cur === null ? { winner: winnerKey(opp), reason: 'forfeit', by: seatKey(T.seat) } : undefined);
        }
      } else if (others.every(k => !T.seated[k] || (T.lastSeen[k] && serverNow() - T.lastSeen[k] > 300000))) {   // partie finie, tous les autres sont partis depuis > 5 min : on range
        try { await sdk.remove(ref(T)); removed = true; } catch (e) {}
      }
      if (!removed && !vacated && T.presRef) await sdk.set(T.presRef, sdk.serverTimestamp());
    }
  } catch (e) { console.warn(e); }
  try { localStorage.removeItem('gasmp_last'); } catch (e) {}
  removeBar();
  document.body.classList.remove('gasmp-on');
  try { T.ad.onLeave && T.ad.onLeave(); } catch (e) {}
  if (T.cfg.onSessionEnd) T.cfg.onSessionEnd();               // la page repasse en mode solo
  return true;
}

async function rematch() {
  const T = S;
  if (!T || !T.over) return;
  try {
    if (T.nextRoom) return await switchTo(T, T.nextRoom);
    // duel : on échange les places (couleurs / rôles) ; jeu à plusieurs : le créateur prend la place 1 et les autres le rejoignent
    const mySeat = T.party ? 1 : 3 - T.seat;
    const opts = T.ad.rematchOptions ? T.ad.rematchOptions(T.opts) : T.opts;   // ex. nouveau tirage des cartes
    const id = await createRoom(T.game, mySeat, T.ad.first || 1, opts, T.party ? T.max : 0);
    const tx = await sdk.runTransaction(ref(T, 'nextRoom'), cur => cur === null ? id : undefined);
    if (tx.committed) { await switchTo(T, id, mySeat, true); }
    else {                                                                  // l'adversaire a proposé en même temps : on le suit
      await sdk.remove(sdk.ref(db, 'rooms/' + id)).catch(() => {});
      await switchTo(T, tx.snapshot.val());
    }
  } catch (e) { toast(explain(e), 'err'); }
}

async function switchTo(T, newId, seat, created) {
  let max = T.max;
  if (!created) {
    const r = await joinRoom(newId);
    seat = r.seat; max = r.room.max || 2;
  }
  S = null; T.left = true;
  T.offs.forEach(f => { try { f(); } catch (e) {} });
  T.timers.forEach(t => clearInterval(t));
  clearTimeout(T.turnTimer); clearTimeout(T.disputeTimer);
  try { if (T.presRef) { await sdk.onDisconnect(T.presRef).cancel(); await sdk.set(T.presRef, sdk.serverTimestamp()); } } catch (e) {}
  removeBar();
  await enter(T.game, newId, seat, max);
}

/* ───────────── Chat de partie ─────────────
   Chaque joueur écrit dans SON dossier (chat/p1 … chat/p5), messages n°0, 1, 2… :
   pas de collision de numéros, et les règles Firebase interdisent d'écrire dans le dossier de l'autre,
   de modifier ou d'effacer un message déjà envoyé. On trie à l'affichage avec l'heure écrite par le SERVEUR.
   Le texte est affiché avec textContent (jamais en HTML) : pas d'injection possible. */
function cleanChat(s) {
  return String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
}
function hhmm(ts) {
  try { return new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
}

function applyChat(T, v) {
  const list = [];
  for (const k of seatsOf(T)) {
    const box = v && v['p' + k];
    if (!box) continue;
    for (const n in box) {                                                   // Firebase renvoie parfois un tableau (clés 0,1,2…), parfois un objet
      const m = box[n];
      if (m && typeof m.t === 'string' && typeof m.ts === 'number') list.push({ seat: k, n: Number(n), t: m.t.slice(0, CHAT_MAX), ts: m.ts });
    }
  }
  list.sort((a, b) => a.ts - b.ts || a.seat - b.seat || a.n - b.n);
  const fresh = list.filter(m => !T.chatKeys.has(m.seat + '/' + m.n));
  list.forEach(m => { T.chatKeys.add(m.seat + '/' + m.n); if (m.seat === T.seat && m.n >= T.chatNext) T.chatNext = m.n + 1; });
  T.chat = list;
  if (!T.chatInit) { T.chatInit = true; T.chatSeen = list.length; }          // l'historique déjà présent au chargement compte comme lu
  else if (!T.chatOpen) {
    const last = fresh.filter(m => m.seat !== T.seat).pop();
    if (last) peekChat(T, last);
  }
  renderChat(T);
}

// Petite bulle près du bouton Chat (et non un toast au milieu de l'écran : il cacherait le plateau)
function peekChat(T, m) {
  const q = barRefs;
  if (!q || S !== T) return;
  q.chatPeek.textContent = '';
  q.chatPeek.append(h('b', null, nm(T, m.seat)), ' : ' + (m.t.length > 70 ? m.t.slice(0, 70) + '…' : m.t));
  q.chatPeek.hidden = false;
  clearTimeout(T.peekTimer);
  T.peekTimer = setTimeout(() => { if (barRefs === q) q.chatPeek.hidden = true; }, 6000);
}

function renderChat(T) {
  const q = barRefs;
  if (!q || S !== T || !q.chatBtn) return;
  if (T.chatOpen) T.chatSeen = T.chat.length;
  const unread = T.chat.slice(T.chatSeen).filter(m => m.seat !== T.seat).length;
  q.chatBadge.hidden = !unread;
  q.chatBadge.textContent = unread > 9 ? '9+' : String(unread);
  q.chatBtn.classList.toggle('alert', unread > 0);
  const can = allSeated(T);                                                  // le chat s'ouvre quand tous les joueurs sont là (idem dans les règles)
  q.chatIn.disabled = !can; q.chatSend.disabled = !can;
  q.chatIn.placeholder = can ? 'Écris un message…' : (T.party ? 'En attente des autres joueurs…' : 'En attente de l’adversaire…');
  if (!T.chatOpen) return;
  const box = q.chatList, stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.textContent = '';
  if (!T.chat.length) box.append(h('div', { class: 'gasmp-chat-empty' }, 'Aucun message pour l’instant. Dis bonjour 👋'));
  for (const m of T.chat) {
    const mine = m.seat === T.seat;
    box.append(h('div', { class: 'gasmp-msg ' + (mine ? 'me' : 'opp') },
      h('div', { class: 'gasmp-msg-meta' }, (mine ? 'Toi' : nm(T, m.seat)) + ' · ' + hhmm(m.ts)),
      h('div', { class: 'gasmp-msg-text' }, m.t)));
  }
  if (stick || T.chatJustOpened) box.scrollTop = box.scrollHeight;
  T.chatJustOpened = false;
}

function setChat(open, focus) {
  const T = S, q = barRefs;
  chatWanted = open;
  if (!T || !q) return;
  T.chatOpen = open;
  q.chatPanel.hidden = !open;
  q.chatBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) { T.chatJustOpened = true; q.chatPeek.hidden = true; }
  renderChat(T);
  if (open && focus && !q.chatIn.disabled) setTimeout(() => q.chatIn.focus(), 0);
}

// Renvoie null si le message est refusé tout de suite (vide, trop rapide…), sinon la promesse de l'écriture.
function sendChat(raw) {
  const T = S;
  if (!T || T.left || !sdk) return null;
  const t = cleanChat(raw);
  if (!t) return null;
  if (!allSeated(T)) { toast(T.party ? 'Le chat s’ouvre quand tous les joueurs ont rejoint.' : 'Le chat s’ouvre quand ton adversaire a rejoint.'); return null; }
  const now = Date.now();
  if (now - T.chatLast < CHAT_GAP) { toast('Doucement 🙂 un message à la fois.'); return null; }
  const n = T.chatNext;
  if (n >= CHAT_LIMIT) { toast('Limite de ' + CHAT_LIMIT + ' messages atteinte pour cette partie.', 'err'); return null; }
  T.chatLast = now; T.chatNext = n + 1;
  return sdk.set(ref(T, 'chat/p' + T.seat + '/' + n), { t: t, ts: sdk.serverTimestamp() })
    .catch(e => {
      toast(isDenied(e)
        ? 'Message refusé par le serveur. Si tu viens de mettre le site à jour, republie database.rules.json dans Firebase (voir MULTIJOUEUR.md).'
        : 'Message non envoyé : ' + explain(e), 'err');
      throw e;
    });
}

function submitChat() {
  const q = barRefs;
  if (!q) return;
  const text = q.chatIn.value;
  const p = sendChat(text);
  if (!p) return;
  q.chatIn.value = '';
  p.catch(() => { if (barRefs === q && !q.chatIn.value) q.chatIn.value = text; });   // envoi raté : on rend le texte à l'utilisateur
  q.chatIn.focus();
}

/* ───────────── Interface : barre de partie ───────────── */
function removeBar() { if (bar) { bar.remove(); bar = null; barRefs = null; } }

function buildBar(T) {
  removeBar();
  const q = {};
  q.code = h('code', { class: 'gasmp-code', title: 'Code du salon' }, formatCode(T.id));
  q.copyCode = h('button', { class: 'gasmp-btn', type: 'button', onclick: () => copy(formatCode(T.id), 'Code copié ✔') }, '📋 Code');
  q.copyLink = h('button', { class: 'gasmp-btn', type: 'button', onclick: () => copy(inviteLink(T.id), 'Lien d’invitation copié ✔') }, '🔗 Lien');
  q.meDot = h('span', { class: 'gasmp-dot' });
  q.meName = h('input', {
    class: 'gasmp-name', maxlength: String(NAME_MAX), value: getName(), spellcheck: 'false',
    'aria-label': 'Ton pseudo (modifiable)', title: 'Clique pour changer ton pseudo',
    onchange: async ev => { ev.target.value = await setName(ev.target.value); },
    onkeydown: ev => { if (ev.key === 'Enter') ev.target.blur(); }
  });
  q.meTag = h('span', { class: 'gasmp-tag' });
  q.oppDot = h('span', { class: 'gasmp-dot wait' });
  q.oppName = h('span', { class: 'gasmp-oppname' }, 'En attente…');
  q.oppTag = h('span', { class: 'gasmp-tag' });
  q.status = h('div', { class: 'gasmp-status' });
  q.score = h('span', { class: 'gasmp-score' });
  q.claim = h('button', { class: 'gasmp-btn', type: 'button', onclick: claimTimeout, style: 'display:none' }, T.party ? '⛔ Interrompre la partie' : '🏁 Réclamer la victoire');
  q.rematch = h('button', { class: 'gasmp-btn primary', type: 'button', onclick: rematch, style: 'display:none' }, '🔁 Revanche');
  q.quit = h('button', { class: 'gasmp-btn danger', type: 'button', onclick: () => leave({ confirm: true }) }, '⏻ Quitter');
  q.resetScore = h('button', { class: 'gasmp-btn ghost', type: 'button', title: 'Remettre le score en ligne à zéro', onclick: () => resetScore() }, '⟲');

  // chat : bouton (avec compteur de messages non lus) + panneau qui s'ouvre juste au-dessus de la barre
  q.chatBadge = h('span', { class: 'gasmp-unread', hidden: '' });
  q.chatBtn = h('button', { class: 'gasmp-btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'gasmp-chat', onclick: () => setChat(!T.chatOpen, true) }, '💬 Chat', q.chatBadge);
  q.chatList = h('div', { class: 'gasmp-chat-list', role: 'log', 'aria-live': 'polite' });
  q.chatIn = h('input', {
    class: 'gasmp-input gasmp-chat-in', maxlength: String(CHAT_MAX), autocomplete: 'off', spellcheck: 'true', 'aria-label': 'Message',
    onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); submitChat(); } else if (ev.key === 'Escape') setChat(false); }
  });
  q.chatSend = h('button', { class: 'gasmp-btn primary', type: 'button', onclick: submitChat }, 'Envoyer');
  q.chatPeek = h('button', { class: 'gasmp-peek', type: 'button', hidden: '', title: 'Ouvrir le chat', onclick: () => setChat(true, true) });
  q.chatPanel = h('div', { class: 'gasmp-chat', id: 'gasmp-chat', role: 'region', 'aria-label': 'Chat de la partie', hidden: '' },
    h('div', { class: 'gasmp-chat-head' }, h('span', null, '💬 Chat de la partie'),
      h('button', { class: 'gasmp-chat-x', type: 'button', 'aria-label': 'Fermer le chat', onclick: () => setChat(false) }, '✕')),
    q.chatList,
    h('div', { class: 'gasmp-chat-form' }, q.chatIn, q.chatSend));

  // joueurs : duel = "moi VS adversaire" ; jeu à plusieurs = une pastille par place (la mienne contient mon pseudo modifiable)
  let players;
  if (T.party) {
    q.chips = {};
    players = h('div', { class: 'gasmp-line gasmp-chips' });
    for (const k of seatsOf(T)) {
      let chip;
      if (k === T.seat) { chip = h('span', { class: 'gasmp-player me' }, q.meDot, q.meName, q.meTag); q.chips[k] = { wrap: chip }; }
      else {
        const dot = h('span', { class: 'gasmp-dot wait' }), name = h('span', { class: 'gasmp-oppname' }, 'En attente…'), tag = h('span', { class: 'gasmp-tag' });
        chip = h('span', { class: 'gasmp-player' }, dot, name, tag);
        q.chips[k] = { wrap: chip, dot, name, tag };
      }
      players.append(chip);
    }
  } else {
    players = h('div', { class: 'gasmp-line' },
      h('span', { class: 'gasmp-player' }, q.meDot, q.meName, q.meTag),
      h('span', { class: 'gasmp-vs' }, 'VS'),
      h('span', { class: 'gasmp-player' }, q.oppDot, q.oppName, q.oppTag));
  }

  bar = h('div', { class: 'gasmp-bar' + (T.party ? ' party' : ''), role: 'region', 'aria-label': 'Partie en ligne' },
    h('div', { class: 'gasmp-line' },
      h('span', { class: 'gasmp-badge' }, '🌐 EN LIGNE' + (T.party ? ' · ' + T.max + ' JOUEURS' : '')),
      h('span', null, 'Salon ', q.code), q.copyCode, q.copyLink),
    players,
    q.status,
    h('div', { class: 'gasmp-line' }, q.score, q.resetScore, q.chatBtn, q.claim, q.rematch, q.quit),
    q.chatPanel, q.chatPeek);
  document.body.append(bar);
  barRefs = q;
  render();
  setChat(chatWanted);                                         // la revanche garde le chat ouvert s'il l'était
}

function resultText(T) {
  return (T.result ? textOf(T, T.result) : 'Partie terminée') + (T.warn ? ' · ⚠ ' + T.warn : '');
}

function statusText(T) {
  const opp = 3 - T.seat;
  if (!connected) return '⚠ Connexion perdue… reconnexion automatique';
  if (T.over) return resultText(T);
  if (T.party) {
    if (!allSeated(T)) return '⏳ En attente de joueurs (' + seatedCount(T) + '/' + T.max + ') — partage le code ou le lien ; la partie démarre quand la salle est pleine';
    if (!T.synced) return 'Synchronisation…';
    const custom = T.ad.status && T.ad.status(T);
    if (custom) return custom;
    const away = othersOf(T).filter(k => T.seated[k] && !T.present[k]);
    if (away.length) return '⚠ ' + away.map(k => nm(T, k)).join(', ') + (away.length > 1 ? ' sont hors-ligne…' : ' est hors-ligne…');
    return T.turn === T.seat ? '▶ À toi de jouer' : '… Tour de ' + nm(T, T.turn);
  }
  if (!T.seated[opp]) return '⏳ En attente d’un second joueur — partage le code ou le lien';
  if (!T.synced) return 'Synchronisation…';
  const custom = T.ad.status && T.ad.status(T);
  if (custom) return custom;
  if (!T.present[opp]) return '⚠ ' + nm(T, opp) + ' est hors-ligne…';
  return T.turn === T.seat ? '▶ À toi de jouer' : '… Tour de ' + nm(T, opp);
}

function render() {
  const T = S, q = barRefs;
  if (!T || !q) return;
  const opp = 3 - T.seat, L = T.ad.seatLabels || {};
  q.meDot.className = 'gasmp-dot ' + (connected ? 'on' : 'off');
  if (document.activeElement !== q.meName && q.meName.value !== getName() && !T.nameEdited) q.meName.value = getName();
  q.meTag.textContent = L[T.seat] ? '(' + L[T.seat] + ')' : '';
  if (T.party) {
    for (const k of othersOf(T)) {
      const c = q.chips[k];
      c.dot.className = 'gasmp-dot ' + (!T.seated[k] ? 'wait' : T.present[k] ? 'on' : 'off');
      c.name.textContent = T.seated[k] ? nm(T, k) : 'Place libre…';
      c.tag.textContent = T.seated[k] && L[k] ? '(' + L[k] + ')' : '';
    }
    const playing = allSeated(T) && !T.over && T.synced;
    for (const k of seatsOf(T)) q.chips[k].wrap.classList.toggle('turn', playing && T.turn === k);   // soulignement du joueur qui a la main
  } else {
    q.oppDot.className = 'gasmp-dot ' + (!T.seated[opp] ? 'wait' : T.present[opp] ? 'on' : 'off');
    q.oppName.textContent = T.seated[opp] ? nm(T, opp) : 'En attente…';
    q.oppTag.textContent = T.seated[opp] && L[opp] ? '(' + L[opp] + ')' : '';
  }
  q.status.textContent = statusText(T);
  q.status.className = 'gasmp-status' + (!connected || (T.offlineSince && !T.over) ? ' warn' : '');
  const s = readScore(T.game);
  q.score.textContent = '';
  q.score.append('Score en ligne : ', h('b', null, s.w + ' V'), ' · ', h('b', null, s.l + ' D'), ' · ', h('b', null, s.d + ' N'));
  q.claim.style.display = (!T.over && allSeated(T) && T.offlineSince && serverNow() - T.offlineSince > CLAIM_AFTER) ? '' : 'none';
  q.rematch.style.display = T.over ? '' : 'none';
  q.rematch.textContent = T.nextRoom ? '🔁 Rejoindre la revanche' : '🔁 Revanche';
}

/* ───────────── Interface : fenêtre "Jouer en ligne" ───────────── */
function closeModal(silent) {
  if (!modal) return;
  const g = modalGame;
  modal.remove(); modal = null; modalGame = null;
  document.removeEventListener('keydown', onModalKey);
  if (!silent && !S && games[g] && games[g].onCancel) games[g].onCancel();
}
function onModalKey(ev) { if (ev.key === 'Escape') closeModal(false); }

function openLobby(game, o) {
  const cfg = games[game];
  if (!cfg || S) return;
  closeModal(true);
  o = o || {};
  modalGame = game;

  const err = h('div', { class: 'gasmp-err', role: 'alert' });
  const nameIn = h('input', { class: 'gasmp-input', maxlength: String(NAME_MAX), value: getName(), 'aria-label': 'Pseudo', spellcheck: 'false' });
  const codeIn = h('input', { class: 'gasmp-input gasmp-codein', placeholder: 'XXXX-XXXX-XXXX', 'aria-label': 'Code du salon', autocapitalize: 'characters', spellcheck: 'false', autocomplete: 'off' });
  if (o.code) codeIn.value = formatCode(o.code);
  const pc = cfg.party || null;                                            // jeu à plusieurs : { min, max, def }
  const countSel = pc ? h('select', { class: 'gasmp-input', 'aria-label': 'Nombre de joueurs' }) : null;
  if (pc) {
    for (let n = pc.min || 2; n <= Math.min(pc.max || MAX_SEATS, MAX_SEATS); n++) countSel.append(h('option', { value: String(n) }, n + ' joueurs'));
    countSel.value = String(pc.def || pc.max || 4);
  }
  const btnCreate = h('button', { class: 'gasmp-btn primary wide', type: 'button' }, '＋ Créer un salon');
  const btnJoin = h('button', { class: 'gasmp-btn', type: 'button' }, 'Rejoindre');
  const btnCancel = h('button', { class: 'gasmp-btn ghost wide', type: 'button', onclick: () => closeModal(false) }, 'Annuler');
  const all = [btnCreate, btnJoin, btnCancel];
  if (countSel) all.push(countSel);
  const busy = b => all.forEach(x => { x.disabled = b; });
  const showErr = msg => { err.textContent = msg || ''; };

  const savePseudo = () => { const n = cleanName(nameIn.value) || getName(); saveName(n); nameIn.value = n; };

  async function run(fn) {
    showErr(''); busy(true); savePseudo();
    try { await fn(); }
    catch (e) { console.warn(e); showErr(explain(e)); busy(false); }
  }
  async function create() {
    await ensureReady();
    const opts = cfg.roomOptions ? cfg.roomOptions() : {};
    const max = pc ? Number(countSel.value) : 0;
    const id = await createRoom(game, 1, cfg.adapter.first || 1, opts, max);
    closeModal(true);
    await enter(game, id, 1, max || 2);
  }
  async function join(raw) {
    const id = parseCode(raw);
    if (!id) throw new GErr('code', 'Code invalide : il contient 12 caractères (lettres et chiffres), ex. K7QP-3M9X-TW2A.');
    await ensureReady();
    let res;
    try { res = await joinRoom(id, g => !!games[g]); }
    catch (e) {
      if (e && e.code === 'wrongGame' && PAGES[e.game]) {                  // salon d'un autre jeu : on ouvre la bonne page avec le code
        showErr('Ce salon est pour « ' + (LABELS[e.game] || e.game) + ' » : redirection…');
        location.href = PAGES[e.game] + '?room=' + id;
        return;
      }
      throw e;
    }
    const g = res.room.game;
    closeModal(true);
    await enter(g, id, res.seat, res.room.max || 2);
  }

  btnCreate.addEventListener('click', () => run(create));
  btnJoin.addEventListener('click', () => run(() => join(codeIn.value)));
  codeIn.addEventListener('keydown', ev => { if (ev.key === 'Enter') btnJoin.click(); });

  const body = [];
  body.push(h('h2', null, '🌐 Jouer en ligne — ' + (LABELS[game] || game)));
  if (!isConfigured()) {
    body.push(h('p', { class: 'sub' }, 'Le mode en ligne n’est pas encore configuré sur ce site.'));
    body.push(h('div', { class: 'gasmp-note' }, 'Crée un projet Firebase gratuit puis renseigne ', h('code', null, 'firebase-config.js'), ' (pas à pas dans ', h('code', null, 'MULTIJOUEUR.md'), '). Les modes solo et 2 joueurs sur le même écran fonctionnent sans rien configurer.'));
    body.push(h('div', { class: 'gasmp-row' }, btnCancel));
  } else {
    body.push(h('p', { class: 'sub' }, pc ? 'Aucun compte à créer : choisis le nombre de joueurs, crée un salon et envoie le code (ou le lien) à tes amis. La partie démarre quand la salle est pleine.' : 'Aucun compte à créer : crée un salon et envoie le code (ou le lien) à ton adversaire.'));
    body.push(h('label', null, 'Ton pseudo'));
    body.push(nameIn);
    if (pc) { body.push(h('label', null, 'Nombre de joueurs du salon')); body.push(countSel); }
    body.push(h('div', { class: 'gasmp-row' }, btnCreate));
    body.push(h('div', { class: 'gasmp-sep' }, 'OU'));
    body.push(h('label', null, 'Rejoindre avec un code ou un lien'));
    body.push(codeIn);
    body.push(h('div', { class: 'gasmp-row' }, btnJoin, btnCancel));
    let last = null;
    try { last = JSON.parse(localStorage.getItem('gasmp_last')); } catch (e) {}
    if (last && last.id && games[last.game]) {
      const btnResume = h('button', { class: 'gasmp-btn wide', type: 'button' }, '↩ Reprendre ma dernière partie');
      btnResume.addEventListener('click', () => run(() => join(last.id).catch(e => { try { localStorage.removeItem('gasmp_last'); } catch (x) {} throw e; })));
      all.push(btnResume);
      body.push(h('div', { class: 'gasmp-row' }, btnResume));
    }
    body.push(err);
    body.push(h('div', { class: 'gasmp-note' }, 'Ton identité est un identifiant anonyme généré par Firebase : pas d’e-mail, pas de mot de passe. Un salon expire au bout de 24 h.'));
  }

  modal = h('div', { class: 'gasmp-modal', role: 'dialog', 'aria-modal': 'true', onclick: ev => { if (ev.target === modal) closeModal(false); } },
    h('div', { class: 'gasmp-box' }, ...body));
  document.body.append(modal);
  document.addEventListener('keydown', onModalKey);
  setTimeout(() => (o.code ? btnJoin : nameIn).focus(), 30);
}

/* ───────────── API publique ───────────── */
/*
  GasMP.register(game, cfg)   — à appeler une fois par jeu :
    cfg = {
      party: { min: 2, max: 5, def: 4 },   // facultatif : jeu à 2-5 joueurs (le salon fixe le nombre de places ; la partie démarre quand il est plein)
      adapter: {
        first: 1,                      // joueur qui commence
        seatLabels: {1:'Rouge',2:'Jaune'},
        reset(ctx),                    // repart d'une partie vierge  (ctx = {seat,id,opts,max,party,name(k)})
        isLegal(d, seat) -> bool,      // le coup d est-il légal pour ce joueur ?
        applyMove(d, seat) -> {result, next}   // joue le coup ; result = null | {winner: 0|seat, ranking?} (0 = nul)
                                       //   next (facultatif) = place qui a la main ensuite. Par défaut : duel = l'autre joueur
                                       //   (imposé par les règles Firebase pour les jeux à tour alterné), jeu à plusieurs = place suivante.
                                       //   Les règles Firebase acceptent un "next" libre pour la bataille navale et les jeux à plusieurs.
        onEnd(r),                      // fin de partie (r.winner, r.reason, r.fresh, r.replay, r.text, r.names…)
        // facultatifs : onTurn(seat), onNames(), onReady(), afterApply(d,seat,out), onIdle(),
        //               status(T), canPlay(), onCommit(c), onReveal(r), onLeave(),
        //               endText(r, ctx) (texte de fin personnalisé), rematchOptions(opts) (nouvelles options pour la revanche),
        //               onSecret(seat, c) / onSecretReveal(seat, r) (bataille navale : engagement et révélation de chaque flotte)
      },
      roomOptions() -> {…},            // options écrites à la création du salon
      onEnter(), onSessionEnd(), onCancel(), visible()
    }
*/
function register(game, cfg) {
  games[game] = cfg;
  if (booted) return;
  booted = true;
  setTimeout(() => {                                       // lien d'invitation ?room=CODE : on ouvre directement le salon
    const code = roomFromUrl();
    if (!code) return;
    const g = Object.keys(games).find(k => games[k].visible && games[k].visible()) || Object.keys(games)[0];
    if (!g) return;
    if (games[g].onEnter) games[g].onEnter();              // met le sélecteur sur "En ligne"
    openLobby(g, { code });
  }, 0);
}

window.GasMP = {
  isConfigured, register,
  open: (game, o) => openLobby(game, o),
  active: () => !!S && !S.left,
  canPlay: () => canPlayT(S),
  send, leave, rematch, resetScore, endText, warn, toast,
  seat: () => S ? S.seat : 0,
  turn: () => S ? S.turn : 0,
  over: () => !!(S && S.over),
  max: () => S ? S.max : 2,                                  // nombre de places du salon
  count: () => S ? seatedCount(S) : 0,                       // places occupées
  full: () => !!S && allSeated(S),                           // salle pleine = la partie peut commencer
  seatOf: k => S && S.seated[k] ? S.names[k] : '',
  name: k => S ? nm(S, k) : 'Joueur ' + k,
  getName, setName,
  roomFromUrl, formatCode,
  // — secret caché : le maître publie un hash, puis révèle le secret à la fin (vérifiable par l'autre) —
  sha256, randomHex,
  async commit(secret, len, saltIn) {                       // saltIn : permet de sauvegarder le secret AVANT l'envoi (reprise possible après un plantage)
    const T = S; if (!T) throw new GErr('nosession', 'Pas de salon.');
    const salt = saltIn || randomHex(16);
    const hash = await sha256(salt + ':' + secret);
    await sdk.set(ref(T, 'commit'), { h: hash, len: len });
    return salt;
  },
  async reveal(secret, salt) {
    const T = S; if (!T) return;
    for (let i = 0; i < 50 && !T.remoteResult && S === T && !T.left; i++) await sleep(150);   // les règles exigent que le résultat soit déjà écrit : on l'attend (évite un refus inutile)
    if (S !== T || T.left) return;
    for (let i = 0; i < 8; i++) {
      try { await sdk.set(ref(T, 'reveal'), { w: secret, s: salt }); return; }
      catch (e) { if (!isDenied(e)) throw e; await sleep(600); }
    }
  },
  async verify(secret, salt, commit) { return !!commit && (await sha256(salt + ':' + secret)) === commit.h; },
  // — secret PAR JOUEUR (bataille navale) : chacun publie l'empreinte de SA flotte avant le premier tir, puis la révèle à la fin —
  async secretCommit(secret, saltIn) {
    const T = S; if (!T) throw new GErr('nosession', 'Pas de salon.');
    const salt = saltIn || randomHex(16);
    const hash = await sha256(salt + ':' + secret);
    await sdk.set(ref(T, 'sec/' + seatKey(T.seat)), { h: hash });
    return salt;
  },
  async secretReveal(secret, salt) {
    const T = S; if (!T) return;
    for (let i = 0; i < 50 && !T.remoteResult && S === T && !T.left; i++) await sleep(150);   // les règles exigent que le résultat soit déjà écrit
    if (S !== T || T.left) return;
    for (let i = 0; i < 8; i++) {
      try { await sdk.set(ref(T, 'rev/' + seatKey(T.seat)), { w: secret, s: salt }); return; }
      catch (e) { if (!isDenied(e)) throw e; await sleep(600); }
    }
  },
  hasSecret: k => !!(S && S.sec && S.sec[seatKey(k)])
};

})();
