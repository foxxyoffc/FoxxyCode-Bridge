import crypto from "node:crypto";
import { issueToken } from "./auth.js";

export function createPairingManager(config) {
  let code = generateCode();
  let expiresAt = Date.now() + config.pairingLifetimeMs;
  let attempts = 0;
  let consumed = false;

  function generateCode() {
    return String(crypto.randomInt(100000, 1000000));
  }

  function claim(input) {
    if (consumed) {
      return { ok: false, error: "PAIRING_ALREADY_USED" };
    }

    if (Date.now() > expiresAt) {
      return { ok: false, error: "PAIRING_EXPIRED" };
    }

    if (attempts >= config.maxPairingAttempts) {
      return { ok: false, error: "TOO_MANY_ATTEMPTS" };
    }

    attempts += 1;

    const supplied = String(input || "");
    const expectedBuffer = Buffer.from(code);
    const suppliedBuffer = Buffer.from(supplied);

    const matches =
      suppliedBuffer.length === expectedBuffer.length &&
      crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);

    if (!matches) {
      return { ok: false, error: "INVALID_PAIRING_CODE" };
    }

    consumed = true;

    return {
      ok: true,
      token: issueToken()
    };
  }

  return {
    claim,
    displayCode: code,
    getExpiresAt: () => expiresAt
  };
}
