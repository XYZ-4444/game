"use strict";
// Browser entry point and optional dependency-free local phone host.
if (typeof window === "undefined") startLanHost();
else startBrowserGame();

function startBrowserGame() {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const ALL_SLOTS = ["blue", "blue2", "orange", "orange2"];
  const HASH_KEYS = { blue: "b", blue2: "b2", orange: "o", orange2: "o2" };
  const SLOT_LABEL = {
    blue: "BLUE P1",
    blue2: "BLUE P2",
    orange: "ORANGE P1",
    orange2: "ORANGE P2",
  };
  const SLOT_SHORT = { blue: "B1", blue2: "B2", orange: "O1", orange2: "O2" };
  const slotTeam = (s) => (s.startsWith("orange") ? "orange" : "blue");
  const is2v2Mode = (m) => m === "bot2v2" || m === "local2v2";
  const isLocalMode = (m) => m === "local" || m === "local2v2";
  const VALID_MODES = ["bot", "local", "bot2v2", "local2v2"];
  const DURATIONS_1V1 = [
    [60, "60 seconds"],
    [90, "90 seconds"],
    [180, "3 minutes"],
    [300, "5 minutes"],
  ];
  const DURATIONS_2V2 = [
    [60, "60 seconds"],
    [90, "90 seconds"],
    [180, "3 minutes"],
    [300, "5 minutes"],
    [600, "10 minutes"],
    [900, "15 minutes"],
  ];
  function durationListFor(mode) {
    return is2v2Mode(mode) ? DURATIONS_2V2 : DURATIONS_1V1;
  }
  function sanitizeDuration(mode, value) {
    const list = durationListFor(mode);
    const n = Number(value);
    if (list.some(([v]) => v === n)) return n;
    return n > 300 ? 300 : 90;
  }
  function syncDurationSelect(select, mode, preferred) {
    if (!select) return 90;
    const list = durationListFor(mode);
    const want = sanitizeDuration(mode, preferred ?? select.value);
    const sig = list.map(([v]) => v).join(",");
    if (select.dataset.sig !== sig) {
      select.replaceChildren(
        ...list.map(([v, label]) => new Option(label, String(v))),
      );
      select.dataset.sig = sig;
    }
    select.value = String(want);
    return want;
  }
  const onlineRoom = fragment.get("p");
  const onlineTicket = fragment.get("k");
  const isOnlinePad = !!(onlineRoom && onlineTicket);
  const phoneSlot =
    ALL_SLOTS.find((s) => fragment.has(HASH_KEYS[s])) ||
    (isOnlinePad && ALL_SLOTS.includes(params.get("team"))
      ? params.get("team")
      : null);
  const phoneTicket = isOnlinePad
    ? onlineTicket
    : phoneSlot
      ? fragment.get(HASH_KEYS[phoneSlot])
      : null;
  const isPad =
    isOnlinePad || !!phoneTicket || params.get("mode") === "controller";
  const slot =
    phoneSlot ||
    (ALL_SLOTS.includes(params.get("team")) ? params.get("team") : "blue");
  const role = isPad ? "controller" : "game";
  const id = Math.random().toString(36).slice(2);
  const channel =
    !phoneTicket && typeof BroadcastChannel === "function"
      ? new BroadcastChannel("turbo-arena")
      : null;
  const keys = ["up", "down", "left", "right", "boost", "dash"],
    blank = () => Object.fromEntries(keys.map((k) => [k, false]));
  const held = new Set(),
    pointers = new Map(),
    peers = new Map();
  const stick = { pointer: null, x: 0, y: 0, frame: null };
  const inputTimeout = 900;
  const networkPeers = new Set();
  let lastGame = 0,
    remoteState = null,
    socket = null,
    leaving = false;

  function post(type, extra = {}) {
    channel?.postMessage({ type, id, role, slot, ...extra });
    socket?.send({ type, ...extra });
  }
  const keyMap = {
      w: "up",
      s: "down",
      a: "left",
      d: "right",
      " ": "boost",
      Shift: "dash",
    },
    orangeMap = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowLeft: "left",
      ArrowRight: "right",
      Enter: "boost",
      "/": "dash",
    };
  const keyboard = (team) =>
    Object.fromEntries(keys.map((k) => [k, held.has(team + ":" + k)]));
  function padInput() {
    const input = keyboard("blue");
    for (const control of pointers.values()) input[control] = true;
    if (phoneTicket) {
      input.stickX = stick.x;
      input.stickY = stick.y;
    }
    return input;
  }

  function sendPadInput() {
    if (stick.frame !== null) cancelAnimationFrame(stick.frame);
    stick.frame = null;
    post("input", { input: padInput() });
  }

  function inputChanged() {
    if (!isPad) return;
    const input = padInput();
    document.querySelectorAll("[data-control]").forEach((button) => {
      button.classList.toggle("pressed", input[button.dataset.control]);
    });
    sendPadInput();
  }

  function paintStick(x, y) {
    $("stickKnob").style.transform = "translate(" + x + "px, " + y + "px)";
    $("thumbstick").classList.toggle("active", stick.pointer !== null);
  }

  function resetStick() {
    stick.pointer = null;
    stick.x = 0;
    stick.y = 0;
    paintStick(0, 0);
  }

  function clearInput() {
    held.clear();
    pointers.clear();
    if (phoneTicket) resetStick();
    inputChanged();
  }

  function setupThumbstick() {
    document.documentElement.classList.add("phone-pad");
    if (slotTeam(slot) === "orange")
      document.documentElement.style.setProperty(
        "--stick-accent",
        "var(--orange)",
      );
    $("digitalSteering").hidden = true;
    $("analogSteering").hidden = false;
    $("keyboardControlHint").hidden = true;
    $("phoneControlHint").hidden = false;

    const control = $("thumbstick");
    $("analogSteering")
      .closest(".pad-inputs")
      .addEventListener("contextmenu", (event) => event.preventDefault());
    function move(event) {
      const rect = control.getBoundingClientRect();
      const radius = rect.width * 0.32;
      if (!radius) return;
      const x = (event.clientX - rect.left - rect.width / 2) / radius;
      const y = (event.clientY - rect.top - rect.height / 2) / radius;
      const magnitude = Math.hypot(x, y);
      const deadZone = 0.12;
      const visualScale = radius / Math.max(1, magnitude);
      const gain =
        magnitude > deadZone
          ? Math.min(1, (magnitude - deadZone) / (1 - deadZone)) / magnitude
          : 0;
      paintStick(x * visualScale, y * visualScale);
      stick.x = Math.round(x * gain * 100) / 100;
      stick.y = Math.round(y * gain * 100) / 100;
    }

    control.addEventListener("pointerdown", (event) => {
      if (stick.pointer !== null || event.button !== 0) return;
      event.preventDefault();
      control.setPointerCapture(event.pointerId);
      stick.pointer = event.pointerId;
      move(event);
      sendPadInput();
    });

    control.addEventListener("pointermove", (event) => {
      if (stick.pointer !== event.pointerId) return;
      move(event);
      // Send only the latest position each frame, even if touch events arrive faster.
      if (stick.frame === null)
        stick.frame = requestAnimationFrame(sendPadInput);
    });

    const release = (event) => {
      if (stick.pointer !== event.pointerId) return;
      resetStick();
      sendPadInput();
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      control.addEventListener(type, release);
    }
  }

  function routeKey(e) {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (isPad)
      return keyMap[k] || orangeMap[k]
        ? ["blue", keyMap[k] || orangeMap[k]]
        : null;
    if (keyMap[k]) return ["blue", keyMap[k]];
    if (orangeMap[k])
      return [isLocalMode(matchMode) ? "orange" : "blue", orangeMap[k]];
    return null;
  }
  window.addEventListener("keydown", (e) => {
    if (e.target.matches("select,input,textarea")) return;
    if (e.target.matches("button") && e.key === "Enter") return;
    const a = routeKey(e);
    if (a) {
      e.preventDefault();
      held.add(a.join(":"));
      inputChanged();
    } else if (!e.repeat && e.key.toLowerCase() === "p") {
      if (isPad) post("action", { action: "pause" });
      else togglePause();
    } else if (!e.repeat && !isPad && e.key.toLowerCase() === "f") {
      toggleFullscreen();
    } else if (e.key === "Escape" && !isPad) {
      setSettingsOpen(false);
    } else if (e.key === "Escape" && isPad) {
      setPadSettingsOpen(false);
    }
  });
  window.addEventListener("keyup", (e) => {
    const a = routeKey(e);
    if (a) {
      held.delete(a.join(":"));
      inputChanged();
    }
  });
  window.addEventListener("blur", clearInput);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearInput();
  });
  window.addEventListener("pagehide", () => {
    leaving = true;
    clearInput();
    post("bye");
    socket?.close();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });

  function live(team) {
    return [...peers.values()].some(
      (peer) => peer.slot === team && Date.now() - peer.time < 2200,
    );
  }

  function connection() {
    if (isPad) {
      const online = Date.now() - lastGame < 2200;
      $("dot").classList.toggle("online", online);
      $("connection").textContent = online
        ? "Arena connected"
        : "Waiting for arena";
      $("remotePhase").textContent = online
        ? (remoteState?.phase || "READY").toUpperCase()
        : "OFFLINE";
      $("remoteStart").disabled = $("remotePause").disabled = !online;
      const canEdit =
        online && ["ready", "over"].includes(remoteState?.phase || "ready");
      if ($("padMode")) {
        $("padMode").disabled = !canEdit;
        $("padDuration").disabled = !canEdit;
        $("padSettingsHint").textContent = !online
          ? "Connect to the arena to change match settings."
          : canEdit
            ? "Changes apply to the arena right away."
            : "Match in progress. Settings unlock when it ends.";
        if (
          remoteState &&
          ($("padSettingsModal").hidden ||
            (document.activeElement !== $("padMode") &&
              document.activeElement !== $("padDuration")))
        ) {
          if (VALID_MODES.includes(remoteState.mode)) {
            $("padMode").value = remoteState.mode;
          }
          syncDurationSelect(
            $("padDuration"),
            $("padMode").value,
            remoteState.duration,
          );
        }
      }
      if (!remoteState) return;
      $("remoteBlue").textContent = remoteState.blue;
      $("remoteOrange").textContent = remoteState.orange;
      $("remoteTime").textContent = fmt(remoteState.time);
      const boost = Math.round(remoteState[slot + "Boost"]) + "%";
      $("remoteBoost").textContent = boost;
      $("remoteBar").style.width = boost;
      return;
    }

    let connected = 0;
    const two = is2v2Mode($("mode")?.value || matchMode);
    for (const s of ALL_SLOTS) {
      const online = live(s);
      if (online) connected++;
      const dot = $(s + "Dot");
      const conn = $(s + "Conn");
      if (dot) dot.classList.toggle("online", online);
      if (conn) conn.textContent = online ? "Online" : "Offline";
      const qrDot = $("qrDot-" + s);
      if (qrDot) qrDot.classList.toggle("online", online);
    }
    document.querySelectorAll('[data-p2="true"]').forEach((el) => {
      el.hidden = !two && !live("blue2") && !live("orange2");
    });
    $("dot").classList.toggle("online", connected > 0);
    $("connection").textContent =
      connected === 0
        ? "Waiting for controller"
        : connected === 1
          ? "1 controller connected"
          : connected + " controllers connected";
  }

  function receive(message, network = false) {
    if (!message || message.role === role || message.id === id) return;
    if (isPad) {
      if (message.type === "state") {
        lastGame = Date.now();
        remoteState = message.state;
      }
      if (message.type === "hello") {
        lastGame = Date.now();
        post("input", { input: padInput() });
      }
      if (message.type === "bye") lastGame = 0;
    } else if (message.type === "bye") {
      peers.delete(message.id);
      networkPeers.delete(message.id);
    } else {
      const peer = peers.get(message.id) || {
        slot: message.slot,
        input: blank(),
        inputAt: 0,
      };
      peer.time = Date.now();
      if (message.type === "input") {
        if (
          network &&
          message.input.dash &&
          !peer.input.dash &&
          phase === "playing"
        ) {
          peer.dashTapAt = peer.time;
        }
        peer.input = message.input;
        peer.inputAt = peer.time;
      }
      peers.set(message.id, peer);
      if (network) networkPeers.add(message.id);
      if (message.type === "hello") sendState();
      if (message.type === "action") {
        if (message.action === "start") startMatch();
        if (message.action === "pause") togglePause();
        if (message.action === "settings")
          applyRemoteSettings(message.mode, message.duration);
      }
    }
    connection();
  }

  if (channel) channel.onmessage = (event) => receive(event.data);

  function connectNetwork(ticket, onStatus = () => {}) {
    const query = new URLSearchParams({ ticket, id });
    const events = new EventSource("/events?" + query);
    const pending = [];
    let busy = false;
    async function flush() {
      if (busy || !pending.length || events.readyState !== EventSource.OPEN)
        return;
      busy = true;
      try {
        const batch = pending.splice(0, 48);
        await fetch("/send?" + query, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(batch),
        });
      } catch {
        // The next heartbeat restores the current input or scoreboard after a dropped request.
      } finally {
        busy = false;
        if (pending.length) flush();
      }
    }
    socket = {
      close: () => events.close(),
      send(message) {
        if (events.readyState !== EventSource.OPEN) return;
        const last = pending[pending.length - 1];
        const mergeInput =
          message.type === "input" &&
          last?.type === "input" &&
          last.input.dash === message.input.dash &&
          last.input.boost === message.input.boost;
        if (mergeInput || (message.type === "state" && last?.type === "state"))
          pending.pop();
        if (pending.length >= 48) pending.shift();
        pending.push(message);
        flush();
      },
    };
    events.onopen = () => {
      onStatus("open");
      if (isPad) post("input", { input: padInput() });
      else sendState();
    };
    events.onmessage = (event) => receive(JSON.parse(event.data), true);
    events.addEventListener("occupied", () => {
      events.close();
      onStatus("duplicate");
      if (isPad)
        $("phoneControlHint").textContent =
          "This team already has a phone. Close that controller and reload.";
    });
    events.onerror = () => {
      pending.length = 0;
      if (isPad) {
        lastGame = 0;
        clearInput();
      } else {
        for (const peer of networkPeers) peers.delete(peer);
        networkPeers.clear();
      }
      connection();
      onStatus("closed");
    };
  }

  const ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ];
  let peerJsLoadPromise = null;

  function makeToken(len = 10) {
    const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  }

  function sanitizeInput(raw) {
    if (!raw || typeof raw !== "object") return blank();
    const out = {};
    for (const k of keys) out[k] = raw[k] === true;
    for (const k of ["stickX", "stickY"]) {
      const n = raw[k];
      out[k] = Number.isFinite(n) ? Math.max(-1, Math.min(1, n)) : 0;
    }
    return out;
  }

  function qrDataUrl(text) {
    if (typeof window.qrSvg !== "function")
      throw new Error("QR generator unavailable");
    return (
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(window.qrSvg(text))
    );
  }

  function loadPeerJs() {
    if (window.Peer) return Promise.resolve(window.Peer);
    if (peerJsLoadPromise) return peerJsLoadPromise;
    const sources = [
      "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js",
      "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js",
    ];
    peerJsLoadPromise = new Promise((resolve, reject) => {
      let i = 0;
      function tryNext() {
        if (window.Peer) {
          resolve(window.Peer);
          return;
        }
        if (i >= sources.length) {
          peerJsLoadPromise = null;
          reject(new Error("Could not load PeerJS"));
          return;
        }
        const script = document.createElement("script");
        script.src = sources[i++];
        script.async = true;
        script.crossOrigin = "anonymous";
        script.onload = () => {
          if (window.Peer) resolve(window.Peer);
          else tryNext();
        };
        script.onerror = () => {
          script.remove();
          tryNext();
        };
        document.head.append(script);
      }
      tryNext();
    });
    return peerJsLoadPromise;
  }

  function connectOnlineHost(roomId, slotTickets, onStatus = () => {}) {
    const slotConns = new Map();
    let peer = null;
    let closed = false;
    let retriedId = false;

    const sendAll = (message) => {
      for (const entry of slotConns.values()) {
        if (entry.conn.open) {
          try {
            entry.conn.send(message);
          } catch {}
        }
      }
    };

    const closeAll = () => {
      closed = true;
      for (const entry of slotConns.values()) {
        try {
          entry.conn.close();
        } catch {}
      }
      slotConns.clear();
      try {
        peer?.destroy();
      } catch {}
      peer = null;
    };

    socket = {
      close: closeAll,
      send(message) {
        if (closed || !message || message.type !== "state") return;
        sendAll({ type: "state", id: "arena", role: "game", state: message.state });
      },
    };

    function boot(currentRoomId) {
      if (closed) return;
      peer = new window.Peer(currentRoomId, {
        debug: 0,
        config: { iceServers: ICE_SERVERS },
      });
      peer.on("open", () => {
        onStatus("open", currentRoomId);
      });
      peer.on("connection", (conn) => {
        const meta = conn.metadata || {};
        const peerSlot = meta.slot;
        const ticket = meta.ticket;
        if (!ALL_SLOTS.includes(peerSlot) || ticket !== slotTickets[peerSlot]) {
          conn.on("open", () => conn.close());
          return;
        }
        const peerId = "rtc-" + makeToken(8);
        const existing = slotConns.get(peerSlot);
        if (existing && existing.conn.open && existing.conn !== conn) {
          conn.on("open", () => {
            try {
              conn.send({ type: "occupied" });
            } catch {}
            setTimeout(() => {
              try {
                conn.close();
              } catch {}
            }, 80);
          });
          return;
        }
        slotConns.set(peerSlot, { conn, id: peerId });
        const drop = () => {
          if (slotConns.get(peerSlot)?.conn !== conn) return;
          slotConns.delete(peerSlot);
          receive({ type: "bye", id: peerId, role: "controller", slot: peerSlot }, true);
        };
        conn.on("open", () => {
          receive({ type: "hello", id: peerId, role: "controller", slot: peerSlot }, true);
          sendState();
        });
        conn.on("data", (data) => {
          if (!data || typeof data !== "object") return;
          if (data.type === "input" && data.input) {
            receive(
              {
                type: "input",
                id: peerId,
                role: "controller",
                slot: peerSlot,
                input: sanitizeInput(data.input),
              },
              true,
            );
          } else if (
            data.type === "action" &&
            ["start", "pause"].includes(data.action)
          ) {
            receive(
              {
                type: "action",
                id: peerId,
                role: "controller",
                slot: peerSlot,
                action: data.action,
              },
              true,
            );
          } else if (data.type === "action" && data.action === "settings") {
            const fields = {};
            if (VALID_MODES.includes(data.mode)) fields.mode = data.mode;
            const d = Number(data.duration);
            if ([60, 90, 180, 300, 600, 900].includes(d)) fields.duration = d;
            if (Object.keys(fields).length) {
              receive(
                {
                  type: "action",
                  id: peerId,
                  role: "controller",
                  slot: peerSlot,
                  action: "settings",
                  ...fields,
                },
                true,
              );
            }
          } else if (data.type === "hello") {
            receive({ type: "hello", id: peerId, role: "controller", slot: peerSlot }, true);
          } else if (data.type === "bye") {
            drop();
          }
        });
        conn.on("close", drop);
        conn.on("error", drop);
      });
      peer.on("disconnected", () => {
        if (closed) return;
        onStatus("reconnecting", currentRoomId);
        setTimeout(() => {
          if (!closed && peer && !peer.destroyed && peer.disconnected) {
            try {
              peer.reconnect();
            } catch {}
          }
        }, 1200);
      });
      peer.on("error", (err) => {
        if (closed) return;
        if (err?.type === "unavailable-id" && !retriedId) {
          retriedId = true;
          try {
            peer.destroy();
          } catch {}
          const freshId = "ps-" + makeToken(10);
          onStatus("new-room", freshId);
          boot(freshId);
          return;
        }
        onStatus("error", err?.message || "Connection error");
      });
    }

    boot(roomId);
  }

  function connectOnlinePad(roomId, slotName, ticket) {
    let peer = null;
    let conn = null;
    let closed = false;
    let occupied = false;
    let retryTimer = null;
    let retries = 0;

    const hintEl = $("phoneControlHint");
    const retryBtn = $("remoteReconnect");

    function setPadHint(text, showRetry = false) {
      if (hintEl) hintEl.textContent = text;
      if (retryBtn) retryBtn.hidden = !showRetry;
    }

    function sendMsg(message) {
      if (!conn || !conn.open) return;
      try {
        conn.send(message);
      } catch {}
    }

    function scheduleRetry() {
      if (closed || leaving || occupied || retries >= 3) return;
      clearTimeout(retryTimer);
      retries++;
      retryTimer = setTimeout(() => {
        if (!closed && !leaving && !occupied) openPeer();
      }, 1500 * retries);
    }

    function teardown() {
      clearTimeout(retryTimer);
      try {
        conn?.close();
      } catch {}
      try {
        peer?.destroy();
      } catch {}
      conn = null;
      peer = null;
    }

    function openPeer() {
      teardown();
      setPadHint("Connecting to arena…", false);
      loadPeerJs()
        .then((Peer) => {
          if (closed || leaving) return;
          peer = new Peer({
            debug: 0,
            config: { iceServers: ICE_SERVERS },
          });
          peer.on("open", () => {
            if (closed || leaving) return;
            conn = peer.connect(roomId, {
              reliable: true,
              metadata: { slot: slotName, ticket },
            });
            conn.on("open", () => {
              retries = 0;
              occupied = false;
              lastGame = Date.now();
              setPadHint(
                "Connected! Push the stick where you want the car to go. Hold Boost or tap Dash.",
                false,
              );
              sendMsg({ type: "hello" });
              sendMsg({ type: "input", input: padInput() });
              connection();
            });
            conn.on("data", (data) => {
              if (!data || typeof data !== "object") return;
              if (data.type === "occupied") {
                occupied = true;
                setPadHint(
                  "This slot already has a phone connected. Close the other phone controller and tap Reconnect.",
                  true,
                );
                teardown();
                return;
              }
              receive({ ...data, id: "arena", role: "game" }, true);
            });
            conn.on("close", () => {
              if (closed || leaving || occupied) return;
              lastGame = 0;
              clearInput();
              connection();
              setPadHint(
                "Connection lost. Tap Reconnect or scan the QR code again.",
                true,
              );
              scheduleRetry();
            });
            conn.on("error", () => {
              if (closed || leaving || occupied) return;
              lastGame = 0;
              clearInput();
              connection();
              setPadHint(
                "Could not reach the arena. Make sure the desktop game tab is open, then tap Reconnect.",
                true,
              );
              scheduleRetry();
            });
          });
          peer.on("error", (err) => {
            if (closed || leaving || occupied) return;
            lastGame = 0;
            connection();
            const msg =
              err?.type === "peer-unavailable"
                ? "Arena not found. Check that the desktop tab is still open or scan the new QR code."
                : "Connection error. Check your internet and tap Reconnect.";
            setPadHint(msg, true);
            scheduleRetry();
          });
        })
        .catch(() => {
          setPadHint(
            "Could not load connection module. Check your internet and tap Reconnect.",
            true,
          );
        });
    }

    socket = {
      close() {
        closed = true;
        teardown();
      },
      send(message) {
        sendMsg(message);
      },
    };

    if (retryBtn) {
      retryBtn.onclick = () => {
        retries = 0;
        occupied = false;
        openPeer();
      };
    }

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !closed && !occupied && (!conn || !conn.open)) {
        retries = 0;
        openPeer();
      }
    });

    openPeer();
  }
  function getInput(team) {
    const input = keyboard(team);
    const now = Date.now();
    let newestStick = 0;
    for (const [id, peer] of peers) {
      if (now - peer.time > 2200) {
        peers.delete(id);
        continue;
      }
      if (peer.slot !== team || now - peer.inputAt > inputTimeout) continue;
      for (const key of keys) input[key] ||= !!peer.input[key];
      if (peer.dashTapAt) {
        input.dashTap ||= now - peer.dashTapAt < inputTimeout;
        peer.dashTapAt = 0;
      }
      if (
        (peer.input.stickX || peer.input.stickY) &&
        peer.inputAt >= newestStick
      ) {
        input.stickX = peer.input.stickX;
        input.stickY = peer.input.stickY;
        newestStick = peer.inputAt;
      }
    }
    return input;
  }
  const ARENAS = {
    "1v1": {
      W: 960,
      H: 540,
      L: 82,
      R: 878,
      T: 48,
      B: 492,
      CX: 480,
      CY: 270,
      G1: 190,
      G2: 350,
      CORNER: 80,
      CENTER_R: 81,
      PEN_W: 100,
      PEN_H: 240,
      pads: [
        [210, 125],
        [480, 125],
        [750, 125],
        [210, 415],
        [480, 415],
        [750, 415],
      ],
    },
    "2v2": {
      W: 1152,
      H: 648,
      L: 88,
      R: 1064,
      T: 50,
      B: 598,
      CX: 576,
      CY: 324,
      G1: 234,
      G2: 414,
      CORNER: 94,
      CENTER_R: 95,
      PEN_W: 120,
      PEN_H: 280,
      pads: [
        [250, 138],
        [576, 138],
        [902, 138],
        [250, 510],
        [576, 510],
        [902, 510],
        [576, 210],
        [576, 438],
      ],
    },
  };
  let W = 960,
    H = 540,
    L = 82,
    R = 878,
    T = 48,
    B = 492,
    CX = 480,
    CY = 270,
    G1 = 190,
    G2 = 350,
    CORNER = 80,
    CENTER_R = 81,
    PEN_W = 100,
    PEN_H = 240;
  const CR = 19,
    BR = 13,
    TAU = Math.PI * 2,
    clamp = (n, a, b) => Math.max(a, Math.min(b, n)),
    angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  const canvas = $("pitch"),
    ctx = canvas.getContext("2d");
  let phase = "ready",
    priorPhase = "playing",
    matchMode = "bot",
    difficulty = "pro",
    time = 90,
    blue = 0,
    orange = 0,
    countdown = 0,
    goalWait = 0,
    overtime = false,
    goalTeam = "",
    lastFrame = 0,
    lastSync = 0,
    shake = 0,
    flash = 0,
    particles = [],
    audio = null,
    sound = false,
    pads = [];
  const activeSlots = () =>
    is2v2Mode(matchMode) ? ALL_SLOTS : ["blue", "orange"];
  const isBotSlot = (s) => {
    if (live(s)) return false;
    if (matchMode === "bot") return s === "orange";
    if (matchMode === "bot2v2") return s !== "blue";
    return false;
  };
  const makeCar = (s) => {
    const team = slotTeam(s);
    const two = is2v2Mode(matchMode);
    let x, y;
    if (two) {
      x =
        s === "blue"
          ? CX - 200
          : s === "blue2"
            ? CX - 290
            : s === "orange"
              ? CX + 200
              : CX + 290;
      y =
        s === "blue" || s === "orange2" ? CY - 82 : CY + 82;
    } else {
      x = team === "blue" ? 265 : 695;
      y = CY;
    }
    return {
      slot: s,
      team,
      x,
      y,
      vx: 0,
      vy: 0,
      a: team === "blue" ? 0 : Math.PI,
      boost: 100,
      cool: 0,
      dashHeld: false,
      boosting: false,
      trail: [],
    };
  };
  let cars = [],
    ball = { x: CX, y: CY, vx: 0, vy: 0 };
  const carBySlot = (s) => cars.find((c) => c.slot === s);
  function applyArena(two) {
    const a = ARENAS[two ? "2v2" : "1v1"];
    W = a.W;
    H = a.H;
    L = a.L;
    R = a.R;
    T = a.T;
    B = a.B;
    CX = a.CX;
    CY = a.CY;
    G1 = a.G1;
    G2 = a.G2;
    CORNER = a.CORNER;
    CENTER_R = a.CENTER_R;
    PEN_W = a.PEN_W;
    PEN_H = a.PEN_H;
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    pads = a.pads.map(([x, y]) => ({ x, y, cd: 0 }));
  }
  applyArena(false);
  cars = activeSlots().map(makeCar);
  let record = { played: 0, wins: 0, goals: 0 };
  try {
    const r = JSON.parse(
      localStorage.getItem("turbo-arena-record") ||
        localStorage.getItem("pitstop-cap-cup-record") ||
        "null",
    );
    if (
      r &&
      ["played", "wins", "goals"].every(
        (k) => Number.isFinite(r[k]) && r[k] >= 0,
      )
    )
      record = r;
  } catch {}
  function renderRecord() {
    for (const k of ["played", "wins", "goals"]) $(k).textContent = record[k];
  }
  function fmt(t) {
    t = Math.max(0, Math.ceil(t));
    return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
  }
  function sendState() {
    if (!isPad)
      post("state", {
        state: {
          phase,
          mode: matchMode,
          duration: Number($("duration").value) || 90,
          blue,
          orange,
          time,
          blueBoost: carBySlot("blue")?.boost ?? 100,
          blue2Boost: carBySlot("blue2")?.boost ?? 100,
          orangeBoost: carBySlot("orange")?.boost ?? 100,
          orange2Boost: carBySlot("orange2")?.boost ?? 100,
        },
      });
  }
  function hud() {
    $("blueScore").textContent = blue;
    $("orangeScore").textContent = orange;
    $("clock").textContent = overtime ? "OT " + fmt(time) : fmt(time);
    $("phaseLabel").textContent =
      phase === "playing"
        ? overtime
          ? "GOLDEN GOAL"
          : "LIVE"
        : phase.toUpperCase();
    const two = is2v2Mode(matchMode);
    for (const [team, s1, s2] of [
      ["blue", "blue", "blue2"],
      ["orange", "orange", "orange2"],
    ]) {
      const c1 = carBySlot(s1)?.boost ?? 100;
      const c2 = carBySlot(s2)?.boost ?? 100;
      if (two) {
        $(team + "Boost").textContent =
          Math.round(c1) + "% · " + Math.round(c2) + "%";
        $(team + "Bar").style.width = (c1 + c2) / 2 + "%";
      } else {
        $(team + "Boost").textContent = Math.round(c1) + "%";
        $(team + "Bar").style.width = c1 + "%";
      }
    }
  }
  function announce(text, color = "#49e4ff") {
    $("announcement").textContent = text;
    $("announcement").style.color = color;
    $("announcement").hidden = !text;
  }
  function overlay(tag, title, text, button, isHero = false) {
    $("overlayTag").textContent = tag;
    $("overlayTitle").textContent = title;
    $("overlayText").textContent = text;
    $("start").textContent = button;
    $("overlay").classList.toggle("overlay-hero", isHero);
    $("overlay").hidden = false;
  }
  function lockSetup(on) {
    for (const k of ["mode", "difficulty", "duration"]) $(k).disabled = on;
    $("setupHint").textContent = on
      ? "Match in progress. Settings unlock when it ends."
      : "Change settings before kickoff or after a match.";
  }
  function resetPitch() {
    applyArena(is2v2Mode(matchMode));
    cars = activeSlots().map(makeCar);
    ball = { x: CX, y: CY, vx: 0, vy: 0 };
    pads.forEach((p) => (p.cd = 0));
    particles = [];
    shake = 0;
    flash = 0;
  }
  function kickoff() {
    resetPitch();
    countdown = 3;
    phase = "countdown";
    announce("3");
  }
  function updateModeLabels() {
    const m = matchMode;
    const two = is2v2Mode(m);
    $("orangeName").textContent =
      m === "bot"
        ? "ORANGE / BOT"
        : m === "local"
          ? "ORANGE / P2"
          : m === "bot2v2"
            ? "ORANGE / 2 BOT"
            : "ORANGE / 2P";
    $("matchLabel").textContent =
      m === "bot"
        ? "1V1 • " + difficulty.toUpperCase() + " BOT"
        : m === "local"
          ? "1V1 • LOCAL"
          : m === "bot2v2"
            ? "2V2 • " + difficulty.toUpperCase() + " BOT"
            : "2V2 • LOCAL";
    if ($("blueScore").previousElementSibling) {
      $("blueScore").previousElementSibling.textContent = two
        ? "BLUE / 2P"
        : "BLUE / YOU";
    }
  }
  function applyRemoteSettings(newMode, newDuration) {
    if (isPad || !["ready", "over"].includes(phase)) return;
    let changed = false;
    if (VALID_MODES.includes(newMode) && $("mode").value !== newMode) {
      $("mode").value = newMode;
      matchMode = newMode;
      changed = true;
    }
    const modeNow = $("mode").value;
    const prevDur = Number($("duration").value);
    const nextDur = syncDurationSelect(
      $("duration"),
      modeNow,
      newDuration !== undefined ? newDuration : prevDur,
    );
    if (nextDur !== prevDur) changed = true;
    if (!changed) return;
    if (phase === "ready") time = nextDur;
    updateModeLabels();
    resetPitch();
    hud();
    if (typeof syncQrLayout === "function") syncQrLayout();
    connection();
    sendState();
  }
  function startMatch() {
    if (isPad) return;
    if (phase === "paused") {
      togglePause();
      return;
    }
    if (!["ready", "over"].includes(phase)) return;
    matchMode = $("mode").value;
    difficulty = $("difficulty").value;
    time = syncDurationSelect($("duration"), matchMode);
    blue = orange = 0;
    overtime = false;
    updateModeLabels();
    $("overlay").hidden = true;
    $("pause").disabled = false;
    $("pause").textContent = "Pause";
    lockSetup(true);
    kickoff();
    hud();
    sendState();
    connection();
  }
  function togglePause() {
    if (isPad) return;
    if (phase === "paused") {
      phase = priorPhase;
      $("overlay").hidden = true;
      $("pause").textContent = "Pause";
    } else if (["playing", "countdown", "goal"].includes(phase)) {
      priorPhase = phase;
      phase = "paused";
      overlay(
        "TIME OUT",
        "PAUSED",
        "Take your time. The match will resume from here.",
        "Resume →",
      );
      $("pause").textContent = "Resume";
    }
    hud();
    sendState();
  }
  function finish() {
    phase = "over";
    announce("");
    record.played++;
    record.goals += blue;
    if (blue > orange) record.wins++;
    try {
      localStorage.setItem("turbo-arena-record", JSON.stringify(record));
    } catch {}
    renderRecord();
    lockSetup(false);
    $("pause").disabled = true;
    overlay(
      "FULL TIME",
      blue > orange ? "BLUE WINS!" : orange > blue ? "ORANGE WINS!" : "DRAW!",
      `${blue} – ${orange} • ${blue === orange ? "The match ends level." : "Ready for the rematch?"}`,
      "Rematch →",
    );
    sfx("end");
    hud();
    sendState();
  }
  function scoreGoal(team) {
    if (phase !== "playing") return;
    team === "blue" ? blue++ : orange++;
    goalTeam = team;
    phase = "goal";
    goalWait = 2;
    shake = 12;
    flash = 0.65;
    burst(ball.x, ball.y, team === "blue" ? "#49e4ff" : "#ff9a51", 75, 280);
    announce(
      team.toUpperCase() + " GOAL!",
      team === "blue" ? "#49e4ff" : "#ff9a51",
    );
    sfx("goal");
    hud();
    sendState();
  }
  function sfx(type) {
    if (!sound || !audio) return;
    try {
      const t = audio.currentTime;
      const seq =
        type === "goal"
          ? [330, 440, 550, 660]
          : type === "end"
            ? [440, 330, 220]
            : type === "dash"
              ? [160, 280]
              : type === "hit"
                ? [95]
                : type === "pad"
                  ? [660, 880]
                  : [440];
      seq.forEach((f, i) => {
        const o = audio.createOscillator(),
          g = audio.createGain(),
          start = t + i * 0.09;
        o.type = type === "hit" ? "triangle" : "sine";
        o.frequency.setValueAtTime(f, start);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(
          type === "hit" ? 0.035 : 0.075,
          start + 0.01,
        );
        g.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
        o.connect(g).connect(audio.destination);
        o.start(start);
        o.stop(start + 0.13);
      });
    } catch {}
  }
  function burst(x, y, color, n, speed) {
    for (let i = 0; i < n; i++) {
      let a = Math.random() * TAU,
        v = Math.random() * speed;
      particles.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: 0.25 + Math.random() * 0.65,
        color,
        r: 1 + Math.random() * 3,
      });
    }
    if (particles.length > 300) particles.splice(0, particles.length - 300);
  }
  function clampToCorner(e, r, restitution, cornerBounce = false) {
    const cx = e.x < L + CORNER ? L + CORNER : e.x > R - CORNER ? R - CORNER : null;
    const cy = e.y < T + CORNER ? T + CORNER : e.y > B - CORNER ? B - CORNER : null;
    if (cx === null || cy === null) return false;
    const dx = e.x - cx,
      dy = e.y - cy,
      d = Math.hypot(dx, dy),
      maxD = CORNER - r;
    if (d > maxD) {
      const nx = dx / d,
        ny = dy / d;
      e.x = cx + nx * maxD;
      e.y = cy + ny * maxD;
      const vn = e.vx * nx + e.vy * ny;
      if (vn > 0) {
        const speed = Math.hypot(e.vx, e.vy);
        e.vx -= (1 + restitution) * vn * nx;
        e.vy -= (1 + restitution) * vn * ny;
        if (cornerBounce) {
          const inward = -(e.vx * nx + e.vy * ny);
          const minInward = Math.min(
            150,
            Math.max(speed * 0.35, 70 * Math.min(1, speed / 50)),
          );
          if (inward < minInward) {
            const kick = minInward - inward;
            e.vx -= kick * nx;
            e.vy -= kick * ny;
          }
        }
      }
    }
    return true;
  }
  function botInput(c) {
    const s = blank(),
      dir = c.team === "blue" ? 1 : -1,
      ownGoalX = c.team === "blue" ? L : R,
      enemyGoalX = c.team === "blue" ? R : L,
      dx = ball.x - c.x,
      dy = ball.y - c.y,
      dist = Math.hypot(dx, dy);

    // Light ball prediction so the bot intercepts moving shots instead of trailing behind.
    const predT = clamp(dist / 430, 0, 0.36);
    const pred = {
      x: clamp(ball.x + ball.vx * predT, L + BR, R - BR),
      y: clamp(ball.y + ball.vy * predT, T + BR, B - BR),
      vx: 0,
      vy: 0,
    };
    clampToCorner(pred, BR, 0);
    const bx = pred.x,
      by = pred.y;

    // 2v2 role split: closest teammate attacks, farther teammate guards behind the play.
    const mate = cars.find((o) => o.team === c.team && o.slot !== c.slot);
    const mateDist = mate
      ? Math.hypot(bx - mate.x, by - mate.y)
      : Infinity;
    const isSupport =
      !!mate &&
      dist > mateDist + 45 &&
      (c.team === "blue" ? bx > CX - 60 : bx < CX + 60);

    // Pick the clearest open target in the enemy goal mouth (dodge any defender/AFK goalie).
    const enemies = cars.filter((o) => o.team !== c.team);
    let aimY = CY;
    let bestClear = -1;
    const samples = [G1 + 26, G1 + 48, CY, G2 - 48, G2 - 26];
    for (const cy of samples) {
      const lx = enemyGoalX - bx,
        ly = cy - by,
        lenSq = lx * lx + ly * ly || 1;
      let minClear = 999;
      for (const e of enemies) {
        const t = clamp(((e.x - bx) * lx + (e.y - by) * ly) / lenSq, 0, 1);
        if (t > 0.05 && t < 0.98) {
          const px = bx + lx * t,
            py = by + ly * t;
          minClear = Math.min(minClear, Math.hypot(e.x - px, e.y - py));
        }
      }
      // Prefer open corners while breaking ties slightly toward the center.
      const score = minClear - Math.abs(cy - CY) * 0.08;
      if (score > bestClear) {
        bestClear = score;
        aimY = cy;
      }
    }

    // Check whether the ball is rolling toward our own goal and we're behind the play.
    const ballHeadingHome = ball.vx * dir < -100;
    const ownGoalSave =
      !isSupport &&
      ballHeadingHome &&
      (c.x - ball.x) * dir > -25 &&
      Math.abs(ball.x - ownGoalX) > 30;

    // Unit vector from predicted ball toward the chosen open goal target.
    let sdx = enemyGoalX - bx,
      sdy = aimY - by;
    const sLen = Math.hypot(sdx, sdy) || 1;
    sdx /= sLen;
    sdy /= sLen;

    // Check side using BOTH actual and predicted ball so we NEVER push it toward our own goal.
    const cdx = bx - c.x,
      cdy = by - c.y,
      cDist = Math.hypot(cdx, cdy) || 1;
    const ux = cdx / cDist,
      uy = cdy / cDist;
    const rawSideDot =
      ((ball.x - c.x) / (dist || 1)) * sdx +
      ((ball.y - c.y) / (dist || 1)) * sdy;
    const sideDot = Math.min(ux * sdx + uy * sdy, rawSideDot);
    const wrongSide =
      (c.x - ball.x) * dir > 4 || (c.x - bx) * dir > 4 || sideDot < 0.25;

    // Lateral perpendicular axis for swinging cleanly around the ball.
    const perpX = -sdy,
      perpY = sdx;
    const cross = (ball.x - c.x) * perpX + (ball.y - c.y) * perpY;

    let tx,
      ty,
      shouldStrike = false,
      avoidBall = false,
      saving = false;

    if (isSupport) {
      // Sweeper stays safely on the own-goal side and guards the goal lane.
      tx = clamp(ownGoalX + (bx - ownGoalX) * 0.34, L + 55, R - 55);
      ty = clamp(CY + (by - CY) * 0.55, G1 - 24, G2 + 24);
    } else if (ownGoalSave) {
      // Sprint back to the own goal line on a parallel lane to overtake and save!
      saving = true;
      const tToGoal = Math.abs((ownGoalX - ball.x) / (ball.vx || -dir));
      const interceptY = clamp(
        ball.y + ball.vy * Math.min(tToGoal, 1.2),
        G1 + 12,
        G2 - 12,
      );
      tx = ownGoalX + dir * 32;
      ty = interceptY;
      // Avoid clipping the back of the ball while sprinting home.
      if (Math.abs(c.y - ball.y) < 44 && dist < 130) {
        ty = ball.y + (ball.y < CY ? 62 : -62);
        avoidBall = dist < 62;
      }
      tx = clamp(tx, L + 24, R - 24);
      ty = clamp(ty, T + 26, B - 26);
    } else if (wrongSide) {
      // Strictly avoid pushing the ball back toward our own net!
      // Pick top or bottom bypass lane with more room from the walls.
      const topRoom = ball.y - (T + 38);
      const botRoom = B - 38 - ball.y;
      let sideSign = cross >= 0 ? -1 : 1;
      if (topRoom < 90 && botRoom > topRoom) sideSign = 1;
      else if (botRoom < 90 && topRoom > botRoom) sideSign = -1;
      // Target a bypass point tightly behind the ball on the own-goal side.
      const backX = bx - dir * 74;
      const bypassOffset = dist < 85 ? 72 : 54;
      const bypassY = by + sideSign * bypassOffset;
      tx = clamp(backX, L + 34, R - 34);
      ty = clamp(bypassY, T + 34, B - 34);
      // If very close on the wrong side, back out so we never poke the ball homeward.
      if (dist < 62) avoidBall = true;
    } else {
      // Properly behind the ball facing enemy goal!
      const shotAngle = Math.atan2(sdy, sdx);
      const headingErr = Math.abs(angleDiff(shotAngle, c.a));
      const toBallX = ball.x - c.x,
        toBallY = ball.y - c.y;
      const crossBall = Math.abs(toBallX * sdy - toBallY * sdx);
      const linedUp = sideDot > 0.78 && headingErr < 0.45 && crossBall < 16;
      if (linedUp && dist < 190) {
        shouldStrike = true;
        // Strike straight through the exact contact point along the shot ray.
        tx = ball.x + sdx * 22;
        ty = ball.y + sdy * 22;
      } else {
        // Line up onto the exact shot-line contact spot behind the ball (bends around AFK goalie!).
        const backDist = clamp(cDist * 0.36, CR + BR - 3, 76);
        tx = bx - sdx * backDist;
        ty = by - sdy * backDist;
      }
      tx = clamp(tx, L + 24, R - 24);
      ty = clamp(ty, T + 24, B - 24);
    }

    // If ball is sitting tight in front of a side wall / corner and we're behind it,
    // push it diagonally toward the enemy goal instead of straight into the wall.
    if (!isSupport && !wrongSide && (ball.y < T + 52 || ball.y > B - 52)) {
      ty = clamp(
        shouldStrike ? ball.y + (ball.y < CY ? 6 : -6) : ty,
        T + 26,
        B - 26,
      );
    }

    const target = { x: tx, y: ty, vx: 0, vy: 0 };
    clampToCorner(target, 28, 0);
    tx = target.x;
    ty = target.y;

    const targetDist = Math.hypot(tx - c.x, ty - c.y);
    const err = angleDiff(Math.atan2(ty - c.y, tx - c.x), c.a);
    const toBallErr = Math.abs(angleDiff(Math.atan2(dy, dx), c.a));

    s.left = err < -0.06;
    s.right = err > 0.06;

    // Never drive forward directly into the ball while on the wrong side!
    const rammingOwnGoal =
      avoidBall && toBallErr < 0.85 && (ball.x - c.x) * dir < 15;
    if (rammingOwnGoal) {
      s.down = true;
      s.up = false;
      // Steer nose away from the ball while reversing out.
      const awayErr = angleDiff(Math.atan2(-dy, -dx), c.a);
      s.left = awayErr > 0;
      s.right = awayErr < 0;
    } else if (isSupport && targetDist < 36) {
      const faceErr = angleDiff(Math.atan2(dy, dx), c.a);
      s.left = faceErr < -0.09;
      s.right = faceErr > 0.09;
      s.up = false;
      s.down = false;
    } else if (Math.abs(err) > 2.25 && targetDist < 170 && dist > 65) {
      s.down = true;
      s.up = false;
      s.left = err > 0;
      s.right = err < 0;
    } else {
      s.up = Math.abs(err) < 1.7;
      s.down = !s.up && Math.abs(err) > 2.45;
    }

    // Only boost when clearly lined up, safely retreating wide, or sprinting back to save.
    const safeToBoost =
      !isSupport &&
      !rammingOwnGoal &&
      !avoidBall &&
      Math.abs(err) < 0.25 &&
      (saving ||
        shouldStrike ||
        (!wrongSide && targetDist > 90) ||
        (wrongSide && dist > 135));
    s.boost =
      safeToBoost &&
      c.boost > (shouldStrike || saving ? 4 : 18) &&
      (difficulty !== "rookie" || shouldStrike);
    s.dash =
      !isSupport &&
      !rammingOwnGoal &&
      shouldStrike &&
      bestClear > CR + BR + 6 &&
      Math.abs(err) < 0.2 &&
      dist < 105 &&
      (difficulty === "elite" || (difficulty === "pro" && dist < 72));
    return s;
  }
  function moveCar(c, input, dt, isBot) {
    const difficultyScale = isBot
      ? { rookie: 0.78, pro: 0.9, elite: 1 }[difficulty]
      : 1;
    c.cool = Math.max(0, c.cool - dt);
    const speed = Math.hypot(c.vx, c.vy);
    let throttle = Number(input.up) - Number(input.down);
    let driveLimit = 305;

    if (input.stickX || input.stickY) {
      const strength = Math.min(1, Math.hypot(input.stickX, input.stickY));
      const target = Math.atan2(input.stickY, input.stickX);
      const error = angleDiff(target, c.a);
      const turnStep = (5.8 - Math.min(speed / 305, 1) * 1.8) * dt;
      c.a += clamp(error, -turnStep, turnStep);
      throttle = strength * Math.max(0.14, Math.cos(error));
      driveLimit = 80 + strength * 225;
    } else {
      const turn = Number(input.right) - Number(input.left);
      c.a +=
        turn * (2.9 + Math.min(speed / 270, 1) * 1.05) * dt * difficultyScale;
    }

    const fx = Math.cos(c.a),
      fy = Math.sin(c.a),
      sx = -fy,
      sy = fx;
    let forward = c.vx * fx + c.vy * fy;
    const side = (c.vx * sx + c.vy * sy) * Math.exp(-8 * dt);
    const boost = input.boost && c.boost > 1;
    c.boosting = boost;
    c.boost = clamp(c.boost + (boost ? -35 : 7) * dt, 0, 100);
    forward +=
      (throttle * 460 * difficultyScale + (boost ? 510 * difficultyScale : 0)) *
      dt;
    forward *= Math.exp(-(throttle || boost ? 0.65 : 1.8) * dt);
    let maxSpeed = (boost ? 470 : driveLimit) * difficultyScale;
    if (c.cool > 1)
      maxSpeed = Math.max(maxSpeed, (600 * difficultyScale * c.cool) / 1.35);
    forward = clamp(forward, -170 * difficultyScale, maxSpeed);

    if ((input.dashTap || (input.dash && !c.dashHeld)) && c.cool <= 0) {
      forward = Math.min(600, Math.max(forward, 150) + 260 * difficultyScale);
      c.cool = 1.35;
      burst(c.x, c.y, c.team === "blue" ? "#49e4ff" : "#ff9a51", 12, 120);
      if (!isBot) sfx("dash");
    }
    c.dashHeld = input.dash;
    c.vx = fx * forward + sx * side;
    c.vy = fy * forward + sy * side;
    c.x += c.vx * dt;
    c.y += c.vy * dt;

    if (!clampToCorner(c, CR, 0.45)) {
      if (c.x < L + CR || c.x > R - CR) {
        c.x = clamp(c.x, L + CR, R - CR);
        c.vx *= -0.45;
      }
      if (c.y < T + CR || c.y > B - CR) {
        c.y = clamp(c.y, T + CR, B - CR);
        c.vy *= -0.45;
      }
    }
    if (boost || speed > 340) {
      c.trail.push({ x: c.x - fx * 19, y: c.y - fy * 19, life: 0.25 });
      if (c.trail.length > 24) c.trail.shift();
    }
    for (const p of pads) {
      if (
        p.cd <= 0 &&
        c.boost < 98 &&
        Math.hypot(c.x - p.x, c.y - p.y) < 29
      ) {
        p.cd = 4;
        c.boost = Math.min(100, c.boost + 35);
        burst(p.x, p.y, "#49e4ff", 12, 90);
        if (!isBot) sfx("pad");
      }
    }
  }
  function collide(a, b, ra, rb, restitution, massA, massB, ballHit = false) {
    let dx = b.x - a.x,
      dy = b.y - a.y,
      d = Math.hypot(dx, dy),
      sum = ra + rb;
    if (d >= sum) return;
    if (d < 0.001) {
      dx = 1;
      dy = 0;
      d = 1;
    }
    const nx = dx / d,
      ny = dy / d,
      invA = 1 / massA,
      invB = 1 / massB,
      inv = invA + invB,
      over = sum - d;
    a.x -= (nx * over * invA) / inv;
    b.x += (nx * over * invB) / inv;
    a.y -= (ny * over * invA) / inv;
    b.y += (ny * over * invB) / inv;
    const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
    if (vn < 0) {
      const j = (-(1 + restitution) * vn) / inv;
      a.vx -= j * nx * invA;
      a.vy -= j * ny * invA;
      b.vx += j * nx * invB;
      b.vy += j * ny * invB;
      if (ballHit && j > 45) {
        burst(b.x, b.y, "#eafaff", 9, 100);
        shake = Math.min(5, j / 90);
        sfx("hit");
      }
    }
  }
  function ballWalls() {
    if (clampToCorner(ball, BR, 0.92, true)) return;
    if (ball.y < T + BR || ball.y > B - BR) {
      ball.y = clamp(ball.y, T + BR, B - BR);
      ball.vy *= -0.86;
    }
    const inMouth = ball.y > G1 + BR && ball.y < G2 - BR;
    if (ball.x < L + BR && !inMouth) {
      ball.x = L + BR;
      ball.vx = Math.abs(ball.vx) * 0.86;
    }
    if (ball.x > R - BR && !inMouth) {
      ball.x = R - BR;
      ball.vx = -Math.abs(ball.vx) * 0.86;
    }
    if (inMouth && ball.x < L - BR) scoreGoal("orange");
    if (inMouth && ball.x > R + BR) scoreGoal("blue");
  }
  function step(dt) {
    for (const p of particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
    }
    particles = particles.filter((p) => p.life > 0);
    shake *= Math.exp(-8 * dt);
    flash = Math.max(0, flash - dt);
    for (const c of cars) {
      for (const tr of c.trail) tr.life -= dt;
      c.trail = c.trail.filter((t) => t.life > 0);
    }
    if (phase === "countdown") {
      const old = Math.ceil(countdown);
      countdown -= dt;
      if (countdown <= 0) {
        phase = "playing";
        announce("");
        sfx("kick");
      } else if (Math.ceil(countdown) !== old) {
        announce(String(Math.ceil(countdown)));
        sfx("kick");
      }
      return;
    }
    if (phase === "goal") {
      goalWait -= dt;
      if (goalWait <= 0) {
        if (overtime || (time <= 0 && blue !== orange)) finish();
        else kickoff();
      }
      return;
    }
    if (phase !== "playing") return;
    time = Math.max(0, time - dt);
    for (const p of pads) p.cd = Math.max(0, p.cd - dt);
    for (const c of cars) {
      const bot = isBotSlot(c.slot);
      moveCar(c, bot ? botInput(c) : getInput(c.slot), dt, bot);
    }
    for (let i = 0; i < cars.length; i++) {
      for (let j = i + 1; j < cars.length; j++) {
        collide(cars[i], cars[j], CR, CR, 0.4, 2.6, 2.6);
      }
    }
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
    ball.vx *= Math.exp(-0.4 * dt);
    ball.vy *= Math.exp(-0.4 * dt);
    for (const c of cars) collide(c, ball, CR, BR, 0.88, 3.4, 1, true);
    const bs = Math.hypot(ball.vx, ball.vy);
    if (bs > 720) {
      ball.vx *= 720 / bs;
      ball.vy *= 720 / bs;
    }
    ballWalls();
    if (phase === "playing" && time <= 0) {
      if (blue !== orange || overtime) finish();
      else {
        overtime = true;
        time = 60;
        kickoff();
      }
    }
  }
  function circle(x, y, r, fill, stroke, line = 1) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = line;
      ctx.stroke();
    }
  }
  function rect(x, y, w, h, r, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
  function line(x, y, X, Y, color, width = 1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(X, Y);
    ctx.stroke();
  }
  function drawField() {
    ctx.fillStyle = "#07101d";
    ctx.fillRect(0, 0, W, H);
    for (let x = 15; x < W; x += 24) {
      const color = x < CX ? "#49e4ff" : "#ff9a51";
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.11 + 0.08 * Math.sin(x * 2.1);
      ctx.fillRect(x, 12, 13, 14);
      ctx.fillRect(x, H - 26, 13, 14);
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(L, T, R - L, B - T, CORNER);
    ctx.clip();
    ctx.fillStyle = "#0e323a";
    ctx.fillRect(L, T, R - L, B - T);
    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = i % 2 ? "#123840" : "#10313a";
      ctx.fillRect(L + (i * (R - L)) / 10, T, (R - L) / 10, B - T);
    }
    ctx.restore();
    ctx.strokeStyle = "#3f757d";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(L, T, R - L, B - T, CORNER);
    ctx.stroke();
    line(CX, T, CX, B, "#52848a", 2);
    circle(CX, CY, CENTER_R, null, "#52848a", 2);
    circle(CX, CY, 4, "#52848a");
    for (const [x, c, sign] of [
      [L, "#49e4ff", 1],
      [R, "#ff9a51", -1],
    ]) {
      ctx.fillStyle = sign === 1 ? "#163c50" : "#4a302a";
      ctx.fillRect(sign === 1 ? x - 45 : x, G1, 45, G2 - G1);
      ctx.strokeStyle = c;
      ctx.lineWidth = 3;
      ctx.strokeRect(sign === 1 ? x - 45 : x, G1, 45, G2 - G1);
      ctx.globalAlpha = 0.32;
      for (let y = G1 + 10; y < G2; y += 10) line(x, y, x - sign * 45, y, c);
      for (let dx = 8; dx < 45; dx += 8)
        line(x - sign * dx, G1, x - sign * dx, G2, c);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#49727d";
      ctx.lineWidth = 2;
      ctx.strokeRect(
        sign === 1 ? x : x - PEN_W,
        CY - PEN_H / 2,
        PEN_W,
        PEN_H,
      );
      ctx.shadowColor = c;
      ctx.shadowBlur = 10;
      ctx.strokeStyle = c;
      ctx.lineWidth = 3;
      ctx.beginPath();
      if (sign === 1) {
        ctx.moveTo(L + CORNER, T);
        ctx.arc(L + CORNER, T + CORNER, CORNER, -Math.PI / 2, Math.PI, true);
        ctx.lineTo(L, G1);
        ctx.moveTo(L, G2);
        ctx.lineTo(L, B - CORNER);
        ctx.arc(L + CORNER, B - CORNER, CORNER, Math.PI, Math.PI / 2, true);
      } else {
        ctx.moveTo(R - CORNER, T);
        ctx.arc(R - CORNER, T + CORNER, CORNER, -Math.PI / 2, 0, false);
        ctx.lineTo(R, G1);
        ctx.moveTo(R, G2);
        ctx.lineTo(R, B - CORNER);
        ctx.arc(R - CORNER, B - CORNER, CORNER, 0, Math.PI / 2, false);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
      circle(x, G1, 5, c);
      circle(x, G2, 5, c);
    }
    ctx.font = "900 26px system-ui";
    ctx.textAlign = "center";
    ctx.fillStyle = "#d5ffff12";
    ctx.fillText("TURBO-ARENA", CX, CY + 8);
    ctx.font = "700 11px system-ui";
    ctx.fillText("CAR FOOTBALL", CX, CY + 26);
    for (const p of pads) {
      ctx.save();
      const active = p.cd <= 0;
      ctx.shadowColor = "#49e4ff";
      ctx.shadowBlur = active ? 14 : 0;
      circle(
        p.x,
        p.y,
        11,
        active ? "#123f52" : "#1c2d3a",
        active ? "#49e4ff" : "#3a5060",
        2,
      );
      if (active) {
        circle(p.x, p.y, 4.5, "#e6fbff");
      }
      ctx.restore();
    }
  }
  function drawCar(c) {
    const color = c.team === "blue" ? "#49e4ff" : "#ff9a51";
    for (const t of c.trail) {
      ctx.globalAlpha = t.life * 2;
      circle(t.x, t.y, 5, color);
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.a);
    if (c.boosting) {
      const grad = ctx.createLinearGradient(-50, 0, -18, 0);
      grad.addColorStop(0, "#ffffff00");
      grad.addColorStop(0.5, color);
      grad.addColorStop(1, "#fff");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-19, -8);
      ctx.lineTo(-49 - Math.random() * 12, 0);
      ctx.lineTo(-19, 8);
      ctx.fill();
    }
    ctx.fillStyle = "#02050b";
    ctx.fillRect(-17, -17, 11, 7);
    ctx.fillRect(7, -17, 11, 7);
    ctx.fillRect(-17, 10, 11, 7);
    ctx.fillRect(7, 10, 11, 7);
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    rect(-22, -12, 44, 24, 6, color);
    ctx.shadowBlur = 0;
    rect(-7, -9, 14, 18, 4, "#112538");
    if (c.slot.endsWith("2")) {
      rect(8, -2, 12, 4, 2, "#ffffffb8");
    }
    rect(-19, -8, 8, 16, 3, "#294559");
    rect(14, -9, 5, 6, 2, "#f4ffff");
    rect(14, 3, 5, 6, 2, "#f4ffff");
    rect(-22, -10, 4, 5, 1, "#fb4566");
    rect(-22, 5, 4, 5, 1, "#fb4566");
    ctx.restore();
    ctx.font = "bold 10px system-ui";
    ctx.textAlign = "center";
    ctx.fillStyle = color;
    const label = is2v2Mode(matchMode)
      ? c.slot === "blue" && !isBotSlot(c.slot)
        ? "YOU"
        : isBotSlot(c.slot)
          ? SLOT_SHORT[c.slot] + "·BOT"
          : SLOT_SHORT[c.slot]
      : c.team === "blue"
        ? "YOU"
        : isBotSlot(c.slot)
          ? "BOT"
          : "P2";
    ctx.fillText(label, c.x, c.y - 26);
    if (c.cool > 0) {
      ctx.fillStyle = "#ffffff33";
      ctx.fillRect(c.x - 15, c.y + 23, 30, 2);
      ctx.fillStyle = color;
      ctx.fillRect(c.x - 15, c.y + 23, 30 * (1 - c.cool / 1.35), 2);
    }
  }
  function drawBall() {
    circle(ball.x + 3, ball.y + 5, BR, "#05101999");
    ctx.save();
    ctx.shadowColor = "#e1f7ff";
    ctx.shadowBlur = 12;
    const g = ctx.createRadialGradient(
      ball.x - 4,
      ball.y - 5,
      1,
      ball.x,
      ball.y,
      BR,
    );
    g.addColorStop(0, "#fff");
    g.addColorStop(1, "#91aab8");
    circle(ball.x, ball.y, BR, g, "#f4ffff", 1.5);
    ctx.shadowBlur = 0;
    ctx.translate(ball.x, ball.y);
    ctx.rotate((ball.x + ball.y) * 0.025);
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = (i * TAU) / 5 - Math.PI / 2;
      i
        ? ctx.lineTo(Math.cos(a) * 5, Math.sin(a) * 5)
        : ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
    }
    ctx.closePath();
    ctx.fillStyle = "#24394b";
    ctx.fill();
    for (let i = 0; i < 5; i++) {
      const a = (i * TAU) / 5 - Math.PI / 2;
      line(
        Math.cos(a) * 5,
        Math.sin(a) * 5,
        Math.cos(a) * 12,
        Math.sin(a) * 12,
        "#506779",
      );
    }
    ctx.restore();
  }
  function draw() {
    ctx.save();
    ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    drawField();
    for (const c of cars) drawCar(c);
    drawBall();
    for (const p of particles) {
      ctx.globalAlpha = Math.min(1, p.life * 2);
      circle(p.x, p.y, p.r, p.color);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    if (flash > 0) {
      ctx.fillStyle =
        goalTeam === "blue"
          ? `rgba(73,228,255,${flash * 0.15})`
          : `rgba(255,154,81,${flash * 0.15})`;
      ctx.fillRect(0, 0, W, H);
    }
  }
  function frame(now) {
    const dt = Math.min(0.05, (now - (lastFrame || now)) / 1000);
    lastFrame = now;
    if (phase !== "paused") {
      let rem = dt;
      while (rem > 0) {
        const part = Math.min(rem, 1 / 120);
        step(part);
        rem -= part;
      }
    }
    draw();
    if (now - lastSync > 100) {
      hud();
      sendState();
      lastSync = now;
    }
    requestAnimationFrame(frame);
  }
  function controllerUrl(team) {
    const u = new URL(location.href);
    u.search = "?mode=controller&team=" + team;
    u.hash = "";
    return u.href;
  }
  function openController(team) {
    const win = window.open(
      controllerUrl(team),
      "DualPlayTurbo" + team,
      "popup,width=490,height=760",
    );
    if (!win)
      $("copyNotice").textContent =
        "Popup blocked. Open this URL in a new window: " + controllerUrl(team);
  }
  const arenaPanel = document.querySelector(".gamepanel");
  function setSettingsOpen(open) {
    const drawer = $("settingsDrawer");
    if (!drawer) return;
    drawer.classList.toggle("open", open);
    drawer.setAttribute("aria-hidden", String(!open));
    drawer.inert = !open;
    $("drawerBackdrop").hidden = !open;
    document.body.classList.toggle("drawer-open", open);
    $("settingsBtn").setAttribute("aria-expanded", String(open));
    $("settingsBtn").classList.toggle("active", open);
  }
  function isFullscreenActive() {
    return (
      document.fullscreenElement === arenaPanel ||
      document.webkitFullscreenElement === arenaPanel ||
      arenaPanel.classList.contains("is-fullscreen")
    );
  }
  function syncFullscreen() {
    const active = isFullscreenActive();
    $("fullscreen").setAttribute("aria-pressed", String(active));
    $("fsLabel").textContent = active ? "Exit full" : "Fullscreen";
    $("fsExpand").hidden = active;
    $("fsCompress").hidden = !active;
  }
  async function toggleFullscreen() {
    if (isPad || !arenaPanel) return;
    setSettingsOpen(false);
    try {
      if (
        document.fullscreenElement === arenaPanel ||
        document.webkitFullscreenElement === arenaPanel
      ) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else if (arenaPanel.classList.contains("is-fullscreen")) {
        arenaPanel.classList.remove("is-fullscreen");
      } else if (arenaPanel.requestFullscreen) {
        await arenaPanel.requestFullscreen();
      } else if (arenaPanel.webkitRequestFullscreen) {
        arenaPanel.webkitRequestFullscreen();
      } else {
        arenaPanel.classList.add("is-fullscreen");
      }
    } catch {
      arenaPanel.classList.toggle("is-fullscreen");
    }
    syncFullscreen();
  }
  function setPadSettingsOpen(open) {
    const modal = $("padSettingsModal");
    if (!modal) return;
    modal.hidden = !open;
    $("padSettingsBackdrop").hidden = !open;
    $("padSettingsBtn").setAttribute("aria-expanded", String(open));
    $("padSettingsBtn").classList.toggle("active", open);
    if (open) {
      if (remoteState?.mode && VALID_MODES.includes(remoteState.mode)) {
        $("padMode").value = remoteState.mode;
      }
      syncDurationSelect(
        $("padDuration"),
        $("padMode").value,
        remoteState?.duration,
      );
    }
  }
  function isPadFullscreenActive() {
    return (
      document.fullscreenElement === document.documentElement ||
      document.webkitFullscreenElement === document.documentElement ||
      document.documentElement.classList.contains("pad-fullscreen")
    );
  }
  function syncPadFullscreen() {
    const active = isPadFullscreenActive();
    $("padFullscreen").setAttribute("aria-pressed", String(active));
    $("padFsExpand").hidden = active;
    $("padFsCompress").hidden = !active;
    document.documentElement.classList.toggle("pad-fullscreen", active);
  }
  async function togglePadFullscreen() {
    if (!isPad) return;
    const root = document.documentElement;
    try {
      if (
        document.fullscreenElement === root ||
        document.webkitFullscreenElement === root
      ) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else if (root.classList.contains("pad-fullscreen")) {
        root.classList.remove("pad-fullscreen");
      } else if (root.requestFullscreen) {
        await root.requestFullscreen();
      } else if (root.webkitRequestFullscreen) {
        root.webkitRequestFullscreen();
      } else {
        root.classList.add("pad-fullscreen");
      }
    } catch {
      root.classList.toggle("pad-fullscreen");
    }
    syncPadFullscreen();
  }
  if (isPad) {
    $("controller").hidden = false;
    if (phoneTicket) setupThumbstick();
    $("padTeam").textContent = SLOT_LABEL[slot] || slot.toUpperCase() + " TEAM";
    if (slotTeam(slot) === "orange") $("padTeam").style.color = "#ff9a51";
    syncDurationSelect($("padDuration"), "bot", 90);
    $("padFullscreen").onclick = togglePadFullscreen;
    for (const ev of ["fullscreenchange", "webkitfullscreenchange"])
      document.addEventListener(ev, syncPadFullscreen);
    $("padSettingsBtn").onclick = () =>
      setPadSettingsOpen($("padSettingsModal").hidden);
    $("closePadSettings").onclick = () => setPadSettingsOpen(false);
    $("donePadSettings").onclick = () => setPadSettingsOpen(false);
    $("padSettingsBackdrop").onclick = () => setPadSettingsOpen(false);
    $("padMode").onchange = () => {
      const nextMode = $("padMode").value;
      const nextDur = syncDurationSelect(
        $("padDuration"),
        nextMode,
        $("padDuration").value,
      );
      post("action", { action: "settings", mode: nextMode, duration: nextDur });
    };
    $("padDuration").onchange = () => {
      const nextDur = sanitizeDuration(
        $("padMode").value,
        $("padDuration").value,
      );
      $("padDuration").value = String(nextDur);
      post("action", {
        action: "settings",
        mode: $("padMode").value,
        duration: nextDur,
      });
    };
    document.querySelectorAll("[data-control]").forEach((b) => {
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        b.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, b.dataset.control);
        inputChanged();
      });
      const release = (e) => {
        pointers.delete(e.pointerId);
        inputChanged();
      };
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
        b.addEventListener(type, release);
    });
    $("remoteStart").onclick = () => post("action", { action: "start" });
    $("remotePause").onclick = () => post("action", { action: "pause" });
  } else {
    $("game").hidden = false;
    $("settingsBtn").hidden = false;
    $("qrQuickBtn").hidden = false;
    $("qrQuickBtn").onclick = () => {
      setSettingsOpen(true);
      $("connectSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    $("settingsBtn").onclick = () =>
      setSettingsOpen(!$("settingsDrawer").classList.contains("open"));
    $("closeSettings").onclick = () => setSettingsOpen(false);
    $("drawerBackdrop").onclick = () => setSettingsOpen(false);
    $("fullscreen").onclick = toggleFullscreen;
    for (const ev of ["fullscreenchange", "webkitfullscreenchange"])
      document.addEventListener(ev, syncFullscreen);
    renderRecord();
    $("start").onclick = startMatch;
    $("pause").onclick = togglePause;
    syncDurationSelect($("duration"), matchMode, 90);
    $("mode").onchange = () => {
      const nextMode = $("mode").value;
      const nextDur = syncDurationSelect(
        $("duration"),
        nextMode,
        $("duration").value,
      );
      if (phase === "ready" || phase === "over") {
        matchMode = nextMode;
        if (phase === "ready") time = nextDur;
        updateModeLabels();
        resetPitch();
        hud();
      }
      if (typeof syncQrLayout === "function") syncQrLayout();
      connection();
      sendState();
    };
    $("copy1").onclick = async () => {
      try {
        await navigator.clipboard.writeText(controllerUrl("blue"));
        $("copyNotice").textContent = "Link copied.";
      } catch {
        $("copyNotice").textContent = controllerUrl("blue");
      }
    };
    $("sound").onclick = async () => {
      try {
        if (!audio)
          audio = new (window.AudioContext || window.webkitAudioContext)();
        if (audio.state === "suspended") await audio.resume();
        sound = !sound;
        $("sound").textContent = "Sound: " + (sound ? "on" : "off");
        $("sound").setAttribute("aria-pressed", String(sound));
        if (sound) sfx("kick");
      } catch {
        $("sound").textContent = "Sound unavailable";
      }
    };
    $("duration").onchange = () => {
      if (phase === "ready") {
        time = sanitizeDuration(matchMode, $("duration").value);
        $("duration").value = String(time);
        hud();
      }
      sendState();
    };
    requestAnimationFrame(frame);
  }
  let syncQrLayout = null;
  function renderPairingUi(options) {
    const network = $("pairNetwork");
    const team = $("pairTeam");
    const grid = $("qrGrid");
    const toggleBtn = $("allQrToggle");
    let showAll = is2v2Mode($("mode").value);
    network.replaceChildren();
    for (const option of options) {
      network.add(
        new Option(
          option.ip + (option.name ? " (" + option.name + ")" : ""),
          option.ip,
        ),
      );
    }
    $("networkChoices").hidden = options.length < 2;
    const selected = () => options[network.selectedIndex]?.[team.value];
    function renderQrGrid() {
      grid.replaceChildren();
      const opt = options[network.selectedIndex];
      if (!opt) return;
      for (const s of ALL_SLOTS) {
        if (!opt[s]) continue;
        const card = document.createElement("div");
        card.className = "qr-card qr-" + slotTeam(s);
        const head = document.createElement("div");
        head.className = "qr-card-head";
        const dot = document.createElement("i");
        dot.id = "qrDot-" + s;
        dot.classList.toggle("online", live(s));
        const txt = document.createElement("span");
        txt.textContent = SLOT_LABEL[s];
        head.append(dot, txt);
        const img = document.createElement("img");
        img.src = opt[s].qr;
        img.alt = SLOT_LABEL[s] + " phone QR code";
        card.append(head, img);
        grid.append(card);
      }
    }
    function updateQr() {
      const current = selected();
      if (current) $("phoneQr").src = current.qr;
      renderQrGrid();
      $("copyNotice").textContent = "";
    }
    syncQrLayout = (forceAll) => {
      if (typeof forceAll === "boolean") showAll = forceAll;
      else if (is2v2Mode($("mode").value)) showAll = true;
      $("singleQrWrap").hidden = showAll;
      grid.hidden = !showAll;
      toggleBtn.setAttribute("aria-pressed", String(showAll));
      toggleBtn.textContent = showAll
        ? "Show single large QR"
        : "Show all 4 QR codes (2v2)";
    };
    toggleBtn.onclick = () => syncQrLayout(!showAll);
    if (options.length) {
      updateQr();
      $("phonePairing").hidden = false;
    }
    syncQrLayout();
    network.onchange = team.onchange = updateQr;
    $("copyPhone").onclick = async () => {
      const current = selected();
      if (!current) return;
      const { url } = current;
      try {
        await navigator.clipboard.writeText(url);
        $("copyNotice").textContent = "Phone link copied.";
      } catch {
        $("copyNotice").textContent = url;
      }
    };
  }

  function buildOnlineOptions(roomId, slotTickets) {
    const base = new URL(location.href);
    base.search = "";
    base.hash = "";
    const option = { name: "", ip: location.host };
    for (const s of ALL_SLOTS) {
      const u = new URL(base.href);
      u.search = "?mode=controller&team=" + s;
      u.hash = "p=" + roomId + "&k=" + slotTickets[s];
      option[s] = { url: u.href, qr: qrDataUrl(u.href) };
    }
    return [option];
  }

  async function setupOnlinePairing() {
    const retryBtn = $("pairRetry");
    let roomId = "ps-" + makeToken(10);
    const slotTickets = Object.fromEntries(
      ALL_SLOTS.map((s) => [s, makeToken(12)]),
    );

    const paintQr = () => {
      try {
        renderPairingUi(buildOnlineOptions(roomId, slotTickets));
      } catch {
        $("phonePairing").hidden = true;
        $("pairHint").textContent = "Could not generate QR code in this browser.";
        return false;
      }
      return true;
    };

    if (!paintQr()) return;

    async function startHost() {
      retryBtn.hidden = true;
      $("pairHint").textContent = "Starting online phone pairing…";
      socket?.close();
      try {
        await loadPeerJs();
      } catch {
        $("pairHint").textContent =
          "Could not reach pairing service. Check your internet connection and retry.";
        retryBtn.hidden = false;
        return;
      }
      connectOnlineHost(roomId, slotTickets, (status, info) => {
        if (status === "new-room") {
          roomId = info;
          paintQr();
          $("pairHint").textContent = "Refreshing QR code…";
        } else if (status === "open") {
          retryBtn.hidden = true;
          $("pairHint").textContent =
            "Scan the QR code with your phone camera to control your car live from anywhere.";
        } else if (status === "reconnecting") {
          $("pairHint").textContent = "Reconnecting phone pairing link…";
        } else if (status === "error") {
          $("pairHint").textContent =
            "Phone pairing link interrupted. Tap Reconnect phone QR to try again.";
          retryBtn.hidden = false;
        }
      });
    }

    retryBtn.onclick = startHost;
    startHost();
  }

  async function setupPhonePairing() {
    if (
      ["127.0.0.1", "localhost"].includes(location.hostname) &&
      location.protocol === "http:"
    ) {
      try {
        const response = await fetch("/pairing");
        if (response.ok) {
          const { host, options } = await response.json();
          renderPairingUi(options);
          connectNetwork(host, (status) => {
            if (status === "duplicate") $("phonePairing").hidden = true;
            else if (options.length) $("phonePairing").hidden = false;
            $("pairHint").textContent =
              status === "duplicate"
                ? "Phone play is active in another arena tab. Close that tab and reload here."
                : status === "closed"
                  ? "Live phone link lost. Make sure node script.js is running and reload this page for fresh QR codes."
                  : options.length
                    ? "Connect devices to the same Wi-Fi. Scan a slot's QR code with your phone camera."
                    : "Connect this Mac to Wi-Fi and reload to generate a QR code.";
          });
          return;
        }
      } catch {
        // Fall through to online QR pairing when no local LAN server is running.
      }
    }
    setupOnlinePairing();
  }

  if (phoneTicket) {
    if (isOnlinePad) connectOnlinePad(onlineRoom, slot, phoneTicket);
    else connectNetwork(phoneTicket);
  }
  if (!isPad) setupPhonePairing();
  post("hello");
  connection();
  setInterval(() => {
    if (isPad) post("input", { input: padInput() });
    else sendState();
    connection();
  }, 300);
}

// Optional LAN host. Run "node script.js" and open the printed address on the Mac.
function startLanHost() {
  const http = require("node:http");
  const fs = require("node:fs");
  const path = require("node:path");
  const os = require("node:os");
  const crypto = require("node:crypto");
  const port = Number(process.env.PORT || 8000);
  const slots = ["blue", "blue2", "orange", "orange2"];
  const hashKeys = { blue: "b", blue2: "b2", orange: "o", orange2: "o2" };
  const tokens = Object.fromEntries(
    ["game", ...slots].map((role) => [
      role,
      crypto.randomBytes(12).toString("base64url"),
    ]),
  );
  const streams = new Map();
  const assets = new Map(
    [
      "index.html",
      "style.css",
      "script.js",
      "vendor/qrcode.js",
      "assets/arena-hero.jpg",
    ]
      .filter((name) => fs.existsSync(path.join(__dirname, name)))
      .map((name) => [
        "/" + name,
        fs.readFileSync(path.join(__dirname, name)),
      ]),
  );
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
  };

  function pairing() {
    const options = [];
    for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
      for (const { family, internal, address: ip } of addresses) {
        if (internal || family !== "IPv4") continue;
        const option = { name, ip };
        for (const team of slots) {
          const url =
            "http://" +
            ip +
            ":" +
            port +
            "/#" +
            hashKeys[team] +
            "=" +
            tokens[team];
          option[team] = {
            url,
            qr:
              "data:image/svg+xml;base64," +
              Buffer.from(pairingQr(url)).toString("base64"),
          };
        }
        options.push(option);
      }
    }
    options.sort((a, b) => Number(b.name === "en0") - Number(a.name === "en0"));
    return { host: tokens.game, options };
  }

  function deliver(role, message) {
    streams
      .get(role)
      ?.response.write("data: " + JSON.stringify(message) + "\n\n");
  }
  function broadcast(message) {
    for (const team of slots)
      deliver(team, { ...message, id: "arena", role: "game" });
  }
  function route(role, id, message) {
    if (!message || typeof message !== "object") return;
    if (role === "game") {
      if (message.type === "state" && message.state)
        broadcast({ type: "state", state: message.state });
      return;
    }
    const from = { id, role: "controller", slot: role };
    const validModes = ["bot", "local", "bot2v2", "local2v2"];
    const validDurations = [60, 90, 180, 300, 600, 900];
    if (
      message.type === "action" &&
      ["start", "pause"].includes(message.action)
    ) {
      deliver("game", { ...from, type: "action", action: message.action });
    } else if (message.type === "action" && message.action === "settings") {
      const fields = {};
      if (validModes.includes(message.mode)) fields.mode = message.mode;
      const d = Number(message.duration);
      if (validDurations.includes(d)) fields.duration = d;
      if (Object.keys(fields).length) {
        deliver("game", {
          ...from,
          type: "action",
          action: "settings",
          ...fields,
        });
      }
    } else if (message.type === "input" && message.input) {
      const input = {};
      for (const k of ["up", "down", "left", "right", "boost", "dash"])
        input[k] = message.input[k] === true;
      for (const k of ["stickX", "stickY"]) {
        const n = message.input[k];
        input[k] = Number.isFinite(n) ? Math.max(-1, Math.min(n, 1)) : 0;
      }
      deliver("game", { ...from, type: "input", input });
    }
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    const base = "http://" + req.headers.host;
    try {
      const url = new URL(req.url, base);
      const local =
        ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
          req.socket.remoteAddress,
        ) && ["127.0.0.1", "localhost"].includes(url.hostname);
      const asset = url.pathname === "/" ? "/index.html" : url.pathname;
      if (req.method === "GET" && assets.has(asset)) {
        res
          .writeHead(200, {
            "Content-Type": mime[path.extname(asset)],
          })
          .end(assets.get(asset));
        return;
      }
      if (req.method === "GET" && url.pathname === "/pairing" && local) {
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(pairing()));
        return;
      }
      const role = Object.keys(tokens).find(
        (key) => tokens[key] === url.searchParams.get("ticket"),
      );
      const id = url.searchParams.get("id") || "";
      if (
        !role ||
        (role === "game" && !local) ||
        !/^[a-z0-9]{1,40}$/.test(id)
      ) {
        res.writeHead(403).end();
        return;
      }
      if (req.method === "GET" && url.pathname === "/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          Connection: "keep-alive",
        });
        const existing = streams.get(role);
        if (existing && existing.id !== id) {
          res.end("event: occupied\ndata: {}\n\n");
          return;
        }
        existing?.response.end();
        streams.set(role, { id, response: res });
        res.write("retry: 1000\n\n");
        if (role !== "game")
          deliver("game", {
            id,
            role: "controller",
            slot: role,
            type: "hello",
          });
        res.on("close", () => {
          if (streams.get(role)?.response !== res) return;
          streams.delete(role);
          if (role === "game") broadcast({ type: "bye" });
          else
            deliver("game", {
              id,
              role: "controller",
              slot: role,
              type: "bye",
            });
        });
        return;
      }
      if (
        req.method === "POST" &&
        url.pathname === "/send" &&
        req.headers.origin === base &&
        streams.get(role)?.id === id
      ) {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 16000) {
            res.writeHead(413).end();
            return;
          }
        }
        const messages = JSON.parse(body);
        if (!Array.isArray(messages) || messages.length > 48) {
          res.writeHead(400).end();
          return;
        }
        if (streams.get(role)?.id !== id) {
          res.writeHead(409).end();
          return;
        }
        for (const message of messages) route(role, id, message);
        res.writeHead(204).end();
        return;
      }
      res.writeHead(404).end();
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  server.on("error", (err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
  server.listen(port, "0.0.0.0", () =>
    console.log("Open http://127.0.0.1:" + port + " on the Mac."),
  );
}

// Fixed-size QR for the short ASCII pairing URL: version 3, level L, byte mode, mask 0.
function pairingQr(text) {
  const bytes = Buffer.from(text, "ascii");
  if (bytes.length > 53) throw new RangeError("Pairing URL is too long");
  const bits = [];
  function append(value, length) {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  }
  append(4, 4);
  append(bytes.length, 8);
  for (const byte of bytes) append(byte, 8);
  append(0, 4);
  const words = [];
  for (let i = 0; i < bits.length; i += 8) {
    words.push(bits.slice(i, i + 8).reduce((value, bit) => value * 2 + bit, 0));
  }
  for (let i = 0; words.length < 55; i++) words.push(i % 2 ? 17 : 236);
  function multiply(a, b) {
    let product = 0;
    while (b) {
      if (b & 1) product ^= a;
      b >>>= 1;
      a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    }
    return product;
  }
  let polynomial = [1],
    root = 1;
  for (let i = 0; i < 15; i++) {
    const next = Array(polynomial.length + 1).fill(0);
    polynomial.forEach((v, j) => {
      next[j] ^= v;
      next[j + 1] ^= multiply(v, root);
    });
    polynomial = next;
    root = multiply(root, 2);
  }
  const remainder = [...words, ...Array(15).fill(0)];
  for (let i = 0; i < words.length; i++) {
    const factor = remainder[i];
    polynomial.forEach((v, j) => {
      remainder[i + j] ^= multiply(v, factor);
    });
  }
  const data = [...words, ...remainder.slice(55)];
  const size = 29;
  const grid = Array.from({ length: size }, () => Array(size).fill(null));
  function target(cx, cy, radius, finder) {
    for (let y = -radius; y <= radius; y++)
      for (let x = -radius; x <= radius; x++) {
        const d = Math.max(Math.abs(x), Math.abs(y));
        if (grid[cy + y] && cx + x >= 0 && cx + x < size)
          grid[cy + y][cx + x] = finder ? d !== 2 && d !== 4 : d !== 1;
      }
  }
  target(3, 3, 4, true);
  target(25, 3, 4, true);
  target(3, 25, 4, true);
  target(22, 22, 2, false);
  for (let i = 8; i < size - 8; i++) grid[i][6] = grid[6][i] = i % 2 === 0;
  const format = 0x77c4;
  const formatBit = (i) => Boolean((format >> i) & 1);
  for (let i = 0; i < 15; i++) {
    if (i < 8) grid[8][size - i - 1] = formatBit(i);
    else grid[size - 15 + i][8] = formatBit(i);
    if (i < 6) grid[i][8] = formatBit(i);
    else if (i < 8) grid[i + 1][8] = formatBit(i);
    else if (i === 8) grid[8][7] = formatBit(i);
    else grid[8][14 - i] = formatBit(i);
  }
  grid[size - 8][8] = true;
  let cursor = 0,
    up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right--;
    for (let step = 0; step < size; step++) {
      const y = up ? size - step - 1 : step;
      for (let x = right; x >= right - 1; x--) {
        if (grid[y][x] !== null) continue;
        const raw = (data[cursor >> 3] >> (7 - (cursor % 8))) & 1;
        grid[y][x] = Boolean(raw ^ ((x + y) % 2 === 0));
        cursor++;
      }
    }
    up = !up;
  }
  const paths = [];
  grid.forEach((row, y) =>
    row.forEach((on, x) => {
      if (on) paths.push("M" + (x + 4) + " " + (y + 4) + "h1v1h-1z");
    }),
  );
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 37 37" shape-rendering="crispEdges"><rect width="37" height="37" fill="white"/><path d="' +
    paths.join("") +
    '"/></svg>'
  );
}
