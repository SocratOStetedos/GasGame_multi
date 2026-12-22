# GasGame — Mode multijoueur en ligne

Jouer à distance sur **GitHub Pages**, avec **Firebase Realtime Database** + **connexion anonyme**, en HTML / CSS / JavaScript natif (aucun framework, aucun serveur payant).

- Les 5 jeux ont un mode « 🌐 En ligne » : Morpion, Puissance 4, Échecs, Dames, Pendu, Mastermind.
- Les modes solo (bot) et « 2 joueurs sur le même écran » fonctionnent **exactement comme avant** et n'ont besoin d'aucune configuration.
- Tant que `firebase-config.js` n'est pas rempli, le bouton « En ligne » affiche simplement « pas encore configuré ».
- **Chat de partie** (tous les jeux) et, aux **Échecs / Dames**, **pièces prises + journal des actions** — voir §3.

> ⚠ **Tu avais déjà configuré Firebase avant l'ajout du chat ?** Il faut **republier `database.rules.json`** (Firebase → Realtime Database → Règles → coller le fichier → Publier, ou `firebase deploy --only database`). Sans ça, les parties marchent comme avant, mais l'envoi d'un message de chat est refusé (l'appli te le dit : « republie database.rules.json »).

---

## 0. Nouveautés : 2 à 5 joueurs et bataille navale

**⚠ Republie `database.rules.json` dans Firebase** (Realtime Database → Règles → coller → Publier), sinon les nouveaux jeux sont refusés.

Nouveaux fichiers : `bataille.html`, `colonnes.html`, `couleurs.html`. Modifiés : `multiplayer.js`, `multiplayer.css`, `database.rules.json`, `index.html` et le menu de toutes les pages.

- **Colonnes** et **Couleurs** (2 à 5 joueurs) : l'hôte choisit le nombre de places ; la partie démarre quand le salon est plein. Si quelqu'un quitte, est absent ou envoie un coup illégal, la partie est **interrompue** : pas de vainqueur, pas de score.
- **Bataille navale** (2 joueurs) : chaque flotte est engagée (`sec/p1`, `sec/p2` : empreinte SHA-256) avant le premier tir, puis révélée (`rev/…`) et vérifiée à la fin.

**Limites à connaître**

- Jeux de cartes : tout le tirage vient de la graine `opts.seed`, lisible par les joueurs. Quelqu'un qui ouvre les outils de développement peut **voir les cartes des autres et la pioche**. À réserver aux parties entre amis.
- Bataille navale : une réponse mensongère n'est détectée **qu'à la fin**, et le résultat n'est pas inversé. Un menteur peut aussi bloquer la partie (plus de réponse) : abandonner compte alors comme une défaite, mais la vérification des flottes a lieu quand même si l'adversaire reste connecté.
- Les salons à plusieurs consomment plus de quota (chaque coup est envoyé à 5 joueurs au lieu de 2).

**Testé** avec un faux Firebase qui applique les vraies règles (Targaryen) et des pages simulées. **Pas testé** : le vrai Firebase et de vrais téléphones.

## 1. Fichiers à mettre dans ton dépôt GitHub

| Fichier | Rôle |
|---|---|
| `index.html`, `morpion.html`, `puissance4.html`, `echecs_dames.html`, `pendu.html`, `mastermind.html` | Les pages du site |
| `multiplayer.js` + `multiplayer.css` | Le moteur en ligne (salons, synchronisation, barre de partie…) partagé par tous les jeux |
| `firebase-config.js` | **La seule chose à remplir** : la config web de ton projet Firebase |
| `database.rules.json` | Les règles de sécurité à publier dans Firebase |
| `firebase.json` | Permet `firebase deploy --only database` (facultatif) |
| `.github/workflows/cleanup-rooms.yml` + `scripts/cleanup-rooms.js` | Nettoyage automatique des vieux salons (facultatif, voir §7) |

---

## 2. Mise en place de Firebase (≈ 10 minutes, gratuit)

1. Va sur <https://console.firebase.google.com> → **Ajouter un projet** (tu peux désactiver Google Analytics).
2. **Realtime Database** → *Créer une base de données* → choisis une région proche (ex. `europe-west1`) → démarre en **mode verrouillé** (les règles ci-dessous remplaceront tout).
3. **Authentication** → *Commencer* → onglet **Sign-in method** → active **Anonyme**.
   Puis **Paramètres** → **Domaines autorisés** → ajoute `TON-PSEUDO.github.io` (sans `https://`). `localhost` y est déjà pour tester en local.
4. **Paramètres du projet** (roue dentée) → *Vos applications* → icône **Web `</>`** → enregistre l'app → copie l'objet `firebaseConfig`.
5. Colle ces valeurs dans **`firebase-config.js`** (`apiKey`, `authDomain`, `databaseURL`, `projectId`, `appId`).
   > L'`apiKey` d'une app web Firebase n'est **pas un secret** : elle identifie ton projet et est visible de tous les visiteurs. La sécurité vient des règles et de l'authentification. En revanche **n'y mets jamais** de clé de « compte de service » ni de secret d'administration.
6. **Realtime Database → Règles** → remplace tout par le contenu de **`database.rules.json`** → **Publier**.
   (ou, avec la CLI : `npm i -g firebase-tools && firebase login && firebase use --add && firebase deploy --only database`).
7. *(Recommandé)* **Google Cloud Console → API et services → Identifiants** → ta clé API « Browser key » → **Restrictions d'application : sites web** → ajoute `https://TON-PSEUDO.github.io/*`. Ça empêche d'autres sites d'utiliser ta clé.
8. Pousse les fichiers sur GitHub, active **Pages** (Settings → Pages), ouvre le site, choisis « 🌐 En ligne ».

---

## 3. Utilisation

1. Dans un jeu, menu **Mode → 🌐 En ligne** → **Créer un salon**.
2. Une barre apparaît en bas avec le **code** (ex. `K7QP-3M9X-TW2A`) et un bouton **🔗 Lien** : envoie l'un des deux à ton adversaire.
3. L'adversaire ouvre le lien (la fenêtre s'ouvre avec le code déjà rempli) ou clique « En ligne » puis colle le code → **Rejoindre**. Si le code est celui d'un autre jeu, il est redirigé vers la bonne page.
4. **Pseudo** : modifiable à tout moment dans la barre (champ à côté de ta pastille). Il est mémorisé sur ton navigateur et mis à jour chez l'adversaire.
5. **Places et rôles** : le créateur est le joueur 1 (Rouge / X / Blancs / Maître…), le 2ᵉ à rejoindre est le joueur 2. Pendu et Mastermind : le **joueur 1 est le maître** (il choisit le mot/le code), le joueur 2 devine.
6. **Revanche** : en fin de partie, l'un clique « Revanche », l'autre « Rejoindre la revanche » : un nouveau salon est créé et **les places sont échangées** (couleurs, X/O, rôle de maître…).
7. **Quitter** : en pleine partie, « Quitter » = **abandon** (après confirmation, l'adversaire gagne) ; si personne n'a rejoint, le salon est simplement supprimé. La page repasse toute seule en mode solo.
8. **Déconnexion** : la page se reconnecte automatiquement et rejoue les coups manqués. Si tu recharges la page, « ↩ Reprendre ma dernière partie » te remet dans ton salon (même navigateur). Si l'adversaire reste hors-ligne **plus de 25 s** (date écrite par le *serveur* Firebase), un bouton « Réclamer la victoire » apparaît.
9. **Expiration** : un salon sans fin de partie n'est plus utilisable au bout de **24 h** (les règles refusent les nouveaux coups et la fenêtre affiche « salon expiré »).
10. **Chat** : le bouton **💬 Chat** (dans la barre du bas) ouvre un panneau ; Entrée envoie, Échap ferme. Il s'active quand les **deux joueurs** sont dans le salon et reste utilisable **après la fin de la partie** (« gg »). Un compteur jaune indique les messages non lus, et une petite bulle montre le début d'un nouveau message quand le panneau est fermé. L'historique revient après un rechargement de la page. Limites : **300 caractères** par message, **100 messages par joueur** et par salon, un message toutes les ~0,7 s. La revanche (nouveau salon) repart avec un chat vide.
11. **Échecs & Dames — pièces prises et journal** : au-dessus et en dessous du plateau, une carte par joueur affiche son **pseudo**, les **pièces (ou pions/dames) qu'il a prises** et son **avantage matériel** (`+3`) ; la carte du joueur qui doit jouer est entourée de vert. À droite, le **journal** raconte chaque action : « *Gaspard a déplacé son cavalier de G1 en F3.* », « *… et a pris un pion* », « *a fait le petit roque* », « *… et l'a promu en dame* », « *— échec !* / *— échec et mat !* », et aux Dames « *a pris 2 pions en une rafle avec son pion : B2 → D4 → F6* ». Ça marche aussi contre le bot et à 2 sur le même écran (le bot s'appelle « Bot »). Les cases sont notées comme aux échecs (colonne `A`–`H`, ligne `1`–`8`).

---

## 4. Quotas du forfait gratuit (Spark) — vérifiés sur les pages officielles

| Ressource | Limite gratuite | Source |
|---|---|---|
| Realtime Database — connexions simultanées | **100** | [firebase.google.com/pricing](https://firebase.google.com/pricing) |
| Realtime Database — stockage | **1 Go** | idem |
| Realtime Database — téléchargement | **10 Go / mois** | idem |
| Authentication — utilisateurs actifs / mois | **50 000** (la connexion anonyme est comprise) | idem |
| Authentication — comptes anonymes | jusqu'à 100 millions ; création de comptes limitée à **100 / heure / adresse IP** | [doc des limites](https://firebase.google.com/docs/auth/limits) |

(Ces limites peuvent changer : revérifie sur la page de tarifs.)

**Ce que ça représente.** Un salon mesure ≈ **0,5 Ko** à la création, puis ≈ **30 à 60 octets par coup** (mesuré : un Puissance 4 complet = 496 octets). Une partie d'échecs de 80 demi-coups pèse environ 4 Ko. Le trafic est surtout limité par les **100 connexions simultanées** (≈ 50 parties en même temps), pas par le volume. Le **chat** ajoute ≈ 40 octets + le texte par message (quelques Ko par partie ; au pire 2 × 100 × 300 caractères ≈ 60 Ko, pour un salon qui disparaît au bout de 24 h). Les pièces prises et le journal **ne coûtent rien** : ils ne sont pas stockés, chaque navigateur les recalcule en rejouant les coups.

**Ce qui a été fait pour économiser les quotas :** une seule écriture pour créer un salon, une seule écriture atomique par coup, pas de `onValue` sur toute la partie (on n'écoute que les *nouveaux* coups), aucune écoute sur la liste des salons, et le client se déconnecte proprement en quittant.

> ⚠ Si tout un groupe (une classe, une même box) crée des comptes anonymes depuis **la même adresse IP**, la limite « 100 comptes / heure / IP » peut être atteinte. Les visiteurs déjà connectés gardent leur compte (il est conservé par le navigateur), donc c'est rarement un problème en pratique.

---

## 5. Sécurité

### 5.1 Ce que garantissent les règles Firebase (`database.rules.json`)

Rien n'est ouvert globalement : la racine est en `.read: false / .write: false`, tout passe par `rooms/<code>` avec `auth != null`.

- **Identifiant de salon** : 12 caractères parmi 32 (≈ 60 bits), tirés avec `crypto.getRandomValues` ; les règles refusent tout autre format.
- **Création** : le créateur occupe une place, l'heure de création est celle du **serveur** (`now`), compteur de coups à 0, ni coups, ni résultat, ni secret dès le départ.
- **Pas de 3ᵉ joueur** : une place ne se prend que si elle est vide, par **transaction** (si deux personnes cliquent en même temps, une seule l'obtient) ; un même compte ne peut pas occuper les deux places ; plus de places après la fin ou l'expiration.
- **Lecture** : réservée aux deux joueurs, **sauf tant qu'une place est libre** (il faut pouvoir « regarder » le salon pour le rejoindre — c'est le code secret de 60 bits qui protège ce cas).
- **Coups** : écrits par un joueur du salon, **sous sa propre place**, **seulement à son tour** ; le tour passe toujours à l'autre ; le numéro du coup doit être exactement le suivant ; un coup écrit **ne peut plus être modifié ni supprimé** (journal en ajout seulement) ; refusés après la fin de partie, après 24 h, ou si les deux places ne sont pas occupées ; format fermé (clés autorisées uniquement, valeurs bornées).
- **Atomicité** : coup + compteur + tour sont écrits dans **un seul `update`** ; si une partie des règles échoue, rien n'est écrit.
- **Résultat** : écrit **une seule fois** ; un abandon ne peut être déclaré que par celui qui abandonne (il perd) ; « adversaire absent » exige que la **date de déconnexion écrite par le serveur** date de plus de 25 s.
- **Pseudos** : 1 à 20 caractères, sans `<` ni `>`, modifiables uniquement par leur propriétaire ; affichés avec `textContent` (pas d'injection HTML).
- **Chat** : chaque joueur n'écrit que dans **son** dossier (`chat/p1` ou `chat/p2`) — impossible de parler à la place de l'autre ; un message n'est écrit qu'**une fois** (pas de modification ni d'effacement) ; texte de 1 à 300 caractères, numéro de 0 à 99 (donc 100 messages max par joueur, et un spammeur ne peut pas « remplir » le dossier de l'autre) ; l'heure est celle du **serveur** ; refusé tant que les deux places ne sont pas prises et après 24 h ; lecture réservée aux deux joueurs. Les messages sont affichés avec `textContent` : du HTML tapé dans le chat s'affiche tel quel, il n'est jamais exécuté.
- **Pendu / Mastermind** : les coups sont refusés tant que le maître n'a pas publié l'empreinte de son secret ; l'empreinte ne s'écrit qu'**une fois**, par le maître, avant le premier coup ; le secret ne peut être révélé qu'**après** la fin, une seule fois, par le maître.
- **Aucun secret d'administration dans le site.** Le seul secret du projet (compte de service pour le nettoyage, §7) vit dans les *Secrets GitHub*.

### 5.2 Ce que les règles NE PEUVENT PAS garantir — et ce qu'on fait à la place

Les règles Firebase ne savent pas jouer aux échecs. **La légalité d'un coup (échecs, dames, Puissance 4, Morpion…) ne peut donc pas être vérifiée côté serveur.** Ce qui est mis en place à la place :

| Risque | Parade | Limite |
|---|---|---|
| Un joueur envoie un **coup illégal** (client modifié) | **Chaque navigateur rejoue tout le journal** avec les mêmes règles ; un coup illégal est refusé, l'auteur perd (`illegal`), et un joueur qui voit **son propre** coup invalide se déclare perdant, jamais vainqueur | La détection est faite par le navigateur de l'adversaire. Il faut qu'il soit connecté pour la constater |
| Un joueur écrit un **faux résultat** | Un résultat « fin normale / coup illégal » n'est cru que si **ton propre rejeu** arrive à la même conclusion ; sinon la partie est marquée « **contestée / annulée** » et **aucun score** n'est compté | Le serveur, lui, ne peut pas trancher |
| **Pendu / Mastermind** : le maître **ment** sur ses réponses | Il publie d'abord une empreinte SHA-256 de son secret. En direct, une réponse **impossible** (aucun code ne la produit, masque qui réutilise une position…) le disqualifie. À la fin, le secret est révélé et **chaque réponse est revérifiée** ; mensonge ou empreinte différente ⇒ avertissement affiché | Un mensonge *cohérent* (qui reste possible pour un autre code) **n'est découvert qu'à la fin** — le résultat est déjà enregistré, le score déjà compté ; on affiche seulement un avertissement « ne compte pas cette partie ». Un maître peut aussi **ne jamais révéler** son secret |
| Un joueur **ne joue plus** mais reste connecté | Aucune | Il n'y a **pas de chronomètre de coup** : l'adversaire peut seulement quitter |
| **Spam** : quelqu'un crée des milliers de salons | Un salon ≈ 0,5 Ko, expiration à 24 h, nettoyage facultatif (§7) | Les règles ne peuvent pas limiter un débit. Pour te protéger vraiment : **Firebase App Check** + alertes de quota |
| **Chat** : un joueur envoie beaucoup de messages ou des insultes | Limites de taille (300 car.) et de nombre (100 / joueur), 1 message / 0,7 s côté navigateur, chat réservé aux 2 joueurs du salon | Les règles ne peuvent pas limiter un **débit** (le plafond de 100 messages se consomme vite) et il n'y a ni modération ni bouton « bloquer » : le seul recours est de quitter le salon. Les messages sont stockés dans ta base pendant la vie du salon et **tu peux les lire dans la console Firebase** : ne les présente pas comme privés |
| Quelqu'un **lit un salon libre** dont il connaît le code | Code de 60 bits non devinable ; dès que les 2 places sont prises, lecture réservée aux joueurs | Celui qui reçoit ton lien peut regarder (et prendre la 2ᵉ place) : n'envoie le lien qu'à ton adversaire |
| **Identité** : un compte anonyme est lié au navigateur | Pas d'e-mail, pas de mot de passe | Vider les données du site = nouvelle identité (la place dans un salon en cours est perdue). Les **scores sont locaux** (`localStorage`) et modifiables par leur propriétaire |

### 5.3 Autres limites de jeu

- **Échecs** : toutes les règles (roque, prise en passant, promotion au choix, pat, matériel insuffisant, règle des 50 coups) — mais **pas** la nulle par triple répétition ni par accord mutuel.
- **Dames** : prise obligatoire, rafles, dames ; nulle après 80 demi-coups sans prise ni coup de pion.
- **Bot d'échecs** : profondeur limitée à 3 demi-coups au niveau « Difficile » (la profondeur 4 prend plusieurs secondes dans le navigateur) ; il joue correctement mais reste battable.

---

## 6. Comment c'est testé (et ce qui ne l'a PAS été)

Tout a été testé automatiquement dans un environnement sans navigateur réel :

- **Règles de sécurité** : 130 tests (3ᵉ joueur, usurpation, hors tour, coup après la fin, réécriture d'un ancien coup, secret, expiration, présence…) avec **Targaryen** (simulateur open source des règles Firebase). Puis **14 « mutations »** (on casse volontairement une règle) : les 14 sont détectées.
- **Moteur en ligne** : 79 tests avec un faux Firebase en mémoire qui **applique les vraies règles** (concurrence, déconnexions, reprise, revanche…).
- **Chaque page de jeu** : tests dans de vraies pages chargées dans deux « navigateurs » simulés (jsdom) : solo inchangé, création/rejoindre/jouer/finir/revanche/quitter, tricheurs.
- **Moteur d'échecs** : 7 positions de référence du *perft* (comptage exact des coups légaux), mat, pat, matériel insuffisant.

**Ajout du chat, des prises et du journal (décembre 2026)** — vérifié ainsi :

- **Règles** : 54 tests Targaryen (écrire dans le dossier de l'autre, 3ᵉ compte, message vide / de 301 caractères / sans heure serveur / n°100, modifier ou effacer un message, salon à un seul joueur, salon expiré, création avec un chat pré-rempli, lecture par un tiers…) **+ comparaison avec les anciennes règles** : tout ce qui n'est pas le chat donne exactement le même résultat qu'avant. **9 « mutations »** (on casse une règle du chat) : les 9 sont détectées.
- **Pages dans jsdom, avec un faux Firebase qui applique ces vraies règles** : 89 vérifications — roque, promotion avec prise et échec, prise en passant, échec et mat, rafle de 2 pions, dame prise, bots, deux joueurs en ligne (journal identique des deux côtés, cartes retournées pour les Noirs, pseudo changé en direct), chat (envoi, non lus, ordre, HTML injecté, message de 450 caractères, limite de 100, anti-rafale), **rechargement de la page** (journal, prises et chat reconstruits), Puissance 4, et le cas « règles pas encore republiées ».
- **Rendu** : captures d'écran dans un vrai Chromium (ordinateur et téléphone) pour la mise en page.
- Ce qui n'a **pas** été fait : un test avec le vrai Firebase, avec deux vrais appareils et un vrai réseau (même réserve que ci-dessous).

**À savoir honnêtement :** l'émulateur officiel de Firebase n'a pas pu être téléchargé dans l'environnement de développement (réseau filtré). Les règles ont donc été validées avec Targaryen, **pas** avec l'émulateur ni le vrai service. Avant de compter dessus, refais une vérification chez toi :

```bash
npm i -g firebase-tools
firebase emulators:start --only database,auth      # puis ouvre le site en pointant sur l'émulateur
```

et/ou teste quelques cas dans **Realtime Database → Règles → Simulateur de règles** (par ex. « lecture de `/rooms/AAAAAAAAAAAA` sans authentification » doit être refusée). Il n'a pas non plus été testé avec de vrais navigateurs et un vrai réseau : fais une partie à deux appareils avant de partager le lien.

---

## 7. Nettoyage automatique (facultatif)

Un salon resté seul est supprimé quand son créateur quitte, et un salon terminé l'est quand le dernier joueur part. Mais un salon **abandonné** (onglet fermé, batterie vide…) reste dans la base. Pour tout purger après 24 h :

1. Firebase → **Paramètres du projet → Comptes de service → Générer une nouvelle clé privée** (un fichier `.json`).
2. GitHub → ton dépôt → **Settings → Secrets and variables → Actions** → ajoute :
   - `FIREBASE_SERVICE_ACCOUNT` : **tout le contenu** du fichier `.json` ;
   - `FIREBASE_DATABASE_URL` : l'URL de ta base.
3. Le workflow `.github/workflows/cleanup-rooms.yml` tourne chaque nuit (ou à la main : onglet *Actions → Run workflow*). L'index `createdAt` de `database.rules.json` rend la recherche rapide.

> 🔒 Cette clé donne tous les droits sur ta base : ne la mets **jamais** dans le site, dans `firebase-config.js` ni dans le dépôt. Supprime le fichier `.json` de ton ordinateur une fois les secrets enregistrés.

---

## 8. Dépannage

| Message / symptôme | Cause probable |
|---|---|
| « Le mode en ligne n'est pas encore configuré » | `firebase-config.js` contient encore `REMPLACE_MOI` |
| `auth/operation-not-allowed` | La connexion **Anonyme** n'est pas activée (§2, étape 3) |
| `auth/unauthorized-domain` | Ajoute `TON-PSEUDO.github.io` aux **domaines autorisés** |
| « Accès au salon refusé » / `PERMISSION_DENIED` | Règles non publiées, ou salon complet / terminé / expiré |
| « Salon introuvable » | Code mal recopié (les lettres `I`, `O` et les chiffres `0`, `1` n'existent pas dans les codes) ou salon supprimé |
| « Ce salon est complet » | Les deux places sont prises par d'autres comptes |
| « Ce code est pour un autre jeu » | Tu es redirigé vers la bonne page automatiquement |
| La page reste sur « Synchronisation… » | Connexion Internet coupée ; la reconnexion est automatique |
| Pendu / Mastermind : « Ton mot (code) est introuvable sur cet appareil » | Le maître garde son secret dans **son navigateur** : s'il a changé d'appareil ou vidé les données du site, il ne peut plus répondre ⇒ « Quitter », puis revanche |

---

## 9. Structure des données (pour les curieux)

```
rooms/<12 car.>/
  game        "morpion" | "connect4" | "chess" | "checkers" | "pendu" | "mastermind"
  createdAt   heure serveur            turn "p1"|"p2"          moveCount 0…500
  players/p1|p2   { uid, name }        presence/p1|p2   true | date de déconnexion (serveur)
  opts        { colors, tries, len, diff }   (réglages du salon, ex. Mastermind)
  moves/<n>   { n, by:"p1"|"p2", d:{…} }     d = {i} morpion · {c} P4 · {f,t,p} échecs · {s:"42.28.14"} dames
                                              · {l}/{m} pendu (lettre / masque) · {g}/{b,w} mastermind (essai / noirs, blancs)
  result      { winner:"p1"|"p2"|"draw", reason:"rules"|"forfeit"|"timeout"|"illegal", by }   (écrit une seule fois)
  commit      { h: SHA-256(sel:secret), len }     reveal { w: secret, s: sel }   (Pendu / Mastermind)
  nextRoom    code du salon de revanche
  chat/p1|p2/<n>   { t: "texte (≤ 300 car.)", ts: heure serveur }     n = 0…99, un dossier par joueur, écrit une seule fois
```

Les pièces prises et le journal des Échecs / Dames **ne sont pas dans la base** : ils se déduisent des coups (`moves/…`) que chaque navigateur rejoue.

### Ajouts (2 à 5 joueurs et bataille navale)

- `players/p1…p5`, `turn` et `result.winner` peuvent valoir `p1` à `p5` ; `max` (2 à 5) n'existe que pour `colonnes` et `couleurs`.
- `opts.seed` : graine du mélange des cartes. `opts.goal` : réglage de fin de partie.
- `moves/<n>/d` : `{s, k}` (Colonnes), `{c}` ou `{p}` (Couleurs), `{c}` tir puis `{a: 'm' | 'h' | 'k0'…'k4'}` réponse (bataille navale).
- `sec/p1`, `sec/p2` : empreintes des flottes. `rev/p1`, `rev/p2` : grille et sel révélés à la fin.
- `chat/p1…p5/<n>` : messages de chaque joueur.
- Les sections ci-dessus qui parlent de « 2 joueurs » concernent les jeux en duel.
