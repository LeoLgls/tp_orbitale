# Analyse Schemathesis — TP Séance 6

## Commande initiale exécutée

```bash
st run openapi.yaml --url http://localhost:3000 --max-examples 50
```

Exécution initiale : **974 cas générés**, **0 erreur 500**, et **13 échecs** répartis en 4 catégories (plus 1 écart supplémentaire détecté en phase `Coverage` après les premières corrections).

---

## Échecs détectés, analyses et décisions

### 1. `ST204` — Méthodes HTTP non prévues renvoyant `404` au lieu de `405`
- **Échec observé :** `TRACE /v1/events` et `TRACE /v2/events` renvoyaient `404 Not Found` (handler catch-all de `src/app.js`) au lieu de `405 Method Not Allowed`.
- **Analyse :** vrai défaut côté API. Une ressource existante appelée avec une méthode non supportée doit répondre `405` avec l'en-tête `Allow` listant les méthodes autorisées (RFC 9110).
- **Décision — Correction API :** ajout d'un gestionnaire `r.all(...)` à la fin des routeurs `depart-node/src/routes/events.js` et `depart-node/src/routes/orders.js` renvoyant `Problem(405, 'method-not-allowed', ...)` avec l'en-tête `Allow` approprié (`GET, POST`, `GET, PATCH, DELETE`, etc.), et documentation de la réponse `405` dans `openapi.yaml`.

### 2. `ST108` — Champ `errors` exigé sur toutes les réponses `422`
- **Échec observé :** sur `GET /v1/events`, `GET /v2/events` (`invalid-cursor`) et `POST /v1/orders` (`event-not-available`), la réponse `422` au format RFC 9457 ne contenait pas de tableau `errors`, alors que `ValidationProblem` dans `openapi.yaml` déclarait `required: [errors]`.
- **Analyse :** vrai défaut côté contrat. Le statut `422` couvre à la fois les erreurs de validation Zod (qui incluent `errors[]` par champ) et les rejets métier/sémantiques globaux (`invalid-cursor`, `event-not-available`, `idempotency-key-reused`) qui n'ont qu'un `Problem` standard sans liste de champs.
- **Décision — Correction contrat :** dans `openapi.yaml`, la propriété `errors` de `ValidationProblem` reste documentée mais n'est plus obligatoire (`required: [errors]` retiré). Alignement également du schéma `Order` (`quantity` + `total` au lieu de `totalAmount`) et des schémas d'entrée `EventCreate`/`EventPatch` (`description` chaîne non nulle, bornes `price <= 1000000`, suppression de `/v1/scans` non implémenté).

### 3. `ST201` — `POST /v2/events` acceptait `price` sans `currency`
- **Échec observé (phase `Coverage`) :** un `POST /v2/events` avec `price: { amount: 3900 }` (sans `currency`) répondait `201 Created` au lieu de `422`, alors que le schéma OpenAPI `Money` impose `required: [amount, currency]`.
- **Analyse :** vrai écart entre la validation Zod et le contrat : `PriceV2` dans `depart-node/src/schemas.js` avait `.default('EUR')` sur `currency`, ce qui rendait le champ implicite en entrée.
- **Décision — Correction API :** suppression de `.default('EUR')` dans `PriceV2` (`depart-node/src/schemas.js`) afin d'exiger explicitement `currency: "EUR"` conformément au contrat `Money`.

### 4. `ST202` — Requêtes conformes au schéma refusées (`412`, `422`, `428`)
- **Échec observé :**
  - `GET /v1/events?cursor=0` et `GET /v2/events?cursor=0` → `422` (`invalid-cursor`)
  - `PATCH /v1/events/{eventId}` et `PATCH /v2/events/{eventId}` avec `If-Match: *` ou `If-Match:` vide → `412` / `428`
  - `POST /v1/orders` avec un `eventId` UUID inexistant → `422` (`event-not-available`)
- **Analyse :** **faux positifs connus** (règles métier non exprimables dans un schéma JSON/OpenAPI statique) :
  - un curseur de pagination doit avoir été émis par le serveur ;
  - `If-Match` doit correspondre à l'ETag courant (sinon `412`) et son absence déclenche `428 Precondition Required` (RFC 6585), alors que Schemathesis attend `400`/`422` par défaut (`missing_required_header`) ;
  - une commande ne peut cibler qu'un événement existant et publié.
- **Décision — Vérifications désactivées avec justification :** `--exclude-checks positive_data_acceptance,missing_required_header`.

### 5. `ST302` — Ressource créée en v1 puis supprimée en v2 (phase `Stateful`)
- **Échec observé :** le test stateful enchaînait `POST /v1/events` → `DELETE /v2/events/{id}` (`204`) → `GET /v1/events/{id}` (`404`) et signalait la ressource comme « introuvable après création ».
- **Analyse :** **faux positif lié à la coexistence v1/v2**. Les routes `/v1/events` et `/v2/events` partagent volontairement la même table et les mêmes services (exigence de la séance 5 : une ressource créée en v1 est manipulable en v2 et inversement). Schemathesis ne déduit pas qu'un `DELETE /v2/events/{id}` supprime la ressource créée par `POST /v1/events`.
- **Décision — Vérification désactivée avec justification :** ajout de `ensure_resource_availability` dans `--exclude-checks`.

---

## Commande finale validée (utilisée en CI)

```bash
st run openapi.yaml --url http://localhost:3000 --max-examples 50 \
  --exclude-checks positive_data_acceptance,missing_required_header,ensure_resource_availability
```

**Résultat final :**
- **0 erreur 500**, **0 échec** sur **1 749 cas de test générés** (`Examples`, `Coverage`, `Fuzzing` et `Stateful` tous au vert, 15/15 opérations couvertes).
- Lint Spectral (`npx --yes @stoplight/spectral-cli@6 lint openapi.yaml --fail-severity=error`) : **0 erreur**.
- Scripts de non-régression (`node verif/run-all.mjs s03 s04 s05`) : **40/40**.
