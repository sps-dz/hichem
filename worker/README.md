# Chat Claude : serveur (Cloudflare Worker)

Ce petit serveur garde la **clé API Anthropic**. Le site et le CRM l'appellent, jamais Anthropic en direct : la clé ne doit jamais apparaître dans le dépôt, qui est public.

| Qui | Où | Modèle | Accès | Données |
|---|---|---|---|---|
| Visiteurs | site client (`studio/web`) | Claude Haiku 5.5 (rapide, très peu cher) | libre, 15 messages/min par IP | infos publiques de `src/knowledge.js` |
| Admin | CRM | Claude Opus 5.5 (le plus fort) | connexion admin Firebase vérifiée | résumé du CRM préparé par le navigateur |
| Équipe | CRM | Claude Opus 5.5 | **code équipe** (demandé une fois) | résumé limité aux onglets de l'employé |

## Mise en ligne (une seule fois, environ 10 minutes)

1. **Clé Anthropic.** Sur https://console.anthropic.com, créez une clé API (*API Keys*), puis ajoutez un moyen de paiement ou des crédits. Gardez la clé pour l'étape 4.
   - Conseil : dans *Limits*, fixez un plafond de dépense mensuel, par exemple 20 $.
2. **Compte Cloudflare** gratuit sur https://dash.cloudflare.com/sign-up.
3. Dans un terminal, depuis ce dossier `worker` :
   ```powershell
   npm install
   npx wrangler login
   ```
4. Enregistrez les secrets. La valeur est demandée au clavier et n'est jamais écrite dans un fichier.
   ```powershell
   npx wrangler secret put ANTHROPIC_API_KEY
   npx wrangler secret put TEAM_CODE
   ```
   `TEAM_CODE` : inventez un code (par exemple 12 caractères au hasard) et donnez-le aux employés.
5. Vérifiez `wrangler.toml` :
   - `ALLOWED_ORIGINS` doit contenir l'adresse exacte du CRM et du site, sans « / » à la fin ;
   - `ADMIN_EMAILS` contient les emails admin.
6. Mettez en ligne :
   ```powershell
   npx wrangler deploy
   ```
   Wrangler affiche l'adresse, par exemple `https://hichem-claude-chat.xxx.workers.dev`.
7. Collez `<adresse>/chat` dans la constante `CHAT_URL` de deux fichiers :
   - `assets/js/claude-chat-crm.js` (CRM) ;
   - `studio/web/lib/claude-chat-site.js` (site), puis `firebase deploy --only hosting` depuis `studio/`.

Tant que `CHAT_URL` est vide, la bulle de chat n'apparaît pas. Après avoir rempli `CHAT_URL` :
- passez `claude-chat-crm.js?v=1` en `?v=2` dans `index.html` ;
- augmentez le numéro de cache dans `sw.js` (`v26` → `v27`).

8. **Premier test réel** (juste après le déploiement) :
   - posez une question sur le site, en visiteur ;
   - posez une question dans le CRM, connecté en admin.

   Si la question admin renvoie « Demande refusée par le service (400) », retirez `betas` et `fallbacks: "default"` dans `src/index.js` (repli automatique en cas de refus), puis redéployez. Ces deux options n'ont pas pu être vérifiées sans vraie clé.

## Mettre à jour les réponses des visiteurs
Modifiez `src/knowledge.js` (offres, prix, FAQ), puis lancez `npx wrangler deploy`. N'y mettez jamais de données internes.

## Tests
```powershell
npm test
```
Ce test se fait hors ligne : Anthropic et Google sont simulés, donc aucun coût.

## Coût indicatif
- Une question de visiteur coûte environ 0,0003 $ (Haiku).
- Une question admin coûte environ 0,01 à 0,05 $ (Opus, selon la taille du CRM). Le résumé du CRM est mis en cache pendant la conversation, ce qui réduit le prix des questions suivantes.
- Le plafond fixé dans la console Anthropic protège contre les abus.

## Sécurité
- La clé reste dans les secrets Cloudflare.
- Seuls les sites listés dans `ALLOWED_ORIGINS` sont acceptés.
- L'accès admin est vérifié auprès de Google (jeton Firebase).
- Le code équipe est comparé en temps constant.
- Limites de débit pour les visiteurs et l'équipe.
- Les données envoyées par le CRM sont celles que l'utilisateur voit déjà. Tant que les règles Firestore du CRM restent ouvertes (voir l'audit de sécurité), c'est ce point qu'il faut corriger en priorité, pas le chat.
