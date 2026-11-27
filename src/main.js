import readline from "node:readline";
import { config, discoverOpenCodeUrl } from "./config.js";
import { OpenCodeClient } from "./opencode/client.js";
import {
  createEventHub,
  monitorOpenCodeEvents
} from "./opencode/events.js";
import { createPairingManager } from "./pairing.js";
import { startBridgeServer } from "./bridge.js";

function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    if (
      !process.stdin.isTTY ||
      typeof process.stdin.setRawMode !== "function"
    ) {
      reject(
        new Error("Jalankan Bridge langsung dari terminal interaktif Termux.")
      );
      return;
    }

    process.stdout.write(prompt);
    let value = "";

    const cleanup = () => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener("data", onData);
    };

    const onData = chunk => {
      for (const character of chunk.toString()) {
        if (character === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          reject(new Error("Input dibatalkan."));
          return;
        }

        if (character === "\r" || character === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(value);
          return;
        }

        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
          continue;
        }

        value += character;
      }
    };

    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

async function main() {
  console.log("[FoxxyCode] Mendeteksi alamat OpenCode 2...");

  config.openCodeUrl = await discoverOpenCodeUrl();

  console.log(`[FoxxyCode] Service ditemukan: ${config.openCodeUrl}`);
  if (!config.openCodePassword) {
    config.openCodePassword = await readSecret(
      "Masukkan password OpenCode (tidak ditampilkan): "
    );
  }

  if (!config.openCodePassword) {
    throw new Error("Password OpenCode tidak boleh kosong.");
  }

  const client = new OpenCodeClient(config);

  console.log("[FoxxyCode] Memeriksa koneksi OpenCode...");
  const health = await client.health();

  console.log("[FoxxyCode] OpenCode terhubung.");
  console.log(`[FoxxyCode] Versi: ${health.version || "unknown"}`);

  const pairing = createPairingManager(config);
  const eventHub = createEventHub();
  const server = startBridgeServer(config, pairing, client, eventHub);
  const controller = new AbortController();

  console.log("");
  console.log("========== FOXXYCODE PAIRING ==========");
  console.log("Kode pairing sementara:");
  console.log(`  ${pairing.displayCode}`);
  console.log("Berlaku selama 120 detik dan hanya bisa dipakai sekali.");
  console.log("======================================");
  console.log("");
  console.log("[FoxxyCode] Menunggu pairing APK.");

  monitorOpenCodeEvents(client, controller.signal, eventHub);

  let shuttingDown = false;

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log("\n[FoxxyCode] Menghentikan Bridge...");
    controller.abort();
    server.close();
    process.exitCode = 0;
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch(error => {
  console.error("[FoxxyCode] Gagal dijalankan:", error.message);
  process.exitCode = 1;
});
