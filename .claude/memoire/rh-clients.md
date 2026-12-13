# Mémoire — rh-clients-hichem

> Lue au début de chaque tâche, mise à jour à la fin. Dépôt public : pas de noms, téléphones ni salaires réels.
> Format : `- AAAA-MM-JJ — leçon ou décision`. Corriger plutôt qu'empiler.

## Décisions de Hichem
- 2026-12-10 — Avis clients et captures : oui, avec l'accord du client (WhatsApp suffit).
- 2026-12-10 — Lancer un abonnement mensuel et un parrainage : contenu, prix et récompense à proposer puis faire valider.
- 2026-12-10 — Primes sur la marge encaissée au lieu du nombre de tâches : à proposer avant de coder.

## Règles en place dans le CRM
- Absence non justifiée = retenue de salaire de base ÷ 30 par jour ; justifiée = pas de retenue.
- Congés (onglet RH) : 30 jours par an par défaut (réglable), jours calendaires, seuls les congés annuels réduisent le solde ; les congés ne touchent pas la paie.
- Données RH et absences : modifiables par l'admin (absences aussi par la permission « paie »).

## Leçons
- 2026-12-13 — Section RH créée (onglet « RH », menu Gestion) : dossiers, congés, alertes de fin de contrat et d'essai.
- 2026-12-13 — Chiffres clients (dettes, avances, nombre de clients) : `node tools/crm-donnees.mjs resume`. Fiches RH, congés et absences justifiées : seulement via une sauvegarde du CRM (`--fichier`).
