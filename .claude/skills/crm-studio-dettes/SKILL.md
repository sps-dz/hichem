---
name: crm-studio-dettes
description: Règles métier et architecture du lien Studio → CRM (clients avec badge Studio, reste à payer, dettes, relances). À utiliser pour toute modification ou question sur les réservations du site studio, l'acompte, « Encaisser le reste », les dettes studio ou studioSiteLinks.
---

# Lien Studio → CRM (clients, reste à payer, dettes)

## Contexte
- Dépôt `sps-dz/hichem` : CRM (Sponsor Manager) + plateforme `studio/`.
- Firebase CRM : `sponsor-test-20c6b` (`assets/js/firebase-init.js`). Firebase site studio : `sponsorhichem` (`studio/web/lib/firebase.js`), demandes lisibles seulement par l'équipe studio (compte Google).
- Le site vitrine est un autre dépôt (`hichem-sponsor`) : pas de clients ni de dettes.

## Règles métier (décisions validées, ne pas remettre en cause sans accord)
1. Un client réservant sur le site entre dans la liste clients du CRM avec un **badge Studio**, **après confirmation de l'acompte** dans Studio équipe. Sans acompte : reste dans la cloche (notifications).
2. Le **reste à payer est saisi dans le CRM** via « Encaisser le reste » : l'argent entre dans la caisse choisie, la dette baisse.
3. L'acompte reste compté dans Studio équipe, **pas** dans les caisses du CRM.
4. **Dette = total − acompte**. Prix corrigé ou annulation dans Studio équipe : on applique seulement la différence (delta).
5. Le client doit être retrouvable dans **Dettes** et relançable (WhatsApp / Instagram, message « réservation au studio » si pas d'autre impayé).

## Architecture
| Fichier | Rôle |
|---|---|
| `assets/js/studio-crm-link.js` | Cœur : lie demande confirmée ↔ client CRM, crée la dette, bouton encaisser, message de relance |
| `assets/js/studio-site-sync.js` | Appelle le module à chaque maj des demandes, affiche reste + bouton, compte les paiements CRM dans « Reste à encaisser » |
| `assets/js/finance-core.js` | Mode « Nouveau départ » : `StudioCrm.addDebtDeltas` |
| `assets/js/ui-render.js`, `crm.js` | Badge Studio, recherche « studio » |
| `assets/js/operations.js` | Dettes & risque : badge, détail, encaissement |
| `assets/js/clientcare.js`, `ui-handlers.js` | Relances |
| `firestore.rules` | Collection `studioSiteLinks` |
| `index.html`, `sw.js` | Chargement du module ; **monter la version de cache** à chaque changement JS |
| `tests/crm/studio-crm-link.test.mjs` | `node --test tests/crm/*.test.mjs` |

## Modèle de données
- Un doc par demande : `studioSiteLinks/sso_<id demande>`, créé **en transaction Firestore** avec la fiche client (jamais de dette comptée deux fois, jamais de fiche en double, même avec plusieurs appareils).
- Client retrouvé par **téléphone** normalisé (0555…, +213555…, 00213…) ; sinon nouvelle fiche `client_stu_<9 chiffres>`, champ `studio: true`.
- Reste encaissé = paiement CRM ordinaire (`appState.payments`, champ `studioOrderId`).
- Fusion de doublons : les réservations studio suivent la fiche gardée.

## Limites connues
- Le lien ne se fait que CRM ouvert et connecté au studio (« Connecter le studio ») ; rattrapage à la prochaine ouverture.
- Reste payé puis annulation : le client garde un crédit, remboursement manuel.
- Le reste encaissé n'apparaît pas dans le CA de Studio équipe (option : l'y écrire aussi).

## Pistes non faites
- Écrire le reste encaissé dans Studio équipe (paiement « Reste »).
- GitHub Action publiant `firestore.rules` (exige une clé de compte de service Firebase en secret).
