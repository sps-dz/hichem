# Mémoire — finance-hichem

> Lue au début de chaque tâche, mise à jour à la fin. Dépôt public : pas de soldes réels, pas de noms de clients.
> Format : `- AAAA-MM-JJ — leçon ou décision`. Corriger plutôt qu'empiler.

## Décisions de Hichem
- 2026-12-10 — Marge minimale sur le dollar : 40 DA/$. Frais RedotPay réels : pas encore donnés.
- 2026-12-10 — Prix FB/IG affichés = prix finaux, gestion incluse.
- 2026-12-10 — Annulation : acompte rendu en entier tant que la campagne n'est pas lancée ; ensuite seul le budget non dépensé est rendu.
- 2026-12-10 — Plafond de dette d'un sponsor ouvert : 7 jours de budget.
- 2026-12-10 — Paiements confirmés seulement par l'admin et les employés ayant l'accès « Paiements ».
- 2026-12-10 — Primes : à calculer sur la marge encaissée plutôt que sur le nombre de tâches (règle à proposer, pas encore codée).
- 2026-12 — Studio : acompte minimum 500 DA ; tarif horaire, −7 % la demi-journée, −15 % la journée.
- 2026-12-13 — On reste sur le plan Firebase gratuit (pas de plan Blaze).

## Questions ouvertes pour un comptable agréé
- Régime fiscal (IFU, auto-entrepreneur ou réel) ; budget pub refacturé = chiffre d'affaires ou débours ; traitement de l'USDT ; timbre et conservation des factures ; CNAS / IRG.

## Leçons
- 2026-12-13 — Une seule source pour l'argent : `FinanceCore.movements()` ; si deux écrans diffèrent, chercher un calcul qui ne passe pas par elle.
- 2026-12-13 — Bilan novembre : aucune donnée de mois dans le dépôt (pas d'export CRM, ni CSV, ni sauvegarde ; les .zip/.sqlite ne contiennent rien de financier). Il faut un export de sauvegarde du CRM. Formules vérifiées : résultat net = CA (ventes + encaissements Studio) − coût (dollars × taux d'achat de la vente) − frais − salaires non liés − frais USDT (`calculations.js` `_profitParts`, `accounting.js` `bilan`). Mois clôturé = chiffres figés.
- 2026-12-13 — Chiffres réels : `node tools/crm-donnees.mjs resume --mois AAAA-MM` (lecture seule). `priceDzd` = prix de vente, `totalDzd` = coût ; ventes « problème » et ids `tx-emp-` exclues ; paie = lignes `paid`. Soldes de caisse officiels : écran Ma finance (nouveau départ non appliqué par le script).
