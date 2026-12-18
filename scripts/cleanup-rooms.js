/* Supprime de Firebase Realtime Database les salons créés il y a plus de 24 h.
   Lancé chaque nuit par .github/workflows/cleanup-rooms.yml (jamais depuis le navigateur :
   il utilise un compte de service = secret d'administration, stocké uniquement dans les Secrets GitHub). */
const admin = require('firebase-admin');

const raw = process.env.FIREBASE_SERVICE_ACCOUNT, url = process.env.FIREBASE_DATABASE_URL;
if (!raw || !url) { console.error('Il manque les secrets FIREBASE_SERVICE_ACCOUNT et/ou FIREBASE_DATABASE_URL.'); process.exit(1); }

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)), databaseURL: url });
const db = admin.database();
const MAX_AGE = 24 * 60 * 60 * 1000, BATCH = 500;

(async () => {
  const cutoff = Date.now() - MAX_AGE;
  let total = 0;
  for (;;) {                                           // par paquets, pour ne jamais tout charger en mémoire
    const snap = await db.ref('rooms').orderByChild('createdAt').endAt(cutoff).limitToFirst(BATCH).once('value');
    const patch = {};
    snap.forEach(child => { patch[child.key] = null; });
    const n = Object.keys(patch).length;
    if (!n) break;
    await db.ref('rooms').update(patch);
    total += n;
    if (n < BATCH) break;
  }
  console.log(total + ' salon(s) de plus de 24 h supprimé(s).');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
