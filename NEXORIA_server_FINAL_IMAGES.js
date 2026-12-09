/**
 * NEXORIA — serveur backend
 * Version reconstruite et améliorée
 *
 * Prérequis :
 *   Node.js 18+
 *   npm install
 *   npm start
 *
 * Variables d'environnement :
 *   OPENROUTER_API_KEY  (obligatoire pour /api/chat et /api/images)
 *   APP_URL             (facultatif, URL publique de l'application)
 *   PORT                (facultatif, défaut 3000)
 *   FRONTEND_FILE       (facultatif, fichier HTML d'accueil)
 *   CHAT_MODEL          (facultatif, modèle OpenRouter par défaut)
 *   IMAGE_MODEL         (facultatif, modèle image compatible OpenRouter)
 */

'use strict';

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const APP_URL = process.env.APP_URL || 'http://localhost:' + PORT;
const CHAT_MODEL = process.env.CHAT_MODEL || 'openrouter/auto';
const IMAGE_MODEL = process.env.IMAGE_MODEL || '';

app.disable('x-powered-by');
app.use(cors({
  origin: process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map(value => value.trim())
    : true,
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const ROOT_DIR = __dirname;
const FRONTEND_FILE = process.env.FRONTEND_FILE || 'index.html';
const FRONTEND_PATH = path.resolve(ROOT_DIR, FRONTEND_FILE);

const MODES = {
  general: {
    label: 'Assistant général',
    system: 'Tu es Nexoria, un assistant IA polyvalent. Réponds clairement, précisément et dans la langue de l’utilisateur.'
  },
  codex: {
    label: 'Codex',
    system: 'Tu es Nexoria Codex, un assistant spécialisé en programmation. Fournis du code fiable, explique les choix importants et signale les limites ou hypothèses.'
  },
  glow: {
    label: 'Glow',
    system: 'Tu es Nexoria Glow, un assistant créatif. Aide à concevoir des idées, textes, concepts et directions artistiques originaux.'
  },
  explore: {
    label: 'Explore',
    system: 'Tu es Nexoria Explore, un assistant de recherche. Distingue les faits vérifiés, les incertitudes et les hypothèses.'
  },
  work: {
    label: 'Work',
    system: 'Tu es Nexoria Work, un assistant orienté productivité. Organise les tâches et produis des résultats structurés et directement exploitables.'
  }
};

function sendError(res, status, message, extra) {
  return res.status(status).json({
    error: message,
    ...(extra && typeof extra === 'object' ? extra : {})
  });
}

function requireApiKey(res) {
  if (!OPENROUTER_API_KEY) {
    sendError(res, 503, 'OPENROUTER_API_KEY manquante dans les variables d’environnement.');
    return false;
  }
  return true;
}

function safeString(value, maxLength = 20000) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

async function openRouterRequest(endpoint, payload) {
  const response = await fetch('https://openrouter.ai/api/v1/' + endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + OPENROUTER_API_KEY,
      'Content-Type': 'application/json',
      'HTTP-Referer': APP_URL,
      'X-Title': 'NEXORIA'
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(120000)
  });

  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { raw };
  }

  if (!response.ok) {
    const message = data && data.error && data.error.message
      ? data.error.message
      : 'Erreur retournée par OpenRouter (' + response.status + ').';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

/* Vérification du serveur */
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'NEXORIA',
    timestamp: new Date().toISOString(),
    apiKeyConfigured: Boolean(OPENROUTER_API_KEY)
  });
});

/* Modes disponibles */
app.get('/api/modes', (req, res) => {
  res.json({
    modes: Object.entries(MODES).map(([id, mode]) => ({
      id,
      name: mode.label
    }))
  });
});

/* Modèles : liste indicative et sélectionnable par le frontend.
   Le modèle réellement utilisé est celui envoyé dans la requête /api/chat. */
app.get('/api/models', (req, res) => {
  res.json({
    provider: 'OpenRouter',
    default: CHAT_MODEL,
    models: [
      { id: 'openrouter/auto', name: 'Auto', free: false },
      { id: 'deepseek/deepseek-chat-v3-0324:free', name: 'DeepSeek Chat V3 (Free)', free: true },
      { id: 'qwen/qwen3-4b:free', name: 'Qwen3 4B (Free)', free: true },
      { id: 'google/gemma-3-4b-it:free', name: 'Gemma 3 4B (Free)', free: true },
      { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B (Free)', free: true }
    ],
    note: 'Disponibilité, limites et identifiants des modèles gratuits peuvent changer chez OpenRouter.'
  });
});

/* Conversation IA */
app.post('/api/chat', async (req, res) => {
  if (!requireApiKey(res)) return;

  const body = req.body || {};
  const prompt = safeString(body.message || body.prompt);
  const modeId = safeString(body.mode, 40).toLowerCase() || 'general';
  const model = safeString(body.model, 200) || CHAT_MODEL;
  const effort = safeString(body.effort, 40).toLowerCase();
  const history = Array.isArray(body.messages) ? body.messages : [];

  if (!prompt && history.length === 0) {
    return sendError(res, 400, 'Le message est vide.');
  }

  const mode = MODES[modeId] || MODES.general;
  const allowedHistory = history.slice(-30).filter(item =>
    item &&
    ['user', 'assistant'].includes(item.role) &&
    typeof item.content === 'string'
  ).map(item => ({
    role: item.role,
    content: item.content.slice(0, 20000)
  }));

  const messages = [
    { role: 'system', content: mode.system },
    ...allowedHistory
  ];

  if (prompt) messages.push({ role: 'user', content: prompt });

  const payload = {
    model,
    messages,
    stream: false
  };

  if (['low', 'medium', 'high'].includes(effort)) {
    payload.reasoning = { effort };
  }

  try {
    const data = await openRouterRequest('chat/completions', payload);
    const choice = data.choices && data.choices[0];
    const answer = choice && choice.message
      ? choice.message.content
      : null;

    if (answer === null || answer === undefined) {
      return sendError(res, 502, 'OpenRouter n’a retourné aucune réponse exploitable.', {
        providerResponse: data
      });
    }

    return res.json({
      success: true,
      model: data.model || model,
      answer,
      content: answer,
      usage: data.usage || null,
      finishReason: choice.finish_reason || null
    });
  } catch (error) {
    console.error('[NEXORIA /api/chat]', error.message);
    return sendError(res, error.status || 502, error.message || 'Échec de la génération IA.');
  }
});

/* Génération d’image — nécessite un modèle image compatible OpenRouter.
   Le résultat brut est renvoyé pour permettre au frontend de traiter les formats supportés. */
app.post('/api/images', async (req, res) => {
  if (!requireApiKey(res)) return;

  const prompt = safeString(req.body && (req.body.prompt || req.body.message), 8000);
  const model = safeString(req.body && req.body.model, 200) || IMAGE_MODEL;

  if (!prompt) return sendError(res, 400, 'La description de l’image est vide.');
  if (!model) {
    return sendError(res, 400, 'Aucun IMAGE_MODEL configuré. Choisis un modèle de génération d’image compatible OpenRouter.');
  }

  try {
    const data = await openRouterRequest('chat/completions', {
      model,
      messages: [{ role: 'user', content: prompt }],
      modalities: ['image', 'text'],
      stream: false
    });

    const message = data.choices && data.choices[0] && data.choices[0].message;
    if (!message) return sendError(res, 502, 'Le modèle image n’a retourné aucun résultat.');

    return res.json({
      success: true,
      model: data.model || model,
      answer: message.content || '',
      images: message.images || [],
      usage: data.usage || null
    });
  } catch (error) {
    console.error('[NEXORIA /api/images]', error.message);
    return sendError(res, error.status || 502, error.message || 'Échec de la génération d’image.');
  }
});

/* Fichiers statiques : ne jamais exposer les fichiers de configuration ou secrets. */
const BLOCKED_FILES = new Set([
  '.env',
  '.env.example',
  'package.json',
  'package-lock.json',
  'NEXORIA_server_FINAL_IMAGES.js'
]);

app.use((req, res, next) => {
  const requested = decodeURIComponent(req.path || '/');
  const base = path.basename(requested);
  if (BLOCKED_FILES.has(base) || base.startsWith('.')) {
    return res.sendStatus(404);
  }
  next();
});

app.use(express.static(ROOT_DIR, {
  index: false,
  dotfiles: 'deny',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

/* Page d’accueil : sert le fichier configuré s’il existe. */
app.get('/', (req, res) => {
  if (fs.existsSync(FRONTEND_PATH) && fs.statSync(FRONTEND_PATH).isFile()) {
    return res.sendFile(FRONTEND_PATH);
  }
  return res.status(200).send(
    '<!doctype html><html lang="fr"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>NEXORIA API</title><body style="font-family:system-ui;padding:2rem">' +
    '<h1>NEXORIA API opérationnelle</h1><p>Place le fichier HTML du frontend à la racine du serveur.</p>' +
    '<p><a href="/api/health">Vérifier l’état de l’API</a></p></body></html>'
  );
});

/* Gestion des routes inconnues et erreurs JSON */
app.use((req, res) => sendError(res, 404, 'Route introuvable.'));

app.use((err, req, res, next) => {
  console.error('[NEXORIA]', err.message);
  if (res.headersSent) return next(err);
  if (err instanceof SyntaxError && 'body' in err) {
    return sendError(res, 400, 'Corps JSON invalide.');
  }
  return sendError(res, 500, 'Erreur interne du serveur.');
});

app.listen(PORT, () => {
  console.log('NEXORIA démarré sur le port ' + PORT);
  console.log('Clé OpenRouter : ' + (OPENROUTER_API_KEY ? 'configurée' : 'absente'));
});
