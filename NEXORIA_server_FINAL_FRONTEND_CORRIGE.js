const express = require("express");
const cors = require("cors");
const path = require("path");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 8080;
const ROOT = __dirname;

app.use(cors());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

// Servir automatiquement l'interface NEXORIA placée à la racine.
// Le fichier peut s'appeler index.html ou utiliser FRONTEND_FILE.
const frontendFile = process.env.FRONTEND_FILE || "index.html";
const frontendPath = path.join(ROOT, frontendFile);

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "NEXORIA AI",
    status: "running",
    configured: Boolean(process.env.OPENROUTER_API_KEY),
    frontend: frontendFile,
    frontendExists: require("fs").existsSync(frontendPath)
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

    // Les modèles qui supportent le raisonnement peuvent utiliser ce champ.
    if (["low", "medium", "high"].includes(effort)) {
      payload.reasoning = { effort };
    }

    let response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": process.env.APP_URL || `http://localhost:${PORT}`,
        "X-Title": "NEXORIA AI"
      },
      body: JSON.stringify(payload)
    });

    // Certains modèles gratuits refusent le paramètre reasoning.
    if ((response.status === 400 || response.status === 422) && payload.reasoning) {
      delete payload.reasoning;
      response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": process.env.APP_URL || `http://localhost:${PORT}`,
          "X-Title": "NEXORIA AI"
        },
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
    const content = message?.content ?? "";

    return res.json({
      ok: true,
      model: data?.model || model,
      content,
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

// API d'abord, puis interface.
// Toute route non-API sert index.html (ou FRONTEND_FILE).
app.get("/{*splat}", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();

  if (!require("fs").existsSync(frontendPath)) {
    return res.status(404).send(
      `NEXORIA AI fonctionne, mais ${frontendFile} est absent. ` +
      `Place ton fichier HTML à la racine du projet Railway.`
    );
  }

  res.sendFile(frontendPath);
});

app.use((req, res) => {
  res.status(404).json({ error: "Route introuvable." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`NEXORIA AI server running on port ${PORT}`);
  console.log(`Frontend: ${frontendFile}`);
});
