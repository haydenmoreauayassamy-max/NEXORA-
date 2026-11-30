'use strict';

/*
 * NEXORIA AI — serveur Node.js natif / OpenRouter
 * Requis : Node.js 18.18+ (Node 20+ recommandé)
 * Railway : OPENROUTER_API_KEY et PORT (PORT est fourni automatiquement)
 * Facultatif : FRONTEND_ORIGIN, PUBLIC_APP_URL, FRONTEND_FILE,
 *              OPENROUTER_BASE_URL (tests uniquement), MAX_REQUESTS_PER_DAY
 * Aucune dépendance npm n'est nécessaire.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// Charge .env en local si présent. Sur Railway, utilise plutôt les variables du projet.
try {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
} catch { /* .env facultatif */ }

const PORT = Number(process.env.PORT || 3000);
const API_KEY = String(process.env.OPENROUTER_API_KEY || '').trim();
const OPENROUTER_BASE = String(process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').trim().replace(/\/+$/, '');
const FRONTEND_FILE = String(process.env.FRONTEND_FILE || '').trim();
const PUBLIC_APP_URL = String(process.env.PUBLIC_APP_URL || '').trim();
const FRONTEND_ORIGINS = String(process.env.FRONTEND_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);
const MAX_PER_MINUTE = 18;
const requestedDailyLimit = Number(process.env.MAX_REQUESTS_PER_DAY || 45);
const MAX_PER_DAY = Number.isFinite(requestedDailyLimit) ? Math.max(1, requestedDailyLimit) : 45;
const BODY_LIMIT = 18 * 1024 * 1024;

const MODEL_IDS = new Set([
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'baidu/ernie-5.5-flash-preview:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-26b-a4b-it:free',
  'inclusionai/ling-3.2-flash:free',
  'particle-ai/particle-1:free',
  'recursive/flint-v1.0:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'liquid/lfm-3-1.7b:free',
  'nvidia/nemotron-3.5-lightning:free'
]);

const MODE_DEFAULTS = {
  general: 'nvidia/nemotron-3-ultra-550b-a55b:free',
  codex: 'particle-ai/particle-1:free',
  work: 'baidu/ernie-5.5-flash-preview:free',
  glow: 'google/gemma-4-26b-a4b-it:free',
  explore: 'nvidia/nemotron-3-ultra-550b-a55b:free'
};

const MODEL_ALIASES = {
  auto: 'openrouter/free',
  fast: 'nvidia/nemotron-3.5-lightning:free',
  reasoning: 'nvidia/nemotron-3-ultra-550b-a55b:free',
  code: 'particle-ai/particle-1:free'
};

const IMAGE_MODELS = new Set([
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-26b-a4b-it:free',
  'inclusionai/ling-3.2-flash:free',
  'particle-ai/particle-1:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'
]);
const MODEL_LABELS = {
  'nvidia/nemotron-3-ultra-550b-a55b:free': 'Nemotron 3 Ultra',
  'baidu/ernie-5.5-flash-preview:free': 'ERNIE 5.5 Flash Preview',
  'nvidia/nemotron-3.5-super-vl:free': 'Nemotron 3.5 Super VL',
  'google/gemma-4-26b-a4b-it:free': 'Gemma 4 26B A4B',
  'inclusionai/ling-3.2-flash:free': 'Ling 3.2 Flash',
  'particle-ai/particle-1:free': 'Particle-1',
  'recursive/flint-v1.0:free': 'Flint',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': 'Nemotron 3 Nano Omni',
  'liquid/lfm-3-1.7b:free': 'LFM3-1.7B',
  'nvidia/nemotron-3.5-lightning:free': 'Nemotron 3.5 Lightning',
  'openrouter/free': 'Routeur de modèles gratuits OpenRouter'
};

const minuteRequests = [];
const dailyRequests = [];
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (origin && FRONTEND_ORIGINS.length && !FRONTEND_ORIGINS.includes(origin)) return null;
  return {
    ...(origin ? { 'Access-Control-Allow-Origin': FRONTEND_ORIGINS.length ? origin : '*' } : {}),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin'
  };
}

function cleanText(value, max = 30000) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function enforceFreeLimits(res) {
  const now = Date.now();
  while (minuteRequests.length && now - minuteRequests[0] > MINUTE) minuteRequests.shift();
  while (dailyRequests.length && now - dailyRequests[0] > DAY) dailyRequests.shift();
  if (minuteRequests.length >= MAX_PER_MINUTE) {
    sendJson(res, 429, { error: 'Limite de requêtes atteinte. Attends une minute avant de réessayer.' }, { 'Retry-After': '60' });
    return false;
  }
  if (dailyRequests.length >= MAX_PER_DAY) {
    sendJson(res, 429, { error: 'Quota quotidien local atteint. Réessaie demain.' }, { 'Retry-After': '3600' });
    return false;
  }
  minuteRequests.push(now);
  dailyRequests.push(now);
  return true;
}

function chooseModel(requested, mode) {
  let model = cleanText(requested, 180).trim();
  if (!model || model === 'auto') model = MODE_DEFAULTS[mode] || MODE_DEFAULTS.general;
  if (MODEL_ALIASES[model]) model = MODEL_ALIASES[model];
  if (model === 'openrouter/free') return model;
  return MODEL_IDS.has(model) ? model : null;
}

function normalizeMessages(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(-40).map(item => {
    if (!item || !['user', 'assistant'].includes(item.role)) return null;
    const content = cleanText(item.content, 30000);
    if (!content.trim()) return null;
    return { role: item.role, content };
  }).filter(Boolean);
}

function addImageAttachments(messages, attachments) {
  if (!Array.isArray(attachments) || !attachments.length || !messages.length) return messages;
  const lastUserIndex = messages.map(m => m.role).lastIndexOf('user');
  if (lastUserIndex < 0) return messages;
  const parts = [{ type: 'text', text: messages[lastUserIndex].content }];
  let totalBytes = 0;
  for (const attachment of attachments.slice(0, 5)) {
    const images = Array.isArray(attachment?.images) ? attachment.images.slice(0, 3) : [];
    for (const image of images) {
      if (typeof image !== 'string' || !/^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(image)) continue;
      totalBytes += Math.ceil(image.length * 0.75);
      if (totalBytes > 10 * 1024 * 1024) throw new Error('Les images jointes dépassent la limite de 10 Mo par message.');
      parts.push({ type: 'image_url', image_url: { url: image } });
    }
  }
  if (parts.length > 1) messages[lastUserIndex] = { role: 'user', content: parts };
  return messages;
}

function buildSystemMessage(body) {
  const supplied = cleanText(body.system, 18000).trim();
  const logic = body.logic && typeof body.logic === 'object' ? body.logic : null;
  const logicText = logic ? '\n\nContexte de traitement : ' + JSON.stringify({
    intent: cleanText(logic.intent, 80),
    plan: Array.isArray(logic.plan) ? logic.plan.slice(0, 8).map(x => cleanText(x, 300)) : [],
    hints: Array.isArray(logic.hints) ? logic.hints.slice(0, 8).map(x => cleanText(x, 200)) : [],
    level: Number.isInteger(logic.level) ? Math.max(0, Math.min(3, logic.level)) : 1
  }) : '';
  const base = supplied || 'Tu es NEXORIA, un assistant IA précis. Réponds dans la langue de la demande. N’invente pas de faits, de recherches ou d’actions. Donne la réponse utile sans exposer de raisonnement interne privé.';
  return base + logicText;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) {
      const error = new Error('Requête trop volumineuse. Réduis la taille des fichiers joints.');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch {
    const error = new Error('Corps JSON invalide.');
    error.status = 400;
    throw error;
  }
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return ({
    '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8'
  })[ext] || 'application/octet-stream';
}

function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return false; }
  const root = path.resolve(__dirname);
  let relative = decoded.replace(/^\/+/, '');
  if (decoded === '/') {
    const candidates = FRONTEND_FILE ? [FRONTEND_FILE] : ['index.html', 'NEXORIA_AUDIT_CORRIGE.html', 'NEXORIA_LOGOS_TUILE_COULEUR_MODE.html', 'NEXORA_AI_affiches_OPTIMISE.html'];
    relative = candidates.find(name => { const candidate = path.resolve(root, name); return candidate.startsWith(root + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile(); }) || '';
    if (!relative) return false;
  }
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) return false;
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return false;
  res.writeHead(200, {
    'Content-Type': contentType(target),
    'Cache-Control': /\.(html?|js|css)$/.test(target) ? 'no-cache' : 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(target).pipe(res);
  return true;
}

async function handleChat(req, res) {
  if (!enforceFreeLimits(res)) return;
  if (!API_KEY) return sendJson(res, 503, { error: 'OPENROUTER_API_KEY est manquante dans les variables du serveur.' });

  let body;
  try { body = await readJson(req); }
  catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
  body = body && typeof body === 'object' ? body : {};

  const mode = ['general', 'codex', 'work', 'glow', 'explore'].includes(body.mode) ? body.mode : 'general';
  const requestedModel = chooseModel(body.model, mode);
  if (!requestedModel) return sendJson(res, 400, { error: 'Modèle inconnu ou non autorisé. Choisis un modèle gratuit dans le sélecteur NEXORIA.' });
  if (body.web || body.deep) {
    return sendJson(res, 403, { error: 'La recherche web externe n’est pas activée : son fournisseur peut facturer chaque recherche, même avec un modèle gratuit.' });
  }

  let messages = normalizeMessages(body.messages);
  if (!messages.length && cleanText(body.message, 30000).trim()) {
    messages = [{ role: 'user', content: cleanText(body.message, 30000).trim() }];
  }
  if (!messages.length || !messages.some(m => m.role === 'user')) {
    return sendJson(res, 400, { error: 'Le message est vide ou invalide.' });
  }
  const hasImages = Array.isArray(body.attachments) && body.attachments.some(a => Array.isArray(a?.images) && a.images.some(img => typeof img === 'string' && /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(img)));
  let model = requestedModel;
  let modelSwitchedForImages = false;
  if (hasImages && !IMAGE_MODELS.has(model)) {
    model = 'nvidia/nemotron-3.5-super-vl:free';
    modelSwitchedForImages = true;
  }
  try { messages = addImageAttachments(messages, body.attachments); }
  catch (error) { return sendJson(res, 413, { error: error.message || 'Pièce jointe trop volumineuse.' }); }

  const effortMap = { bref: 'low', standard: 'medium', approfondi: 'high', maximal: 'high' };
  const effort = effortMap[cleanText(body.effort, 40)] || 'medium';
  const detail = Number.isInteger(body.detail_level) ? Math.max(0, Math.min(3, body.detail_level)) : 2;
  const payload = {
    model,
    messages: [{ role: 'system', content: buildSystemMessage(body) }, ...messages],
    max_tokens: [900, 1500, 2400, 3200][detail],
    temperature: mode === 'glow' ? 0.8 : 0.65,
    reasoning_effort: effort,
    stream: false
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('OpenRouter timeout')), 90000);
  res.on('close', () => { if (!res.writableEnded) controller.abort(new Error('Client disconnected')); });

  try {
    const headers = { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json', 'X-Title': 'NEXORIA AI' };
    if (PUBLIC_APP_URL) headers['HTTP-Referer'] = PUBLIC_APP_URL;
    const upstream = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal
    });
    let data = {};
    try { data = await upstream.json(); } catch { /* réponse fournisseur non JSON */ }

    if (!upstream.ok || data.error) {
      const code = Number(data?.error?.code || upstream.status || 502);
      let message = 'Le fournisseur IA ne peut pas répondre pour le moment.';
      if (code === 400) message = 'La requête ou le modèle choisi est refusé. Essaie un autre modèle gratuit.';
      else if (code === 401) message = 'La clé OpenRouter est invalide ou désactivée. Vérifie OPENROUTER_API_KEY sur Railway.';
      else if (code === 402) message = 'OpenRouter signale un solde ou une limite de compte insuffisante. Aucun achat automatique n’a été effectué.';
      else if (code === 403) message = 'OpenRouter a refusé la requête ou le modèle.';
      else if (code === 429) message = 'Limite OpenRouter atteinte. Attends le renouvellement du quota avant de réessayer.';
      else if (code === 502 || code === 503) message = 'Le modèle est temporairement indisponible. Réessaie plus tard ou sélectionne un autre modèle gratuit.';
      console.warn('[NEXORIA] OpenRouter error:', code);
      return sendJson(res, code >= 400 && code < 600 ? code : 502, { error: message });
    }

    const content = data?.choices?.[0]?.message?.content;
    const reply = typeof content === 'string' ? content.trim()
      : Array.isArray(content) ? content.filter(x => x && x.type === 'text').map(x => x.text || '').join('\n').trim() : '';
    if (!reply) return sendJson(res, 502, { error: 'Le modèle a répondu sans texte exploitable. Réessaie avec un autre modèle.' });
    const modelLabel = modelSwitchedForImages ? 'Nemotron 3.5 Super VL (adapté aux images)' : (MODEL_LABELS[model] || model);
    return sendJson(res, 200, { reply, model: data.model || model, model_label: modelLabel, model_switched_for_images: modelSwitchedForImages, usage: data.usage || null, id: data.id || null });
  } catch (error) {
    if (controller.signal.aborted && !res.writableEnded) {
      if (error?.message === 'Client disconnected') return;
      return sendJson(res, 504, { error: 'Le modèle met trop de temps à répondre. Réessaie.' });
    }
    console.error('[NEXORIA] API request failed:', error?.message || 'unknown error');
    return sendJson(res, 502, { error: 'Connexion au fournisseur IA impossible. Vérifie le réseau du serveur et réessaie.' });
  } finally {
    clearTimeout(timeout);
  }
}

const server = http.createServer(async (req, res) => {
  const cors = corsHeaders(req);
  if (!cors) return sendJson(res, 403, { error: 'Origine non autorisée.' });
  for (const [key, value] of Object.entries(cors)) res.setHeader(key, value);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'NEXORIA API', provider: 'OpenRouter', configured: Boolean(API_KEY), node: process.version });
  }
  if (req.method === 'POST' && pathname === '/api/chat') return handleChat(req, res);
  if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, pathname)) return;
  if (req.method === 'GET' && pathname === '/') {
    return sendJson(res, 200, { service: 'NEXORIA API', status: 'running', health: '/api/health', note: `Place le frontend dans ${FRONTEND_FILE} ou définis FRONTEND_FILE.` });
  }
  return sendJson(res, 404, { error: 'Route introuvable.' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[NEXORIA] Serveur prêt sur le port ${PORT}`);
  console.log(`[NEXORIA] OpenRouter : ${API_KEY ? 'clé détectée' : 'clé manquante'}`);
});
