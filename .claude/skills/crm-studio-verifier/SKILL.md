---
name: crm-studio-verifier
description: Procédure de vérification du lien Studio → CRM (« teste », « vérifie le lien studio »). Checklist manuelle dans le navigateur et relecture de la base Firestore (studioSiteLinks, clients studio:true).
---

# Vérifier le lien Studio → CRM

Claude ne peut pas ouvrir le site ni le compte studio depuis une session cloud : la partie navigateur est à faire par l'utilisateur, Claude relit ensuite la base.

## Côté utilisateur
1. Ouvrir le CRM, recharger 2 fois, aller dans **Rendez-vous studio** : bandeau « Site relié » (sinon cliquer « Connecter le studio »).
2. Sur une réservation confirmée : voir « Reste à payer … » + bouton « Encaisser le reste ».
3. **Clients** : badge Studio, la recherche « studio » filtre ces clients.
4. **Dettes** : le client est présent, détail « Studio : réf — reste », bouton de relance.
5. Sans demande confirmée : faire une fausse réservation, confirmer l'acompte dans Studio équipe, tester, puis annuler.

## Côté Claude
- Lancer `node --test tests/crm/*.test.mjs` (11 tests attendus verts).
- Relire Firestore (`sponsor-test-20c6b`) : collection `studioSiteLinks` (ids `sso_*`) et clients avec `studio: true` ; vérifier qu'aucune dette n'est comptée deux fois et qu'une collection inconnue reste refusée.
- Un résultat vide est normal tant qu'aucune demande n'a l'acompte confirmé et que le CRM n'a pas été ouvert connecté.
- Dire clairement ce qui n'a pas pu être testé dans un vrai navigateur.
