# Emails Meta → CRM

Le script lit vos emails Meta dans Gmail toutes les 15 minutes et met à jour l'onglet **Ventes › Emails Meta** du CRM.

| Email Meta | Ce que fait le CRM |
|---|---|
| Pub approuvée | Si le client est trouvé avec certitude et n'a **qu'une** tâche « En attente », la tâche passe **« En cours »**. Sinon, le CRM propose un bouton. |
| Pub refusée | Le CRM propose « Problème » pour la tâche. Rien ne change sans votre clic. |
| Reçu de paiement | Le CRM affiche la **dépense réelle en $ par campagne et par client** du mois. |
| Compte restreint / paiement échoué | Une **alerte rouge** s'affiche en haut de l'onglet, avec un message à l'ouverture. |

Le script ne touche jamais à l'argent: aucune vente, dette ou caisse n'est modifiée automatiquement.

**Coût:**
- **IA:** aucun token, car l'analyse se fait par règles fixes.
- **Firebase, script:** 1 écriture par email Meta utile, et aucune lecture.
- **Firebase, CRM:** 1 lecture par nouvel email. Les anciens sont gardés sur l'appareil.

## Installation (environ 10 minutes, une seule fois)

> **Avant tout:** le compte Gmail qui reçoit les emails Meta (celui de l'agence) doit être **propriétaire ou éditeur** du projet Firebase **`sponsor-test-20c6b`**. Vérifiez dans Firebase › Paramètres du projet › Utilisateurs et autorisations.
> S'il ne l'est pas, ajoutez-le avec le rôle « Éditeur ».

1. Connectez-vous à Google avec le compte Gmail qui reçoit les emails Meta, puis ouvrez **script.google.com**.
2. Cliquez sur **Nouveau projet** et nommez-le « Emails Meta CRM ».
3. Remplacez tout le contenu de `Code.gs` par celui du fichier `Code.gs` de ce dossier.
4. Affichez le fichier de configuration: cliquez sur ⚙️ **Paramètres du projet**, cochez **« Afficher le fichier manifeste appsscript.json »**, puis remplacez son contenu par celui de `appsscript.json`.
5. Testez sans rien écrire: en haut, choisissez la fonction **`testSansEcrire`**, puis cliquez sur **Exécuter**. Google demande des autorisations: acceptez avec votre compte.
   - Si un écran indique « Application non validée », cliquez sur **Paramètres avancés**, puis sur **Accéder à Emails Meta CRM**. C'est votre propre script.
   - Le **Journal d'exécution** liste les emails trouvés et leur type: `approved`, `receipt`, etc.
6. Lancez une vraie synchronisation: choisissez **`syncMetaEmails`**, puis cliquez sur **Exécuter**. Le journal doit afficher « X écrit(s) ». Si vous voyez une erreur `403`, revenez à la remarque sur le rôle « Éditeur » plus haut.
7. Automatisez: choisissez **`installTrigger`**, puis cliquez sur **Exécuter**. Le script tournera désormais seul toutes les 15 minutes.
8. Publiez les nouvelles **règles Firestore**, puisque le fichier `firestore.rules` a été mis à jour: ouvrez la console Firebase › Firestore › Règles, collez le fichier, puis cliquez sur **Publier**.

## Pour un rattachement automatique fiable

Le CRM retrouve le client grâce au **nom de la pub** (pour les approbations) ou au **nom de la campagne** (pour les reçus). Mettez dans ce nom:
- **soit le nom du client tel qu'il est dans le CRM**, par exemple « Lina Shop - promo hiver »;
- **soit son code client**, par exemple « CL-0012 promo ». C'est le plus sûr.

Si le nom n'est pas reconnu, l'email apparaît dans « À traiter », avec les clients possibles.

## Si Meta change ses emails

Le texte des emails Meta peut changer. Dans ce cas, lancez `testSansEcrire`. Si une ligne affiche « ignoré » alors qu'elle devrait être reconnue, envoyez-moi le sujet de l'email et j'ajusterai les règles de la fonction `classify`.
