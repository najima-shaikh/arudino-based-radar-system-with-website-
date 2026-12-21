(() => {
  const canvas = document.getElementById("radarCanvas");
  const ctx = canvas.getContext("2d");

  // Matches Processing size (1280, 720)
  const W = canvas.width;
  const H = canvas.height;

  // State matching Processing variables
  let iAngle = 90;
  let iDistance = 50; // >40 means Out of Range initially
  let alertCount = 0;
  let lastEmailSentAt = 0;
  let emailInFlight = false;
  let bannerTimeout = null;
  let audioCtx = null;

  // Connection state
  let mode = "idle"; // idle | usb | demo | node
  let serialPort = null;
  let serialReader = null;
  let serialBuffer = "";
  let demoTimer = null;
  let demoAngle = 15;
  let demoDir = 1;
  let sseSource = null;

  // UI elements
  const statusDot = document.getElementById("statusDot");
  const statusBadge = document.getElementById("statusBadge");
  const serialSourceTag = document.getElementById("serialSourceTag");
  const connectBtn = document.getElementById("connectBtn");
  const demoBtn = document.getElementById("demoBtn");
  const disconnectBtn = document.getElementById("disconnectBtn");

  const alertBanner = document.getElementById("alertBanner");
  const alertBannerText = document.getElementById("alertBannerText");

  const statAngle = document.getElementById("statAngle");
  const statDistance = document.getElementById("statDistance");
  const statRange = document.getElementById("statRange");
  const statAlerts = document.getElementById("statAlerts");

  const alertEmailInput = document.getElementById("alertEmail");
  const thresholdRange = document.getElementById("thresholdRange");
  const thresholdLabel = document.getElementById("thresholdLabel");
  const cooldownSecInput = document.getElementById("cooldownSec");
  const autoEmailToggle = document.getElementById("autoEmailToggle");
  const soundToggle = document.getElementById("soundToggle");
  const testEmailBtn = document.getElementById("testEmailBtn");
  const clearLogBtn = document.getElementById("clearLogBtn");
  const cooldownStatus = document.getElementById("cooldownStatus");
  const alertLog = document.getElementById("alertLog");

  const manualAngleInput = document.getElementById("manualAngle");
  const manualDistanceInput = document.getElementById("manualDistance");
  const simulateHitBtn = document.getElementById("simulateHitBtn");

  // Initial solid black canvas
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, W, H);

  function radians(deg) {
    return (deg * Math.PI) / 180;
  }

  function addLog(message, type = "info") {
    const li = document.createElement("li");
    li.className = `log-entry ${type}`;
    const time = new Date().toLocaleTimeString("en-IN", { hour12: true });
    li.textContent = `[${time}] ${message}`;
    alertLog.prepend(li);
    while (alertLog.children.length > 60) {
      alertLog.removeChild(alertLog.lastChild);
    }
  }

  function playAlarmBeep() {
    if (!soundToggle.checked) return;
    try {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.18);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.19);
    } catch {
      // Ignore audio errors if blocked before user gesture
    }
  }

  function setModeUI(newMode) {
    mode = newMode;
    statusDot.classList.remove("online", "alert");
    statusBadge.classList.remove("live", "demo");

    if (mode === "usb") {
      statusDot.classList.add("online");
      statusBadge.classList.add("live");
      statusBadge.textContent = "USB LIVE (9600)";
      serialSourceTag.textContent = "WEB SERIAL";
      connectBtn.classList.add("hidden");
      demoBtn.classList.add("hidden");
      disconnectBtn.classList.remove("hidden");
    } else if (mode === "node") {
      statusDot.classList.add("online");
      statusBadge.classList.add("live");
      statusBadge.textContent = "NODE COM LIVE";
      serialSourceTag.textContent = "NODE SSE";
      connectBtn.classList.add("hidden");
      demoBtn.classList.add("hidden");
      disconnectBtn.classList.remove("hidden");
    } else if (mode === "demo") {
      statusDot.classList.add("online");
      statusBadge.classList.add("demo");
      statusBadge.textContent = "DEMO MODE";
      serialSourceTag.textContent = "SIMULATED";
      connectBtn.classList.remove("hidden");
      demoBtn.classList.add("hidden");
      disconnectBtn.classList.remove("hidden");
    } else {
      statusBadge.textContent = "DISCONNECTED";
      serialSourceTag.textContent = "IDLE";
      connectBtn.classList.remove("hidden");
      demoBtn.classList.remove("hidden");
      disconnectBtn.classList.add("hidden");
    }
  }

  // ---- Processing-faithful Radar Drawing ----
  function drawRadar() {
    ctx.save();
    ctx.translate(W / 2, H - H * 0.074);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgb(98, 245, 31)";

    const radii = [
      (W - W * 0.0625) / 2,
      (W - W * 0.27) / 2,
      (W - W * 0.479) / 2,
      (W - W * 0.687) / 2,
    ];

    for (const r of radii) {
      ctx.beginPath();
      ctx.arc(0, 0, r, Math.PI, Math.PI * 2);
      ctx.stroke();
    }

    // Angle lines
    ctx.beginPath();
    ctx.moveTo(-W / 2, 0);
    ctx.lineTo(W / 2, 0);
    for (const deg of [30, 60, 90, 120, 150]) {
      ctx.moveTo(0, 0);
      ctx.lineTo((-W / 2) * Math.cos(radians(deg)), (-W / 2) * Math.sin(radians(deg)));
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawObject() {
    if (iDistance >= 40 || iDistance < 0) return;

    ctx.save();
    ctx.translate(W / 2, H - H * 0.074);
    ctx.lineWidth = 9;
    ctx.strokeStyle = "rgb(255, 10, 10)";
    const pixsDistance = iDistance * ((H - H * 0.1666) * 0.025);
    const maxLen = W - W * 0.505;
    const rad = radians(iAngle);

    ctx.beginPath();
    ctx.moveTo(pixsDistance * Math.cos(rad), -pixsDistance * Math.sin(rad));
    ctx.lineTo(maxLen * Math.cos(rad), -maxLen * Math.sin(rad));
    ctx.stroke();
    ctx.restore();
  }

  function drawLine() {
    ctx.save();
    ctx.translate(W / 2, H - H * 0.074);
    ctx.lineWidth = 9;
    ctx.strokeStyle = "rgb(30, 250, 60)";
    const len = H - H * 0.12;
    const rad = radians(iAngle);

    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(len * Math.cos(rad), -len * Math.sin(rad));
    ctx.stroke();
    ctx.restore();
  }

  function drawText() {
    // Bottom bar clear
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, H - H * 0.0648, W, H);

    // Distance labels
    ctx.fillStyle = "rgb(98, 245, 31)";
    ctx.font = 'bold 25px Consolas, "Courier New", monospace';
    ctx.fillText("10cm", W - W * 0.3854, H - H * 0.0833);
    ctx.fillText("20cm", W - W * 0.281, H - H * 0.0833);
    ctx.fillText("30cm", W - W * 0.177, H - H * 0.0833);
    ctx.fillText("40cm", W - W * 0.0729, H - H * 0.0833);

    // Bottom HUD matching Processing
    ctx.font = 'bold 36px Consolas, "Courier New", monospace';
    ctx.fillText("Najima And Vaishnavi", W - W * 0.94, H - H * 0.022);
    ctx.fillText(`Angle: ${iAngle} °`, W - W * 0.48, H - H * 0.022);
    if (iDistance < 40 && iDistance >= 0) {
      ctx.fillStyle = iDistance <= Number(thresholdRange.value) ? "rgb(255, 50, 50)" : "rgb(98, 245, 31)";
      ctx.fillText(`${iDistance} cm`, W - W * 0.2, H - H * 0.022);
    } else {
      ctx.fillStyle = "rgba(98, 245, 31, 0.7)";
      ctx.fillText("Out of Range", W - W * 0.23, H - H * 0.022);
    }

    // Angle labels around the arc
    ctx.fillStyle = "rgb(98, 245, 60)";
    ctx.font = 'bold 24px Consolas, "Courier New", monospace';
    const labels = [
      { text: "30°", deg: 30, rot: 60, xOff: -0.4994, yOff: -0.0907 },
      { text: "60°", deg: 60, rot: 30, xOff: -0.503, yOff: -0.0888 },
      { text: "90°", deg: 90, rot: 0, xOff: -0.507, yOff: -0.0833 },
      { text: "120°", deg: 120, rot: -30, xOff: -0.513, yOff: -0.07129 },
      { text: "150°", deg: 150, rot: -60, xOff: -0.5104, yOff: -0.0574 },
    ];

    for (const lbl of labels) {
      ctx.save();
      const x = W + W * lbl.xOff + (W / 2) * Math.cos(radians(lbl.deg));
      const y = H + H * lbl.yOff - (W / 2) * Math.sin(radians(lbl.deg));
      ctx.translate(x, y);
      ctx.rotate(radians(lbl.rot));
      ctx.fillText(lbl.text, 0, 0);
      ctx.restore();
    }
  }

  function renderFrame() {
    // Slow fade motion blur matching Processing fill(0, 4)
    ctx.fillStyle = "rgba(0, 0, 0, 0.035)";
    ctx.fillRect(0, 0, W, H - H * 0.065);

    drawRadar();
    drawLine();
    drawObject();
    drawText();

    requestAnimationFrame(renderFrame);
  }

  // ---- Emergency Email via FormSubmit.co ----
  async function sendEmergencyEmail(angle, distance, isTest = false) {
    const email = (alertEmailInput.value || "najimashaikh267@gmail.com").trim();
    if (!email) {
      addLog("Recipient email is empty.", "warn");
      return;
    }

    const now = Date.now();
    const cooldownMs = Math.max(5, Number(cooldownSecInput.value) || 20) * 1000;

    if (!isTest) {
      if (emailInFlight) return;
      const elapsed = now - lastEmailSentAt;
      if (lastEmailSentAt > 0 && elapsed < cooldownMs) {
        return;
      }
    }

    emailInFlight = true;
    const timestamp = new Date().toLocaleString("en-IN", { hour12: true });
    const subject = isTest
      ? "TEST: Ultrasonic Radar Emergency Alert System"
      : `EMERGENCY: Obstacle Detected at ${distance} cm (Angle ${angle}°)`;

    const messageText = isTest
      ? `Yeh ek test email hai Najima And Vaishnavi Ultrasonic Radar System se. Time: ${timestamp}`
      : `EMERGENCY ALERT! Samne obstacle detect hua hai!\nDistance: ${distance} cm\nAngle: ${angle}°\nThreshold: ${thresholdRange.value} cm\nTime: ${timestamp}\nSource: ${mode.toUpperCase()}`;

    const payload = {
      _subject: subject,
      _captcha: "false",
      _template: "table",
      Alert_Type: isTest ? "TEST EMAIL" : "OBSTACLE DETECTED",
      Message: messageText,
      Angle: `${angle}°`,
      Distance: `${distance} cm`,
      Timestamp: timestamp,
    };

    try {
      // If served by our Node.js server (http://localhost:3000), try /api/alert first
      let ok = false;
      let serverMsg = "";

      if (window.location.protocol.startsWith("http")) {
        try {
          const res = await fetch("/api/alert", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, ...payload }),
          });
          if (res.ok) {
            const data = await res.json();
            ok = Boolean(data.success);
            serverMsg = data.message || "";
          }
        } catch {
          // Static host without /api/alert — fall through to direct FormSubmit call
        }
      }

      // Direct client-side FormSubmit.co AJAX call (works on static sites too!)
      if (!ok) {
        const endpoint = `https://formsubmit.co/ajax/${encodeURIComponent(email)}`;
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || `HTTP ${res.status}`);
        }
        serverMsg = data.message || "Email submitted to FormSubmit.co";
        ok = true;
      }

      if (ok) {
        lastEmailSentAt = Date.now();
        if (!isTest) {
          alertCount += 1;
          statAlerts.textContent = String(alertCount);
        }
        addLog(
          isTest
            ? `Test email sent to ${email}. (${serverMsg || "Check inbox to activate FormSubmit if first time"})`
            : `Emergency email sent to ${email}! (${distance} cm @ ${angle}°)`,
          "sent"
        );
      }
    } catch (err) {
      addLog(`Email failed: ${err.message}`, "warn");
    } finally {
      emailInFlight = false;
    }
  }

  function updateCooldownUI() {
    const cooldownMs = Math.max(5, Number(cooldownSecInput.value) || 20) * 1000;
    const elapsed = Date.now() - lastEmailSentAt;
    if (lastEmailSentAt === 0 || elapsed >= cooldownMs) {
      cooldownStatus.textContent = "Ready to send emergency alert";
    } else {
      const remain = Math.ceil((cooldownMs - elapsed) / 1000);
      cooldownStatus.textContent = `Next auto-email allowed in ${remain}s (cooldown)`;
    }
  }
  setInterval(updateCooldownUI, 500);

  // ---- Incoming Sensor Reading Handler ----
  function handleReading(angle, distance) {
    if (Number.isNaN(angle) || Number.isNaN(distance)) return;

    iAngle = Math.max(0, Math.min(180, Math.round(angle)));
    iDistance = Math.max(0, Math.round(distance));

    const threshold = Number(thresholdRange.value) || 25;
    const inRange = iDistance < 40;
    const isObstacle = iDistance > 0 && iDistance <= threshold;

    statAngle.textContent = `${iAngle}°`;
    statDistance.textContent = inRange ? `${iDistance} cm` : "-- cm";
    statRange.textContent = inRange ? (isObstacle ? "OBSTACLE!" : "In Range") : "Out of Range";
    statRange.classList.toggle("danger", isObstacle);
    statDistance.classList.toggle("danger", isObstacle);

    if (isObstacle) {
      statusDot.classList.add("alert");
      alertBanner.classList.remove("hidden");
      alertBannerText.textContent = `EMERGENCY: OBSTACLE DETECTED AT ${iDistance} cm (${iAngle}°) — SAMNE OBSTACLE HAIN!`;
      playAlarmBeep();

      clearTimeout(bannerTimeout);
      bannerTimeout = setTimeout(() => {
        alertBanner.classList.add("hidden");
        statusDot.classList.remove("alert");
      }, 2200);

      if (autoEmailToggle.checked) {
        sendEmergencyEmail(iAngle, iDistance, false);
      }
    }
  }

  // Parse Arduino format: "angle,distance."
  function parseSerialChunk(chunk) {
    serialBuffer += chunk;
    let dotIdx;
    while ((dotIdx = serialBuffer.indexOf(".")) !== -1) {
      const packet = serialBuffer.slice(0, dotIdx).trim();
      serialBuffer = serialBuffer.slice(dotIdx + 1);
      const commaIdx = packet.indexOf(",");
      if (commaIdx !== -1) {
        const angle = parseInt(packet.slice(0, commaIdx), 10);
        const distance = parseInt(packet.slice(commaIdx + 1), 10);
        handleReading(angle, distance);
      }
    }
    if (serialBuffer.length > 200) {
      serialBuffer = "";
    }
  }

  // ---- Web Serial API (Direct Arduino USB) ----
  async function connectUSB() {
    if (!("serial" in navigator)) {
      addLog("Web Serial API supported nahi hai. Chrome/Edge use karein ya Node.js server run karein.", "warn");
      return;
    }

    await disconnectAll();

    try {
      const baud = Number(document.getElementById("baudRate").value) || 9600;
      serialPort = await navigator.serial.requestPort();
      await serialPort.open({ baudRate: baud });
      setModeUI("usb");
      addLog(`Arduino connected via Web Serial at ${baud} baud.`, "sent");

      const decoder = new TextDecoderStream();
      serialPort.readable.pipeTo(decoder.writable);
      serialReader = decoder.readable.getReader();

      while (true) {
        const { value, done } = await serialReader.read();
        if (done) break;
        if (value) parseSerialChunk(value);
      }
    } catch (err) {
      if (err.name !== "NotFoundError") {
        addLog(`USB error: ${err.message}`, "warn");
      }
      if (mode === "usb") setModeUI("idle");
    }
  }

  // ---- Demo Mode (Matches Arduino 15° -> 165° -> 15° @ 30ms) ----
  function startDemo() {
    stopAll();
    demoAngle = 15;
    demoDir = 1;
    setModeUI("demo");
    addLog("Demo mode started (simulating Arduino sweep 15°–165°).", "info");

    demoTimer = setInterval(() => {
      demoAngle += demoDir;
      if (demoAngle >= 165) demoDir = -1;
      if (demoAngle <= 15) demoDir = 1;

      // Put a simulated obstacle around 85°–95° so user sees red line + alert
      let simDist = 55;
      if (demoAngle >= 84 && demoAngle <= 96) {
        simDist = 18;
      } else if (demoAngle >= 125 && demoAngle <= 135) {
        simDist = 33;
      }

      handleReading(demoAngle, simDist);
    }, 35);
  }

  // ---- Optional Node.js SSE Stream (if running server.js with serialport) ----
  function tryConnectNodeStream() {
    if (!window.location.protocol.startsWith("http")) return;
    try {
      const es = new EventSource("/api/stream");
      es.addEventListener("status", (e) => {
        try {
          const st = JSON.parse(e.data);
          if (st.connected && mode === "idle") {
            setModeUI("node");
            addLog(`Connected to Arduino via Node.js (${st.port || "COM"}).`, "sent");
          }
        } catch {
          // ignore
        }
      });
      es.addEventListener("radar", (e) => {
        try {
          const { angle, distance } = JSON.parse(e.data);
          if (mode === "idle") setModeUI("node");
          if (mode === "node") handleReading(angle, distance);
        } catch {
          // ignore
        }
      });
      es.onerror = () => {
        es.close();
      };
      sseSource = es;
    } catch {
      // Static mode — ignore
    }
  }

  async function stopAll() {
    if (demoTimer) {
      clearInterval(demoTimer);
      demoTimer = null;
    }
    if (serialReader) {
      try {
        await serialReader.cancel();
      } catch {
        // ignore
      }
      serialReader = null;
    }
    if (serialPort) {
      try {
        await serialPort.close();
      } catch {
        // ignore
      }
      serialPort = null;
    }
    if (sseSource) {
      sseSource.close();
      sseSource = null;
    }
    serialBuffer = "";
    setModeUI("idle");
  }

  async function disconnectAll() {
    await stopAll();
    addLog("Disconnected.", "info");
  }

  // Events
  connectBtn.addEventListener("click", connectUSB);
  demoBtn.addEventListener("click", startDemo);
  disconnectBtn.addEventListener("click", disconnectAll);

  thresholdRange.addEventListener("input", () => {
    thresholdLabel.textContent = `${thresholdRange.value} cm`;
  });

  testEmailBtn.addEventListener("click", () => {
    addLog("Sending test email via FormSubmit.co...", "info");
    sendEmergencyEmail(90, 15, true);
  });

  clearLogBtn.addEventListener("click", () => {
    alertLog.innerHTML = "";
    addLog("Log cleared.", "info");
  });

  simulateHitBtn.addEventListener("click", () => {
    const a = Number(manualAngleInput.value) || 90;
    const d = Number(manualDistanceInput.value) || 15;
    addLog(`Manual obstacle hit simulated: ${d} cm @ ${a}°`, "alert");
    handleReading(a, d);
  });

  // Start render loop + check for Node.js serial stream
  requestAnimationFrame(renderFrame);
  tryConnectNodeStream();
})();
