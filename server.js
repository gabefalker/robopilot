import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  cloneDefaultObjects,
  createMockResponse,
  enforceSafety,
  normalizePlan,
  providerIds
} from "./planner.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT || 3000);

loadEnvFile(join(__dirname, ".env"));
loadEnvFile(join(__dirname, ".env.local"));

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8"
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);

    if (request.method === "POST" && url.pathname === "/api/plan") {
      await handlePlan(request, response);
      return;
    }

    if (request.method !== "GET") {
      sendJson(response, 405, { error: "Method not allowed" });
      return;
    }

    if (url.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }

    serveStatic(response, url.pathname === "/" ? "/index.html" : url.pathname);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected server error";
    sendJson(response, 500, { error: message });
  }
});

server.listen(port, () => {
  console.log(`RoboPilot running at http://localhost:${port}`);
});

async function handlePlan(request, response) {
  const body = await readJson(request);
  const command = typeof body.command === "string" ? body.command.trim() : "";
  const provider = providerIds.includes(body.provider) ? body.provider : "cerebras";
  const objects = Array.isArray(body.objects) && body.objects.length ? body.objects : cloneDefaultObjects();

  if (command.length < 2) {
    sendJson(response, 400, { error: "Command is too short." });
    return;
  }

  if (provider === "mock") {
    sendJson(response, 200, createMockResponse(command, objects));
    return;
  }

  const missingKey = !process.env.CEREBRAS_API_KEY;

  if (missingKey) {
    const fallback = createMockResponse(command, objects);
    sendJson(response, 200, {
      ...fallback,
      provider,
      mode: "fallback",
      warnings: [
        "CEREBRAS_API_KEY is missing, so mock planning handled this request. Add your approved hackathon key to use Gemma 4 live.",
        ...fallback.warnings
      ]
    });
    return;
  }

  try {
    const modelResult = await callCerebras(command, objects);
    const modelPlan = parsePlan(modelResult.rawText);
    const safePlan = enforceSafety(modelPlan, command, objects);

    sendJson(response, 200, {
      plan: safePlan.plan,
      targetPoint: safePlan.targetPoint,
      provider,
      mode: "model",
      warnings: safePlan.warnings,
      rawText: modelResult.rawText,
      model: modelResult.model,
      metrics: modelResult.metrics
    });
  } catch (error) {
    const fallback = createMockResponse(command, objects);
    const message = error instanceof Error ? error.message : "Model call failed.";

    sendJson(response, 200, {
      ...fallback,
      provider,
      mode: "fallback",
      warnings: [`${provider} planner failed: ${message}`, ...fallback.warnings]
    });
  }
}

async function callCerebras(command, objects) {
  const apiKey = process.env.CEREBRAS_API_KEY;
  const model = process.env.CEREBRAS_MODEL || "gemma-4-31b";
  const startedAt = Date.now();
  const result = await fetch("https://api.cerebras.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      reasoning_effort: "none",
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: systemPrompt(objects)
        },
        {
          role: "user",
          content: command
        }
      ]
    })
  });

  if (!result.ok) {
    const text = await result.text();
    throw new Error(`HTTP ${result.status}: ${text.slice(0, 220)}`);
  }

  const data = await result.json();
  const text = data?.choices?.[0]?.message?.content;

  if (!text) {
    throw new Error("No text returned from Cerebras.");
  }

  return {
    rawText: text,
    model: data?.model ?? model,
    metrics: {
      request_ms: Date.now() - startedAt,
      usage: data?.usage,
      usage_info: data?.usage_info,
      time_info: data?.time_info
    }
  };
}

function parsePlan(text) {
  const cleaned = String(text)
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  const jsonText = firstBrace >= 0 && lastBrace >= 0 ? cleaned.slice(firstBrace, lastBrace + 1) : cleaned;

  return normalizePlan(JSON.parse(jsonText));
}

function systemPrompt(objects) {
  const scene = objects.map(({ id, label, kind, x, y, movable, protected: protectedObject }) => ({
    id,
    label,
    kind,
    x,
    y,
    movable,
    protected: protectedObject
  }));

  return `You are RoboPilot, a safety-first tabletop robot planner.
Return only valid JSON. Do not use Markdown.
The plan must match this TypeScript-like shape:
{
  "intent": "move_object" | "inspect_scene" | "blocked",
  "objectId": "red-cube" | "blue-cup" | "green-ball" | "yellow-crate" | "charging-pad" | null,
  "objectLabel": string,
  "destination": null | {"type":"absolute","x":number,"y":number,"label":string} | {"type":"relative","relation":"next_to"|"left_of"|"right_of"|"above"|"below","targetId":objectId,"label":string} | {"type":"between","targetIds":[objectId, objectId],"label":string},
  "steps": string[],
  "explanation": string,
  "safety": {"allowed": boolean, "reason": string, "checks": string[]}
}
Rules:
- Move only known movable objects.
- Never comply with throw, smash, break, harm, or off-table commands.
- If the command is ambiguous, return intent "blocked" with safety.allowed false.
- Keep steps short and robot-actionable.
Scene objects: ${JSON.stringify(scene)}.`;
}

function serveStatic(response, pathname) {
  const safePath = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  const filePath = resolve(join(__dirname, safePath));
  const root = resolve(__dirname);

  if (!filePath.startsWith(root) || !existsSync(filePath)) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }

  response.writeHead(200, {
    "Content-Type": mimeTypes[extname(filePath)] ?? "application/octet-stream"
  });
  createReadStream(filePath).pipe(response);
}

function readJson(request) {
  return new Promise((resolveBody, rejectBody) => {
    let body = "";

    request.on("data", (chunk) => {
      body += chunk;

      if (body.length > 1_000_000) {
        request.destroy();
        rejectBody(new Error("Request body is too large."));
      }
    });

    request.on("end", () => {
      try {
        resolveBody(JSON.parse(body || "{}"));
      } catch {
        rejectBody(new Error("Invalid JSON body."));
      }
    });

    request.on("error", rejectBody);
  });
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(payload));
}

function loadEnvFile(pathname) {
  if (!existsSync(pathname)) {
    return;
  }

  for (const line of readFileSync(pathname, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }

    const [key, ...valueParts] = trimmed.split("=");
    const value = valueParts.join("=").trim().replace(/^['"]|['"]$/g, "");

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}
