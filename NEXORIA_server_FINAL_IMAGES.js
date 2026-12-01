const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 8080;
const ROOT = __dirname;

app.use(cors());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

function findFrontend() {
  const preferred = [
    process.env.FRONTEND_FILE,
    "index.html",
    "NEXORIA_AI_affiches_OPTIMISE.html",
    "NEXORIA_AI_MODELES_GRATUITS_EFFORT.html",
    "NEXORIA_LOGOS_CONTOUR_NOIR_COULEURS_GARDEES.html",
    "NEXORIA_AUDIT_CORRIGE.html"
  ].filter(Boolean);

  for (const name of preferred) {
    const file = path.join(ROOT, name);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }

  const htmlFiles = fs.readdirSync(ROOT)
    .filter(name => name.toLowerCase().endsWith(".html"))
    .map(name => path.join(ROOT, name));

  return htmlFiles[0] || null;
}

function frontendName() {
  const file = findFrontend();
  return file ? path.basename(file) : null;
}

app.get("/api/health", (req, res) => {
  const frontend = findFrontend();
  res.json({
    ok: true,
    service: "NEXORIA AI",
    status: "running",
    configured: Boolean(process.env.OPENROUTER_API_KEY),
    frontend: frontend ? path.basename(frontend) : null,
    frontendExists: Boolean(frontend)
  });
});

app.get("/api/models", (req, res) => {
  res.json({
    models: [
      "nvidia/nemotron-3-ultra:free",
      "baidu/ernie-5.5-flash-preview-20261110:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "nvidia/nemotron-3.5-lightning:free",
      "particle-ai/particle-1:free",
      "recursive/flint-v1.0-20261021:free",
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning-20260428:free",
      "inclusionai/ling-3.2-flash-20261113:free",
      "liquid/lfm3-1.7b:free",
      "google/gemma-4-26b-a4b:free",
      "google/gemma-4-31b:free"
    ]
  });
});

function normalizeModel(model) {
  if (!model || typeof model !== "string") return "openrouter/free";
  const aliases = {
    "openrouter/free": "openrouter/free",
    "nvidia/nemotron-3-ultra": "nvidia/nemotron-3-ultra:free",
    "particle-ai/particle-1": "particle-ai/particle-1:free",
    "google/gemma-4-26b-a4b": "google/gemma-4-26b-a4b:free",
    "google/gemma-4-31b": "google/gemma-4-31b:free",
    "recursive/flint-v1.0-20261021": "recursive/flint-v1.0-20261021:free",
    "liquid/lfm3-1.7b": "liquid/lfm3-1.7b:free"
  };
  return aliases[model] || model;
}

function cleanMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(m => m && typeof m === "object")
    .map(m => ({
      role: ["system", "user", "assistant"].includes(m.role) ? m.role : "user",
      content: typeof m.content === "string" ? m.content : String(m.content ?? "")
    }))
    .filter(m => m.content.trim());
}

app.post("/api/chat", async (req, res) => {
  try {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        error: "OPENROUTER_API_KEY manquante sur Railway."
      });
    }

    const messages = cleanMessages(req.body?.messages);
    if (!messages.length) {
      return res.status(400).json({ error: "Aucun message à envoyer." });
    }

    const model = normalizeModel(req.body?.model);
    const effort = req.body?.reasoning_effort || req.body?.effort || "medium";

    const payload = {
      model,
      messages,
      temperature: typeof req.body?.temperature === "number" ? req.body.temperature : 0.7,
      max_tokens: Math.min(Number(req.body?.max_tokens) || 4096, 8192)
    };

    if (["low", "medium", "high"].includes(effort)) {
      payload.reasoning = { effort };
    }

    const headers = {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.APP_URL || `http://localhost:${PORT}`,
      "X-Title": "NEXORIA AI"
    };

    let response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });

    if ((response.status === 400 || response.status === 422) && payload.reasoning) {
      delete payload.reasoning;
      response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      });
    }

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data?.error?.message || "Erreur OpenRouter.",
        details: data?.error || data
      });
    }

    const message = data?.choices?.[0]?.message;
    const reply = typeof message?.content === "string" ? message.content : "";
    return res.json({
      ok: true,
      model: data?.model || model,
      reply,
      content: reply,
      output_text: reply,
      message,
      usage: data?.usage || null
    });
  } catch (error) {
    console.error("NEXORIA /api/chat:", error);
    return res.status(500).json({
      error: "Erreur serveur NEXORIA.",
      details: error.message
    });
  }
});

// Génération d'images via OpenRouter Image API.
app.post("/api/images", async (req, res) => {
  try {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return res.status(503).json({ error: "OPENROUTER_API_KEY manquante sur Railway." });
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) return res.status(400).json({ error: "Le prompt d'image est vide." });
    if (prompt.length > 4000) return res.status(400).json({ error: "Prompt trop long (4000 caractères maximum)." });

    const allowedRatios = new Set(["1:1", "16:9", "9:16", "4:3", "3:4"]);
    const aspect_ratio = allowedRatios.has(req.body?.aspect_ratio) ? req.body.aspect_ratio : "1:1";
    const allowedModels = new Set([
      "google/gemini-3.1-flash-image",
      "openai/gpt-image-2.6-flare"
    ]);
    const requestedModel = typeof req.body?.model === "string" ? req.body.model.trim() : "";
    const configuredModel = process.env.IMAGE_MODEL || "google/gemini-3.1-flash-image";
    const model = allowedModels.has(requestedModel) ? requestedModel : (allowedModels.has(configuredModel) ? configuredModel : "google/gemini-3.1-flash-image");

    const payload = { model, prompt, aspect_ratio };
    const response = await fetch("https://openrouter.ai/api/v1/images", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": process.env.APP_URL || `http://localhost:${PORT}`,
        "X-Title": "NEXORIA AI"
      },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return res.status(response.status).json({
        error: data?.error?.message || "Erreur OpenRouter Image API.",
        details: data?.error || data
      });
    }

    const item = data?.data?.[0];
    if (!item) return res.status(502).json({ error: "OpenRouter n'a renvoyé aucune image." });
    if (item.b64_json) {
      const mediaType = item.media_type || "image/png";
      return res.json({
        ok: true,
        image: `data:${mediaType};base64,${item.b64_json}`,
        media_type: mediaType,
        model: data?.model || model,
        cost: data?.usage?.cost ?? null
      });
    }
    if (item.url) {
      return res.json({
        ok: true,
        image: item.url,
        media_type: item.media_type || "image/png",
        model: data?.model || model,
        cost: data?.usage?.cost ?? null
      });
    }
    return res.status(502).json({ error: "Réponse image sans données exploitables." });
  } catch (error) {
    console.error("NEXORIA /api/images:", error);
    return res.status(500).json({ error: "Erreur serveur lors de la génération d'image.", details: error.message });
  }
});

// Protège les fichiers internes du serveur et les secrets.
const protectedFiles = new Set([
  "/server.js",
  "/package.json",
  "/package-lock.json",
  "/npm-shrinkwrap.json",
  "/.env",
  "/.gitignore"
]);

app.use((req, res, next) => {
  if (protectedFiles.has(req.path)) {
    return res.status(404).end();
  }
  next();
});

// Sert les fichiers statiques disponibles à la racine.
app.use(express.static(ROOT, {
  index: false,
  dotfiles: "ignore"
}));

// Fallback compatible Express 4 ET Express 5.
// Pas de route wildcard "*", donc pas de problème path-to-regexp.
app.use((req, res, next) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "Route API introuvable." });
  }

  const frontend = findFrontend();
  if (!frontend) {
    return res.status(404).send(
      "NEXORIA AI fonctionne, mais aucun fichier HTML n'a été trouvé à la racine du projet."
    );
  }

  res.sendFile(frontend);
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`NEXORIA AI server running on port ${PORT}`);
  console.log(`Frontend détecté: ${frontendName() || "aucun"}`);
});
