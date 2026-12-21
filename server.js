const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const COM_PORT = process.env.COM_PORT || "COM12";
const BAUD_RATE = Number(process.env.BAUD_RATE) || 9600;
const DEFAULT_EMAIL = "najimashaikh267@gmail.com";

const ROOT = __dirname;
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// Connected SSE clients
const sseClients = new Set();
let serialConnected = false;
let activePortName = null;
let reconnectTimer = null;

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    res.write(payload);
  }
}

// Optional: Read Arduino directly via `serialport` with auto-reconnect
function tryInitSerialPort() {
  let SerialPortLib;
  try {
    SerialPortLib = require("serialport");
  } catch {
    console.log("[Serial] Optional 'serialport' package not installed.");
    console.log("[Serial] You can connect Arduino directly from Chrome/Edge using 'Connect Arduino (USB)'.");
    console.log("[Serial] Or run 'npm install serialport' to stream COM12 via Node.js.");
    return;
  }

  const { SerialPort } = SerialPortLib;

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, 3000);
  }

  async function connect() {
    if (serialConnected) return;

    let targetPort = COM_PORT;
    try {
      const ports = await SerialPort.list();
      if (ports.length > 0) {
        const hasPreferred = ports.some((p) => p.path.toUpperCase() === COM_PORT.toUpperCase());
        if (!hasPreferred) {
          console.log(`[Serial] ${COM_PORT} not found; detected: ${ports.map((p) => p.path).join(", ")}`);
          scheduleReconnect();
          return;
        }
      } else {
        scheduleReconnect();
        return;
      }
    } catch {
      // Proceed and try opening COM_PORT directly
    }

    try {
      const port = new SerialPort({ path: targetPort, baudRate: BAUD_RATE, autoOpen: true });
      let buffer = "";

      port.on("open", () => {
        serialConnected = true;
        activePortName = targetPort;
        console.log(`[Serial] Connected to ${targetPort} @ ${BAUD_RATE} baud`);
        broadcast("status", { connected: true, port: targetPort });
      });

      port.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let dotIdx;
        while ((dotIdx = buffer.indexOf(".")) !== -1) {
          const packet = buffer.slice(0, dotIdx).trim();
          buffer = buffer.slice(dotIdx + 1);
          const commaIdx = packet.indexOf(",");
          if (commaIdx !== -1) {
            const angle = parseInt(packet.slice(0, commaIdx), 10);
            const distance = parseInt(packet.slice(commaIdx + 1), 10);
            if (!Number.isNaN(angle) && !Number.isNaN(distance)) {
              broadcast("radar", { angle, distance });
            }
          }
        }
        if (buffer.length > 200) buffer = "";
      });

      port.on("error", (err) => {
        serialConnected = false;
        activePortName = null;
        console.error(`[Serial] Error on ${targetPort}: ${err.message} (retrying every 3s...)`);
        broadcast("status", { connected: false, port: targetPort, error: err.message });
        scheduleReconnect();
      });

      port.on("close", () => {
        serialConnected = false;
        activePortName = null;
        console.log(`[Serial] Port ${targetPort} closed. Waiting to reconnect...`);
        broadcast("status", { connected: false, port: targetPort });
        scheduleReconnect();
      });
    } catch (err) {
      console.error("[Serial] Failed to initialize:", err.message);
      scheduleReconnect();
    }
  }

  console.log(`[Serial] Watching for ${COM_PORT} @ ${BAUD_RATE} baud (auto-connect enabled)...`);
  connect();
}

async function handleAlertRequest(req, res) {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 50_000) req.destroy();
  });

  req.on("end", async () => {
    try {
      const data = JSON.parse(body || "{}");
      const recipient = (data.email || DEFAULT_EMAIL).trim();
      delete data.email;

      const formSubmitUrl = `https://formsubmit.co/ajax/${encodeURIComponent(recipient)}`;
      const upstream = await fetch(formSubmitUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: `http://localhost:${PORT}`,
          Referer: `http://localhost:${PORT}/`,
        },
        body: JSON.stringify(data),
      });

      const result = await upstream.json().catch(() => ({}));
      const ok = upstream.ok && result.success !== "false" && result.success !== false;

      res.writeHead(ok ? 200 : 502, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          success: ok,
          message: result.message || (ok ? "Alert forwarded to FormSubmit.co" : "FormSubmit rejected request"),
        })
      );
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: false, message: err.message }));
    }
  });
}

function serveStatic(req, res) {
  const reqPath = (req.url || "/").split("?")[0];
  const filePath = path.join(ROOT, reqPath === "/" ? "index.html" : reqPath);

  // Prevent path traversal
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(err.code === "ENOENT" ? 404 : 500);
      res.end(err.code === "ENOENT" ? "Not Found" : "Server Error");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (urlPath === "/api/alert" && req.method === "POST") {
    return handleAlertRequest(req, res);
  }

  if (urlPath === "/api/stream" && req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(`event: status\ndata: ${JSON.stringify({ connected: serialConnected, port: COM_PORT })}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  return serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log(`\n🚀 Ultrasonic Radar Server running at http://localhost:${PORT}`);
  console.log(`📧 Emergency emails configured for: ${DEFAULT_EMAIL} via formsubmit.co`);
  tryInitSerialPort();
});
