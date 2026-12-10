# Notes TP Séance 3 — CRUD, validation et règles métier

## Suppression d'un événement ayant déjà des ventes (`DELETE /v1/events/{id}`)

### Choix du code HTTP : `409 Conflict`

Lorsqu'on tente de supprimer un événement pour lequel au moins un billet a déjà été vendu (`sold > 0`) ou une commande existe en base (`orders.event_id`), l'API refuse la suppression et renvoie **`409 Conflict`** au format `application/problem+json`.

**Pourquoi `409 Conflict` et pas un autre code ?**
- **Pas `400 Bad Request`** : la requête HTTP est parfaitement bien formée syntaxiquement.
- **Pas `404 Not Found`** : l'événement existe bien en base (si l'identifiant est inconnu, on renvoie bien `404` avant cette vérification).
- **Pas `422 Unprocessable Entity`** : les paramètres de la requête sont valides (un `DELETE` n'a pas de corps invalide) ; le refus ne vient pas des données envoyées mais de **l'état actuel de la ressource côté serveur**.
- **`409 Conflict`** indique précisément que l'opération entre en conflit avec l'état courant de la ressource (ici, l'existence de commandes et de billets vendus).

### Lien avec les commandes/billets et la base de données

Les tables `orders` et `tickets` référencent `events(id)` via des clés étrangères (`PRAGMA foreign_keys = ON`). Vérifier `ev.sold > 0` et l'existence de commandes liées **dans le service avant le `DELETE` SQL** permet :
1. De préserver l'intégrité comptable et l'historique des achats (on ne peut pas effacer des billets déjà achetés par des clients).
2. De renvoyer une erreur métier propre (`409` en `application/problem+json`) au lieu de laisser SQLite lever une erreur technique de contrainte de clé étrangère (`500`).

### Alternative métier

Si un organisateur doit annuler un événement ayant déjà des ventes, il ne le supprime pas physiquement : il utilise **`PATCH /v1/events/{id}`** avec `{"status": "cancelled"}`. L'événement reste ainsi consultable dans l'historique (pour les commandes, billets et éventuels remboursements) tout en empêchant toute nouvelle commande (`POST /v1/orders` n'accepte que les événements en `status = "published"`).