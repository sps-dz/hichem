---
name: crm-firestore-regles
description: Modifier les règles Firestore du CRM ou ajouter une collection, et les publier. À utiliser quand firestore.rules change ou qu'une nouvelle collection est ajoutée au CRM.
---

# Règles Firestore du CRM

- Fichier : `firestore.rules` (projet `sponsor-test-20c6b`).
- Toute nouvelle collection doit y être déclarée explicitement ; les collections inconnues restent refusées (le vérifier après publication).
- **Claude ne peut pas publier les règles ni se connecter aux consoles Firebase** : la publication est manuelle (console Firebase ou `firebase deploy --only firestore:rules` par l'utilisateur). Le dire explicitement après tout changement de règles.
- Option future : GitHub Action de publication, qui demande une clé de compte de service Firebase dans les secrets GitHub.
- Les écritures liées (client + dette + doc de lien) se font **en transaction** pour rester idempotentes en multi-appareils.
- Après modification de JS : monter les versions de cache dans `sw.js` et `index.html`.
- Les deux projets Firebase sont distincts : CRM `sponsor-test-20c6b`, site studio `sponsorhichem`. Ne pas les confondre.
- Workflow : branche de travail, tests `node --test tests/crm/*.test.mjs`, PR seulement si demandée (le déploiement GitHub Pages part de `main`).
