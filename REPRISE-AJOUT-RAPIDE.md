# Reprise de discussion — Skills, agents et « Ajout rapide » du CRM

Dernière mise à jour : 12/12/2026

## Contexte
- Dépôt : `sps-dz/hichem` (CRM Sponsor Manager + `studio/`). Branche de travail : `claude/vigilant-gates-ijc0np`.
- Les skills créés à partir de `REPRISE-DISCUSSION.md` (lien Studio → CRM) et l'ajout rapide sont **fusionnés dans `main`** (PR n°6 et n°7). GitHub Pages déploie `main`.

## Ce qui a été fait

### 1. Skills Claude Code (`.claude/skills/`)
| Skill | Contenu |
|---|---|
| `crm-studio-dettes` | Règles métier et architecture du lien Studio → CRM (badge Studio, reste à payer, dette = total − acompte, `studioSiteLinks`) |
| `crm-studio-verifier` | Procédure « teste » : checklist navigateur + relecture Firestore + tests |
| `crm-firestore-regles` | Modifier/publier `firestore.rules` (publication manuelle, 2 projets Firebase distincts) |

### 2. Agents Claude Code (`.claude/agents/`, modèle haiku, sans service payant)
`client-fiche`, `client-transcription`, `client-import` — ils préparent des fichiers dans `clients-a-importer/`. Ils ne servent que dans Claude Code ; sur téléphone, utiliser l'Ajout rapide du site.

### 3. Ajout rapide dans le CRM en ligne (téléphone ou PC)
Onglet **Clients** → carte « Ajout rapide (coller les infos) » (`assets/js/quick-client.js`, branchée dans `assets/js/crm.js`).
- On colle nom, @instagram, téléphone, ville, notes : analyse par règles dans le navigateur (aucune API, coût zéro).
- Crée la fiche client + garde le texte comme **transcription** (`clientMeta.transcripts`, visible dans la fiche client).
- Détecte les doublons (téléphone, Instagram, nom) → bouton « Ajouter à sa fiche ».
- Menu **Opération** : *Aucune* / *Vente* (transaction `TX-xxx`, montant $, prix DA, taux d'achat, payée ou non) / *Paiement reçu* (montant, caisse Espèces / BaridiMob / USDT, baisse la dette).
- Une opération incomplète est refusée sans créer de client.
- `sw.js` cache `v33`, `index.html` charge `quick-client.js?v=2`.
- Tests : `node --test tests/crm/*.test.mjs` → 17 réussis (`tests/crm/quick-client.test.mjs`).

## Limites / pas testé
- **Jamais testé dans un navigateur** (pas d'accès au site ni au compte depuis la session cloud).
- Analyse du texte par règles : mieux avec le nom sur la première ligne ou « Nom : … ».
- Pas encore dans l'ajout rapide : To-Do, frais, dettes manuelles.
- Les agents ne sont pas reliés au CRM en ligne (pas d'identifiants Firebase côté Claude).

## Prochaines étapes
1. Recharger le CRM 2 fois, onglet Clients : vérifier la carte « Ajout rapide ».
2. Tester avec un faux client : fiche + transcription, puis vente impayée, puis paiement ; vérifier Dettes et caisses.
3. Signaler ce qui ne va pas (analyse du texte, champs manquants).
4. Idées : ajouter To-Do / frais à l'ajout rapide ; améliorer l'analyse (ville, formats de téléphone) ; écrire le reste Studio dans Studio équipe.

## Rappels
- Claude ne peut pas publier les règles Firebase ni se connecter aux consoles.
- Ne pas créer de PR sans demande ; fusion = demande explicite de l'utilisateur.
- Reprendre sur PC : `git pull` sur `main`, puis lire ce fichier et `REPRISE-DISCUSSION.md`.
