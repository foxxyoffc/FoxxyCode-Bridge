import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const port = Number(process.env.FOXXY_BRIDGE_PORT || 47831);

const serviceConfigPath = path.join(
  os.homedir(),
  ".config",
  "opencode",
  "service-android-termux.json"
);

function loadOpenCodePassword() {
  if (process.env.OPENCODE_PASSWORD) {
    return process.env.OPENCODE_PASSWORD;
  }

  try {
    const service = JSON.parse(
      fs.readFileSync(serviceConfigPath, "utf8")
    );

    return typeof service.password === "string"
      ? service.password
      : "";
  } catch {
    return "";
  }
}

function validateServiceUrl(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    throw new Error("INVALID_OPENCODE_SERVICE_URL");
  }

  if (
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    !url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("UNSAFE_OPENCODE_SERVICE_URL");
  }

  return url.origin;
}

export async function discoverOpenCodeUrl() {
  if (process.env.OPENCODE_URL) {
    return validateServiceUrl(process.env.OPENCODE_URL);
  }

  const { stdout } = await execFileAsync(
    "opencode2",
    ["service", "status"],
    { timeout: 10000, maxBuffer: 64 * 1024 }
  );

  const detected = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);

  if (!detected) {
    throw new Error("OPENCODE_SERVICE_URL_NOT_FOUND");
  }

  return validateServiceUrl(detected);
}

export const config = {
  host: "127.0.0.1",
  port,
  openCodeUrl: "",
  openCodeUsername: "opencode",
  openCodePassword: loadOpenCodePassword(),
  pairingLifetimeMs: 120000,
  maxPairingAttempts: 5
};
