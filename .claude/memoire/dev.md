# Mémoire — dev-hichem

> Lue au début de chaque tâche, mise à jour à la fin. Dépôt public : aucune donnée sensible.
> Format : `- AAAA-MM-JJ — leçon (fichier, commande ou décision)`. Corriger plutôt qu'empiler.

## État du projet (à tenir à jour)
- Chat Claude pas en ligne : Hichem doit lancer `wrangler login`, mettre `ANTHROPIC_API_KEY` et `TEAM_CODE` lui-même, `wrangler deploy`, puis donner l'adresse pour remplir `CHAT_URL` (voir `worker/README.md`).
- Prix horaires du studio : la grille en ligne contient encore les anciennes valeurs par tranche ; Hichem doit saisir les tarifs horaires dans Équipe (admin du site).
- À faire plus tard : primes sur la marge encaissée (à valider avant de coder) ; fermer les règles Firestore du CRM (attention à la connexion des employés) ; sauvegardes qui n'incluent pas les sponsors ouverts.

## Leçons
- 2026-12-12 — Cause des pannes de synchro : quota gratuit Firestore épuisé (sonde REST d'un document inexistant → 429 RESOURCE_EXHAUSTED). Remise à zéro vers 9 h en Algérie.
- 2026-12-12 — Une erreur sur le document de réglages bloquait toute la synchro : chaque partie (réglages, collections, suppressions) doit échouer seule.
- 2026-12-13 — Sauvegarder avant que les collections soient chargées réécrivait tout et écrasait le cloud avec une vieille copie : `cloudReady[col]` bloque l'écriture tant que la collection n'est pas chargée.
- 2026-12-13 — Lectures : l'ancien chargement relisait toutes les collections à chaque ouverture. Nouveau chargement « seulement ce qui a changé » (`_syncAt` + copie IndexedDB) : banc avec 3 000 ventes → 3 008 lectures la 1re fois, ~0 ensuite (Firestore compte au moins 1 lecture par requête, soit ~17 par ouverture).
- 2026-12-13 — Firebase compat 10.7.1 n'a pas `count()` : impossible de détecter les suppressions sans tout relire → marqueur `_deleted`.
- 2026-12-13 — Fenêtres invisibles : la règle CSS de l'overlay remplaçait l'animation `.fade-in` (opacity 0) → `animation ... both; opacity: 1`.
- 2026-12-13 — `ext.js` enveloppe `markAbsent`, `removeAbsence`, `deleteAbsence`, `addAbsenceEntry` pour recopier les absences dans ExtStore : toute nouvelle fonction qui modifie `appState.absences` doit être ajoutée à cette liste.
- 2026-12-13 — La paie est dans l'onglet `performance` (Équipe), pas dans un onglet `payroll`.
- 2026-12-13 — Banc de test : le faux Firebase doit refuser aussi `get()` (pas seulement `onSnapshot`) et exposer `DocumentReference` pour tester l'horodatage.
- 2026-12-14 — Emails Meta : script Apps Script `tools/gmail-meta/Code.gs` (règles fixes, 0 IA) écrit dans `metaEvents` via REST + jeton du compte Google (IAM, contourne les règles) ; le CRM (`meta-mail.js`) lit seulement après un curseur `createdAt` gardé en localStorage. Auto limité à pending → in_progress (aucun argent). Dans le HTML des mails Meta, les liens sont en `&amp;b=` (base64) : la regex doit accepter `;b=`.
- 2026-12-14 — Tests vm : les tableaux créés dans le bac à sable ne sont pas `deepEqual` aux tableaux du test (autre royaume) → comparer après `JSON.parse(JSON.stringify())`.
- 2026-12-13 — Les agents lisent les vrais chiffres avec `tools/crm-donnees.mjs` (REST Firestore anonyme, lecture seule, filtre par `date` 'AAAA-MM-JJ', cache du jour dans `donnees/` ignoré par git). Si les règles Firestore sont fermées un jour, ce script devra s'authentifier : le mettre à jour en même temps. Dans les ventes, `priceDzd` = prix de vente et `totalDzd` = coût (dollars × taux d'achat).
