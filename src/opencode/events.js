export function createEventHub() {
  const listeners = new Set();

  return {
    publish(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          console.error("[FoxxyCode] Event listener error:", error.message);
        }
      }
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

function parseEventBlock(block) {
  let eventName = "message";
  const dataLines = [];

  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith(":")) continue;

    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim() || "message";
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;

  const raw = dataLines.join("\n");
  let data = raw;

  try {
    data = JSON.parse(raw);
  } catch {
    // Keep the original payload when it is not JSON.
  }

  return {
    event: eventName,
    data,
    receivedAt: new Date().toISOString()
  };
}

export async function monitorOpenCodeEvents(client, signal, eventHub) {
  while (!signal.aborted) {
    try {
      const response = await client.openEventStream(signal);

      if (!response.ok || !response.body) {
        throw new Error(
          `OpenCode event stream returned HTTP ${response.status}`
        );
      }

      console.log("[FoxxyCode] OpenCode event stream connected.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!signal.aborted) {
        const { value, done } = await reader.read();

        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() || "";

        for (const block of blocks) {
          const parsed = parseEventBlock(block);
          if (!parsed) continue;

          eventHub.publish(parsed);
        }
      }

      if (!signal.aborted) {
        console.log("[FoxxyCode] Event stream disconnected.");
      }
    } catch (error) {
      if (!signal.aborted) {
        console.error("[FoxxyCode] Event stream error:", error.message);
      }
    }

    if (!signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}
