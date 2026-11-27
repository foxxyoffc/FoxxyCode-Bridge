import { discoverOpenCodeUrl } from "../config.js";

function isConnectionError(error) {
  const code = error?.cause?.code || "";

  return (
    error instanceof TypeError ||
    [
      "ECONNREFUSED",
      "ECONNRESET",
      "ECONNABORTED",
      "ETIMEDOUT",
      "EHOSTUNREACH",
      "ENETUNREACH"
    ].includes(code) ||
    /fetch failed|network error|socket hang up/i.test(
      error?.message || ""
    )
  );
}

export class OpenCodeClient {
  constructor(config) {
    this.config = config;
    this.baseUrl = config.openCodeUrl.replace(/\/+$/, "");
    this.discoveryPromise = null;

    const credentials = Buffer.from(
      `${config.openCodeUsername}:${config.openCodePassword}`
    ).toString("base64");

    this.headers = {
      Authorization: `Basic ${credentials}`,
      Accept: "application/json"
    };
  }

  async refreshServiceUrl() {
    if (!this.discoveryPromise) {
      this.discoveryPromise = (async () => {
        const detected = await discoverOpenCodeUrl();

        if (detected !== this.baseUrl) {
          console.log(
            `[FoxxyCode] Alamat OpenCode berubah: ${detected}`
          );
        }

        this.baseUrl = detected;
        this.config.openCodeUrl = detected;

        return detected;
      })();
    }

    try {
      return await this.discoveryPromise;
    } finally {
      this.discoveryPromise = null;
    }
  }

  async fetchWithReconnect(path, options = {}) {
    const signal = options.signal || AbortSignal.timeout(30000);

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fetch(`${this.baseUrl}${path}`, {
          ...options,
          signal
        });
      } catch (error) {
        if (
          attempt > 0 ||
          signal.aborted ||
          !isConnectionError(error)
        ) {
          throw error;
        }

        console.log(
          "[FoxxyCode] Koneksi OpenCode terputus. Mendeteksi alamat terbaru..."
        );

        await this.refreshServiceUrl();
      }
    }

    throw new Error("OPENCODE_RECONNECT_FAILED");
  }

  async request(path, options = {}) {
    const response = await this.fetchWithReconnect(path, {
      ...options,
      headers: {
        ...this.headers,
        ...(options.headers || {})
      }
    });

    const text = await response.text();
    let data = null;

    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }

    if (!response.ok) {
      const detail =
        data?.error?.message ||
        data?.message ||
        data?.error ||
        `HTTP ${response.status}`;

      throw new Error(
        `OpenCode API: ${String(detail).slice(0, 1000)}`
      );
    }

    return data;
  }

  async health() {
    return this.request("/api/health", {
      signal: AbortSignal.timeout(8000)
    });
  }

  async getModels() {
    const result = await this.request("/api/model");
    return Array.isArray(result?.data) ? result.data : [];
  }

  async getProviders() {
    const result = await this.request("/api/provider");
    return Array.isArray(result?.data) ? result.data : [];
  }

  async getDefaultModel() {
    const result = await this.request("/api/model/default");
    return result?.data || null;
  }

  async getCatalog() {
    const [
      providerResponse,
      modelResponse,
      defaultResponse
    ] = await Promise.all([
      this.request("/api/provider"),
      this.request("/api/model"),
      this.request("/api/model/default")
    ]);

    const providers = providerResponse?.data;
    const models = modelResponse?.data;
    const defaultModel = defaultResponse?.data;

    if (!Array.isArray(providers)) {
      throw new Error("INVALID_PROVIDER_CATALOG");
    }

    if (!Array.isArray(models)) {
      throw new Error("INVALID_MODEL_CATALOG");
    }

    if (!defaultModel || typeof defaultModel.id !== "string") {
      throw new Error("INVALID_DEFAULT_MODEL");
    }

    return { providers, models, defaultModel };
  }

  async createSession(title, model, agent = "build") {
    const body = { agent };

    if (title) body.title = title;
    if (model) body.model = model;

    return this.request("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  }

  async switchModel(sessionID, model) {
    if (!sessionID) {
      throw new Error("SESSION_ID_REQUIRED");
    }

    if (!model?.id || !model?.providerID) {
      throw new Error("MODEL_SELECTION_REQUIRED");
    }

    const body = {
      model: {
        id: model.id,
        providerID: model.providerID
      }
    };

    if (model.variant) {
      body.model.variant = model.variant;
    }

    return this.request(
      `/api/session/${encodeURIComponent(sessionID)}/model`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }
    );
  }

  async sendPrompt(sessionID, text, files = []) {
    if (
      !sessionID ||
      (!text?.trim() &&
        (!Array.isArray(files) || files.length === 0))
    ) {
      throw new Error("SESSION_ID_AND_TEXT_OR_FILES_REQUIRED");
    }

    if (!Array.isArray(files)) {
      throw new Error("INVALID_ATTACHMENT_LIST");
    }

    return this.request(
      `/api/session/${encodeURIComponent(sessionID)}/prompt`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: text?.trim() ||
            "Tolong analisis lampiran yang saya kirim.",
          ...(files.length ? { files } : {})
        })
      }
    );
  }

  async getMessages(sessionID) {
    if (!sessionID) {
      throw new Error("SESSION_ID_REQUIRED");
    }

    return this.request(
      `/api/session/${encodeURIComponent(sessionID)}/message`
    );
  }

  async getPermissions() {
    return this.request("/api/permission/request");
  }

  async replyPermission(sessionID, requestID, reply) {
    const allowed = ["once", "always", "reject"];

    if (!allowed.includes(reply)) {
      throw new Error("INVALID_PERMISSION_REPLY");
    }

    if (!sessionID || !requestID) {
      throw new Error("SESSION_ID_AND_REQUEST_ID_REQUIRED");
    }

    return this.request(
      `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reply })
      }
    );
  }

  async openEventStream(signal) {
    return this.fetchWithReconnect("/api/event", {
      headers: {
        ...this.headers,
        Accept: "text/event-stream"
      },
      signal
    });
  }
}
