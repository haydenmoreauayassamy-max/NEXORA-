NEXORIA AI — INSTALLATION ET CONFIGURATION RAILWAY

FICHIERS À PLACER À LA RACINE DU DÉPÔT
- NEXORIA_server_FINAL_IMAGES.js : serveur Node.js complet.
- package.json : dépendances et commande de démarrage.
- Le fichier HTML de l'interface NEXORIA.
- .env : variables locales uniquement (ne pas publier ce fichier).

INSTALLATION LOCALE
1. Installer Node.js version 18 ou supérieure.
2. Ouvrir un terminal dans le dossier du projet.
3. Exécuter : npm install
4. Créer un fichier .env à partir de .env.example.
5. Renseigner OPENROUTER_API_KEY dans .env.
6. Lancer : npm start
7. Ouvrir http://localhost:8080

CONFIGURATION RAILWAY
1. Connecter le dépôt GitHub à un nouveau service Railway.
2. Vérifier que le fichier package.json et le serveur sont à la racine.
3. Dans Variables, ajouter OPENROUTER_API_KEY avec la clé OpenRouter.
4. Ajouter APP_URL avec l'URL publique de l'application si nécessaire.
5. Railway détecte normalement la commande npm start depuis package.json.
6. Déployer puis vérifier l'URL /api/health.

ROUTES DISPONIBLES
- GET /api/health : état du serveur et détection de l'interface.
- GET /api/models : liste des modèles exposés par le serveur.
- POST /api/chat : envoi d'une conversation à OpenRouter.
- POST /api/images : génération d'image via l'API OpenRouter.

IMPORTANT
- Ne jamais mettre une vraie clé API dans le code HTML, dans GitHub ou dans un fichier TXT partagé.
- Configurer OPENROUTER_API_KEY dans les variables privées de Railway.
- Le serveur cherche un fichier HTML à la racine. Il privilégie index.html, puis les noms configurés dans NEXORIA_server_FINAL_IMAGES.js.
- Ce README et le package.json fournis ici sont des fichiers d'accompagnement reconstruits à partir du serveur disponible. Ils ne sont pas des copies récupérées du dépôt d'origine.
