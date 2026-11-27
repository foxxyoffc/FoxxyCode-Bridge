import crypto from "node:crypto";

let activeToken = null;

export function issueToken() {
  activeToken = crypto.randomBytes(32).toString("base64url");
  return activeToken;
}

export function isAuthorized(req) {
  if (!activeToken) return false;

  const header = req.headers.authorization || "";
  const supplied = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!supplied) return false;

  const expectedBuffer = Buffer.from(activeToken);
  const suppliedBuffer = Buffer.from(supplied);

  return expectedBuffer.length === suppliedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
}

export function revokeToken() {
  activeToken = null;
}
