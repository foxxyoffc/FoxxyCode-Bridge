import http from "node:http";
import {
  isAuthorized,
  revokeToken
} from "./auth.js";
import { resolveModelSelection } from "./opencode/model-selector.js";

function sendJson(res, status, data) {
  if (res.headersSent) return;

  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });

  res.end(JSON.stringify(data));
}

async function readJson(req, maxBytes = 1024 * 1024) {
  let body = "";
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > maxBytes) {
      throw new Error("REQUEST_TOO_LARGE");
    }

    body += chunk.toString("utf8");
  }

  if (!body) return {};

  try {
    return JSON.parse(body);
  } catch {
    throw new Error("INVALID_JSON");
  }
}


function validateAttachments(files) {
  if (files == null) return [];
  if (!Array.isArray(files)) throw new Error("INVALID_ATTACHMENT_LIST");
  if (files.length > 10) throw new Error("ATTACHMENT_COUNT_EXCEEDED");

  const maxTotalBytes = 24 * 1024 * 1024;
  let totalBytes = 0;

  return files.map((file) => {
    if (!file || typeof file !== "object") {
      throw new Error("INVALID_ATTACHMENT");
    }

    const data = file.data;
    const mime = typeof file.mime === "string" ? file.mime.trim() : "";

    if (
      typeof data !== "string" ||
      !data.length ||
      data.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)
    ) {
      throw new Error("INVALID_ATTACHMENT_BASE64");
    }

    if (!mime || mime.length > 255 || /[\r\n]/.test(mime)) {
      throw new Error("INVALID_ATTACHMENT_MIME");
    }

    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.toString("base64") !== data) {
      throw new Error("INVALID_ATTACHMENT_BASE64");
    }

    totalBytes += bytes.length;
    if (totalBytes > maxTotalBytes) {
      throw new Error("ATTACHMENT_SIZE_EXCEEDED");
    }

    const result = {
      data,
      mime,
      source: { type: "inline" }
    };

    if (typeof file.name === "string" && file.name.trim()) {
      result.name = file.name.trim().slice(0, 255);
    }

    if (typeof file.description === "string" && file.description.trim()) {
      result.description = file.description.trim().slice(0, 1000);
    }

    return result;
  });
}

function getSessionID(pathname) {
  const match = pathname.match(/^\/session\/([^/]+)\/messages$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function sendError(res, error) {
  const message = error.message || "INTERNAL_ERROR";

  if (message === "REQUEST_TOO_LARGE") {
    return sendJson(res, 413, { error: message });
  }

  if (message === "INVALID_JSON") {
    return sendJson(res, 400, { error: message });
  }

  if (
    message.endsWith("_REQUIRED") ||
    message === "INVALID_PERMISSION_REPLY" ||
    message === "MODEL_SELECTION_REQUIRED" ||
    message === "MODEL_NOT_AVAILABLE" ||
    message === "MODEL_VARIANT_NOT_AVAILABLE" ||
    message === "NO_ACTIVE_MODEL" ||
    message.startsWith("INVALID_ATTACHMENT") ||
    message.startsWith("ATTACHMENT_")
  ) {
    return sendJson(res, 400, { error: message });
  }

  console.error("[FoxxyCode] API error:", message);
  return sendJson(res, 502, {
    error: "OPENCODE_REQUEST_FAILED",
    detail: message.slice(0, 1000)
  });
}

export function startBridgeServer(config, pairing, client, eventHub) {
  const server = http.createServer(async (req, res) => {
    let url;

    try {
      url = new URL(req.url, `http://${config.host}:${config.port}`);
    } catch {
      return sendJson(res, 400, { error: "INVALID_URL" });
    }

    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, {
        service: "FoxxyCode Bridge",
        status: "running",
        pairingRequired: true
      });
    }

    if (req.method === "POST" && url.pathname === "/pair/claim") {
      try {
        const body = await readJson(req, 8192);
        const result = pairing.claim(body.code);

        if (!result.ok) {
          return sendJson(res, 401, {
            paired: false,
            error: result.error
          });
        }

        return sendJson(res, 200, {
          paired: true,
          accessToken: result.token
        });
      } catch (error) {
        return sendError(res, error);
      }
    }

    if (!isAuthorized(req)) {
      return sendJson(res, 401, { error: "UNAUTHORIZED" });
    }

    if (req.method === "POST" && url.pathname === "/disconnect") {
      revokeToken();
      return sendJson(res, 200, { disconnected: true });
    }

    if (req.method === "GET" && url.pathname === "/status") {
      try {
        const health = await client.health();

        return sendJson(res, 200, {
          bridge: "running",
          openCode: health
        });
      } catch (error) {
        return sendJson(res, 502, {
          bridge: "running",
          openCode: "unavailable",
          error: error.message
        });
      }
    }

    if (req.method === "GET" && url.pathname === "/catalog") {
      try {
        const catalog = await client.getCatalog();
        return sendJson(res, 200, catalog);
      } catch (error) {
        return sendError(res, error);
      }
    }

    if (req.method === "POST" && url.pathname === "/session") {
      try {
        const body = await readJson(req);
        const catalog = await client.getCatalog();

        const selection = resolveModelSelection(catalog, {
          mode: body.mode,
          model: body.model,
          task: body.task,
          text: body.text
        });

        const session = await client.createSession(
          body.title,
          selection.model,
          "build"
        );

        return sendJson(res, 201, {
          session,
          selection
        });
      } catch (error) {
        return sendError(res, error);
      }
    }

    const modelMatch = url.pathname.match(/^\/session\/([^/]+)\/model$/);

    if (req.method === "POST" && modelMatch) {
      try {
        const body = await readJson(req);
        const sessionID = decodeURIComponent(modelMatch[1]);
        const catalog = await client.getCatalog();

        const selection = resolveModelSelection(catalog, {
          mode: body.mode,
          model: body.model,
          task: body.task,
          text: body.text
        });

        await client.switchModel(sessionID, selection.model);

        return sendJson(res, 200, { selection });
      } catch (error) {
        return sendError(res, error);
      }
    }

    if (req.method === "POST" && url.pathname === "/chat") {
      try {
        const body = await readJson(req, 36 * 1024 * 1024);
        const files = validateAttachments(body.files);

        if (
          !body.sessionID ||
          typeof body.text !== "string" ||
          (!body.text.trim() && files.length === 0)
        ) {
          return sendJson(res, 400, {
            error: "SESSION_ID_AND_TEXT_OR_FILES_REQUIRED"
          });
        }

        const promptText = body.text.trim() ||
          "Tolong analisis lampiran yang saya kirim.";

        const catalog = await client.getCatalog();

        const selection = resolveModelSelection(catalog, {
          mode: body.mode,
          model: body.model,
          task: body.task,
          text: promptText,
          files
        });

        await client.switchModel(body.sessionID, selection.model);

        const result = await client.sendPrompt(
          body.sessionID,
          promptText,
          files
        );

        return sendJson(res, 200, {
          result,
          selection,
          attachmentCount: files.length
        });
      } catch (error) {
        return sendError(res, error);
      }
    }

    if (req.method === "GET") {
      const sessionID = getSessionID(url.pathname);

      if (sessionID) {
        try {
          const messages = await client.getMessages(sessionID);
          return sendJson(res, 200, { messages });
        } catch (error) {
          return sendError(res, error);
        }
      }
    }

    if (req.method === "GET" && url.pathname === "/permissions") {
      try {
        const permissions = await client.getPermissions();
        return sendJson(res, 200, { permissions });
      } catch (error) {
        return sendError(res, error);
      }
    }

    const permissionMatch = url.pathname.match(
      /^\/permissions\/([^/]+)\/reply$/
    );

    if (req.method === "POST" && permissionMatch) {
      try {
        const body = await readJson(req);
        const requestID = decodeURIComponent(permissionMatch[1]);

        const result = await client.replyPermission(
          body.sessionID,
          requestID,
          body.reply
        );

        return sendJson(res, 200, { result });
      } catch (error) {
        return sendError(res, error);
      }
    }

    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive"
      });

      res.write(": FoxxyCode event stream connected\n\n");

      const unsubscribe = eventHub.subscribe(event => {
        if (res.destroyed || res.writableEnded) return;

        res.write(`event: opencode\ndata: ${JSON.stringify(event)}\n\n`);
      });

      const heartbeat = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.write(": keep-alive\n\n");
        }
      }, 20000);

      req.on("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
      });

      return;
    }

    return sendJson(res, 404, { error: "NOT_FOUND" });
  });

  server.listen(config.port, config.host, () => {
    console.log(
      `[FoxxyCode] Bridge listening on http://${config.host}:${config.port}`
    );
  });

  return server;
}
