# Mobilic de la flemme

Page pour saisir sa journée sur [Mobilic](https://mobilic.beta.gouv.fr/app) en un seul écran : heures, pause (30 ou 45 min), activité, véhicule et motif. Le départ et l'arrivée sont toujours le dépôt (`DEPOT` dans `api.js`). Envoyer valide la journée après confirmation. Chaque personne se connecte avec son propre compte et indique ses vraies heures.

Le mot de passe n'est jamais enregistré : seuls les jetons de session Mobilic restent sur l'appareil, et Déconnexion les efface.

## Fichiers

- `api.js` : appels à l'API Mobilic (connexion, envoi, lecture de la semaine)
- `plan.js` : calcul des heures et de la pause
- `live.js` : le mode manuel
- `late.js` : le bouton « Départ oublié »
- `accept.js` : les règles à accepter à la première ouverture
- `app.js` : la page

Après une modification, augmenter les `?v=` dans `index.html` et `sw.js`, ainsi que `CACHE` dans `sw.js`.

## Mode manuel

Dans Paramètres. Départ, Pause, Reprendre et Terminer partent sur Mobilic au moment de l'appui, donc sans motif. Terminer valide la journée après confirmation. La pause affiche 30 min restantes ; c'est l'appui sur Reprendre qui fixe la vraie fin. Sans réseau, l'appui est gardé sur le téléphone avec son heure exacte et envoyé dès le retour du réseau, page ouverte.

## Départ oublié

Pour un départ oublié. Demande la vraie heure de départ, puis la pause si le départ date de plus de 6 h (« Aucune » possible, et une pause pas encore finie est refusée). Tout part avec le motif « oubli » et la journée continue en direct. Rien n'est calculé ni inventé, et la page ne propose pas d'effacer cette saisie : une correction se fait dans Mobilic.

## Règles à accepter

Affichées à la première ouverture, une fois par compte Mobilic et par téléphone. L'accord (nom, numéro Mobilic, version du texte, date) est gardé sur le téléphone puis envoyé au serveur de l'Historique, qui le garde 5 ans. Tant que ce serveur n'est pas déployé, il est renvoyé à chaque ouverture. Texte complet dans `mentions.html`. Texte modifié = changer `RULES_VERSION` dans `accept.js`.

## Historique

`journal-worker.js` est un worker Cloudflare séparé de celui de l'ancien projet. Il reçoit le nom, la dernière visite et les dernières heures envoyées (effacés après 12 mois sans visite), et l'accord aux règles (gardé 5 ans). Tout ce qu'il reçoit doit rester annoncé dans le message d'accord et dans `mentions.html`. Seul le compte de `SUIVI_EMAIL` peut le lire. Tant qu'il n'est pas déployé, le bouton Historique reste caché. Pour le déployer : créer le KV, mettre son id dans `wrangler.toml`, définir les secrets `SUIVI_KEY` et `SUIVI_EMAIL` (email du compte Mobilic du responsable), puis `npx wrangler deploy`.

## À savoir

- Mobilic attend une saisie en temps réel. Une saisie après coup demande un motif, visible par l'entreprise.
- Une fois la journée validée, seul le gestionnaire peut corriger. Avant (mode manuel en cours, ou validation ratée), un bouton permet de la supprimer.
- Un compte qui n'utilise que FranceConnect ne peut pas se connecter ici.
- Mobilic prévoit une [procédure d'accès](https://developers.mobilic.beta.gouv.fr/processus-dinterfacage) pour les logiciels connectés à son API. Cette page ne l'a pas suivie.

## GitHub Pages

1. Pousser ce dossier sur un dépôt GitHub.
2. Settings → Pages → Deploy from a branch → `main` → `/` (root).
