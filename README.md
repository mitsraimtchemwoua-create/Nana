# NanaDrop Web

NanaDrop Web est une application de transfert de fichiers entre navigateurs, inspirée d’AirDrop. Un code de session apparie deux appareils, puis les fichiers transitent directement entre eux via WebRTC.

## Fonctionnalités

- Création ou jointure d’une session avec un code à 6 chiffres.
- Connexion WebRTC directe, chiffrée par DTLS, sans compte ni service cloud.
- Envoi de plusieurs fichiers avec progression.
- Réception dans un dossier choisi lorsque le navigateur le permet.
- Stockage temporaire OPFS ou téléchargement automatique en solution de repli.
- Prise en charge des fichiers vides et des transferts dans les deux sens.
- Aucune dépendance npm : le serveur utilise uniquement les modules Node.js.

## Lancer en local

```bash
cd web
npm start
```

Ouvrez ensuite `http://localhost:8080` sur les deux navigateurs si ils sont sur le même ordinateur, ou utilisez l’adresse LAN décrite ci-dessous.

## Utiliser sur deux appareils du même Wi-Fi

Sur l’appareil qui héberge le serveur :

```bash
cd web
HOST=0.0.0.0 PORT=8080 npm start
```

Ouvrez `http://<adresse-ip-de-cet-appareil>:8080` sur les deux appareils. Le serveur écoute sur `127.0.0.1` par défaut ; `HOST=0.0.0.0` est réservé à un réseau local de confiance.

1. Sur le premier appareil, cliquez sur **Créer** et notez le code affiché.
2. Sur le second, saisissez le code et cliquez sur **Rejoindre**.
3. Attendez que le badge indique **Connecté**.
4. Choisissez les fichiers puis cliquez sur **Envoyer**. L’autre appareil peut faire de même dans l’autre sens.
5. Pour enregistrer dans un dossier, utilisez **Choisir un dossier de réception** avant le transfert.

Seules les informations de signalisation WebRTC passent par le serveur Node. Les fichiers ne passent pas par lui. Les sessions sont stockées en mémoire et disparaissent au redémarrage du serveur.

## Tests

```bash
cd web
npm test
```

Les tests du serveur écoutent uniquement sur `127.0.0.1` avec un port éphémère.

## Limites

- Utilisez de préférence le même Wi-Fi ou un hotspot. Sans serveur TURN, les réseaux très restrictifs peuvent empêcher la connexion WebRTC.
- Certains navigateurs exigent HTTPS ou `localhost` pour certaines API de fichiers. Si nécessaire, servez le dossier avec un certificat local de développement.
- Sans dossier choisi, la réception utilise OPFS lorsqu’il est disponible, puis un téléchargement automatique ; les très gros fichiers peuvent être limités par la mémoire du navigateur en dernier recours.
- Le code de session ne remplace pas une authentification forte : restez sur un réseau de confiance.
- La page existante `remboursement-pro.html` n’est pas modifiée.
