"use strict";
// Browser entry point and optional dependency-free local phone host.
if (typeof window === "undefined") startLanHost();
else startBrowserGame();

function normalizeCarColor(raw) {
  if (typeof raw !== "string") return null;
  const digits = raw.trim().replace(/^#/, "");
  return /^[0-9a-f]{6}$/i.test(digits) ? "#" + digits.toUpperCase() : null;
}

function readCarColorEdit(message) {
  const color = normalizeCarColor(message.color);
  const { request, format } = message;
  if (
    color &&
    (format === "1v1" || format === "2v2") &&
    typeof request === "string" &&
    /^[a-z0-9]{1,16}-\d{1,10}$/.test(request)
  ) {
    return { color, request, format };
  }
  return null;
}

function startBrowserGame() {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const ALL_SLOTS = ["blue", "blue2", "orange", "orange2"];
  const HASH_KEYS = { blue: "b", blue2: "b2", orange: "o", orange2: "o2" };
  const SLOT_COLOR = {
    blue: "#49e4ff",
    blue2: "#5c7cff",
    orange: "#ff9a51",
    orange2: "#ff4f33",
  };
  const PLAYER_ID = { blue: "P1", blue2: "P2", orange: "P3", orange2: "P4" };
  const TEAM_COLOR = { blue: "#49e4ff", orange: "#ff9a51" };
  const DEFAULT_2V2_COLORS = {
    blue: "#316BFF",
    blue2: "#00E5FF",
    orange: "#FF364F",
    orange2: "#FF9B24",
  };
  const CAR_COLOR_PROFILES = {
    "1v1": {
      slots: ["blue", "orange"],
      defaults: { blue: DEFAULT_2V2_COLORS.blue, orange: DEFAULT_2V2_COLORS.orange },
      storageKey: "turbo-arena-car-colors-1v1",
    },
    "2v2": {
      slots: ALL_SLOTS,
      defaults: DEFAULT_2V2_COLORS,
      storageKey: "turbo-arena-car-colors",
    },
  };
  const CAR_PALETTE = [
    ["Electric Blue", DEFAULT_2V2_COLORS.blue],
    ["Cyan", DEFAULT_2V2_COLORS.blue2],
    ["Red", DEFAULT_2V2_COLORS.orange],
    ["Orange", DEFAULT_2V2_COLORS.orange2],
    ["Gold", "#F8E236"],
    ["Lime", "#9BEA49"],
    ["Emerald", "#13C483"],
    ["Teal", "#008787"],
    ["Violet", "#824CFF"],
    ["Magenta", "#E338C7"],
    ["Pink", "#FF91C1"],
    ["Lavender", "#BEADFF"],
    ["Ice", "#E7F3FF"],
    ["Slate", "#64758F"],
    ["Navy", "#213567"],
    ["Copper", "#AD5839"],
  ];
  const slotTeam = (s) => (s.startsWith("orange") ? "orange" : "blue");
  const slotColor = (s) => SLOT_COLOR[s] || "#49e4ff";
  const is2v2Mode = (m) => m === "bot2v2" || m === "local2v2";
  const carFormat = (mode) => (is2v2Mode(mode) ? "2v2" : "1v1");
  const playerId = (s, format) => (format === "1v1" && s === "orange" ? "P2" : PLAYER_ID[s]);
  const isLocalMode = (m) => m === "local" || m === "local2v2";
  const VALID_MODES = ["bot", "local", "bot2v2", "local2v2"];
  const VALID_DIFFICULTIES = ["rookie", "pro", "elite"];
  const VALID_GFX = ["low", "medium", "high"];
  function cleanName(raw) {
    if (typeof raw !== "string") return "";
    return raw
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 14);
  }
  const slotNames = {};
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
  const carColorsByFormat = {
    "1v1": loadCarColors(CAR_COLOR_PROFILES["1v1"]),
    "2v2": loadCarColors(CAR_COLOR_PROFILES["2v2"]),
  };
  const carColorReplies = {};
  let refreshCarEditor = () => {};
  let keyboardCar = null;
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
  const stick = { pointer: null, x: 0, y: 0, timer: null, lastSent: 0 };
  const inputTimeout = 300;
  const HEARTBEAT_MS = 50;
  const INPUT_SEND_INTERVAL_MS = 8;
  const INPUT_BUFFER_LIMIT = 8192;
  const STATE_BUFFER_LIMIT = 16384;
  const networkPeers = new Set();
  const perf = {
    fps: 60,
    frameMs: 0,
    fpsFrames: 0,
    fpsStart: 0,
    rtt: null,
    lastRtt: null,
    jitter: 0,
    queueBytes: 0,
    stalePackets: 0,
    inputDelayMs: 0,
    pingSeq: 0,
    lastHudAt: 0,
    showHud: false,
  };
  let lastGame = 0,
    remoteState = null,
    socket = null,
    leaving = false,
    inputSeq = 0,
    dashSeq = 0,
    prevDashPressed = false,
    connDirty = false,
    lastConnDomAt = 0,
    lastStatePushAt = 0;

  function post(type, extra = {}) {
    channel?.postMessage({ type, id, role, slot, ...extra });
    socket?.send({ type, ...extra });
  }

  function colorLab(hex) {
    // OKLab separates colors by perceived lightness and hue.
    const [r, g, b] = [1, 3, 5].map((offset) => {
      const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const l = Math.cbrt(0.41222147 * r + 0.53633254 * g + 0.05144599 * b);
    const m = Math.cbrt(0.21190350 * r + 0.68069955 * g + 0.10739696 * b);
    const s = Math.cbrt(0.08830246 * r + 0.28171884 * g + 0.62997870 * b);
    return [
      0.21045426 * l + 0.79361779 * m - 0.00407205 * s,
      1.97799850 * l - 2.42859221 * m + 0.45059371 * s,
      0.02590404 * l + 0.78277177 * m - 0.80867577 * s,
    ];
  }

  function carColorConflict(colors, selected, color) {
    const [l, a, b] = colorLab(color);
    return Object.keys(colors).find((s) => {
      if (s === selected || !colors[s]) return false;
      const [otherL, otherA, otherB] = colorLab(colors[s]);
      return Math.hypot(l - otherL, a - otherA, b - otherB) < 0.11;
    }) || null;
  }

  function loadCarColors({ slots, defaults, storageKey }) {
    if (!isPad) {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        const colors = Object.fromEntries(
          slots.map((s) => [s, normalizeCarColor(saved?.[s])]),
        );
        if (slots.every((s) => colors[s] && !carColorConflict(colors, s, colors[s]))) {
          return colors;
        }
      } catch {}
    }
    return { ...defaults };
  }

  function saveCarColors(format, colors) {
    const { slots, storageKey } = CAR_COLOR_PROFILES[format];
    if (slots.every((s) => carColorsByFormat[format][s] === colors[s])) return;
    carColorsByFormat[format] = colors;
    try {
      localStorage.setItem(storageKey, JSON.stringify(colors));
    } catch {}
    refreshCarEditor();
  }

  function randomCarColor(colors, selected) {
    const choices = CAR_PALETTE.map(([, color]) => color).filter(
      (color) => color !== colors[selected] && !carColorConflict(colors, selected, color),
    );
    return choices[Math.floor(Math.random() * choices.length)];
  }

  function setupCarEditor() {
    const root = $(isPad ? "padCarCustomization" : "gameCarCustomization");
    root.append($("carCustomizationEditor").content.cloneNode(true));
    const get = (selector) => root.querySelector(selector);
    const slots = get(".car-slots");
    const previewCard = get(".car-preview");
    const preview = get("canvas").getContext("2d");
    const player = get(".car-preview-player");
    const team = get(".car-preview-team");
    const controls = get("fieldset");
    const swatches = get(".car-swatches");
    const picker = get('input[type="color"]');
    const hex = get('input[type="text"]');
    const status = get(".car-color-status");
    const reset = get(".car-reset");
    const randomize = get(".car-randomize");
    const slotButtons = new Map();
    const swatchButtons = new Map();
    let selected = isPad ? slot : "blue";
    let shownFormat = null;
    let shownColor = null;
    let pending = null;
    let sequence = 0;
    let wasOnline = false;
    const currentFormat = () => carFormat(isPad ? remoteState?.mode : matchMode);
    const currentColors = (format) =>
      (isPad ? remoteState?.carColors : carColorsByFormat[format]) ||
      CAR_COLOR_PROFILES[format].defaults;

    function previewColor(color) {
      preview.clearRect(0, 0, 240, 136);
      preview.save();
      preview.translate(120, 68);
      preview.scale(3, 3);
      drawCarBody(preview, selected, color, true);
      preview.restore();
    }

    function showColor(color) {
      hex.value = picker.value = color;
      previewColor(color);
      for (const [value, button] of swatchButtons)
        button.setAttribute("aria-pressed", String(color === value));
    }

    function showConflict(conflict, format) {
      status.textContent = "Too close to " + playerId(conflict, format) + "’s color. Choose another.";
    }

    function commit(color) {
      if (isPad && controls.disabled) return;
      if (!color) {
        status.textContent = "Enter a six-digit HEX color, such as #316BFF.";
        return;
      }
      const format = currentFormat();
      const colors = currentColors(format);
      const conflict = carColorConflict(colors, selected, color);
      if (conflict) {
        showColor(colors[selected]);
        showConflict(conflict, format);
        return;
      }
      showColor(color);
      if (color === colors[selected]) {
        status.textContent = "This color is already selected.";
        return;
      }
      if (isPad) {
        const request = id + "-" + ++sequence;
        pending = { request, at: Date.now() };
        controls.disabled = true;
        status.textContent = "Applying color…";
        post("action", { action: "car-color", color, request, format });
      } else {
        saveCarColors(format, { ...colors, [selected]: color });
        status.textContent = playerId(selected, format) + " color saved.";
        sendState(true);
      }
    }

    function pickSlot(s) {
      selected = s;
      shownColor = null;
      status.textContent = "";
      refreshCarEditor(wasOnline);
    }

    slots.hidden = isPad;
    if (!isPad) {
      for (const s of ALL_SLOTS) {
        const button = document.createElement("button");
        button.type = "button";
        button.onclick = () => pickSlot(s);
        slots.append(button);
        slotButtons.set(s, button);
      }
    } else {
      reset.textContent = "Reset my color";
      randomize.textContent = "Randomize my color";
    }
    for (const [name, color] of CAR_PALETTE) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "car-swatch";
      button.style.setProperty("--swatch", color);
      button.title = name + " " + color;
      button.setAttribute("aria-label", button.title);
      button.onclick = () => commit(color);
      swatches.append(button);
      swatchButtons.set(color, button);
    }
    picker.oninput = () => {
      hex.value = picker.value.toUpperCase();
      previewColor(hex.value);
    };
    picker.onchange = () => commit(normalizeCarColor(picker.value));
    hex.oninput = () => {
      const color = normalizeCarColor(hex.value);
      if (color) {
        picker.value = color;
        previewColor(color);
      }
    };
    get("form").onsubmit = (event) => {
      event.preventDefault();
      commit(normalizeCarColor(hex.value));
    };
    reset.onclick = () => {
      const format = currentFormat();
      const { defaults } = CAR_COLOR_PROFILES[format];
      if (isPad) return commit(defaults[selected]);
      saveCarColors(format, { ...defaults });
      showColor(defaults[selected]);
      status.textContent = "Default colors restored.";
      sendState(true);
    };
    randomize.onclick = () => {
      const format = currentFormat();
      const colors = currentColors(format);
      if (isPad) {
        const color = randomCarColor(colors, selected);
        if (color) commit(color);
        else status.textContent = "No distinct preset is available. Try a custom HEX color.";
        return;
      }
      const next = { ...colors };
      for (const s of CAR_COLOR_PROFILES[format].slots)
        next[s] = randomCarColor(next, s) || next[s];
      saveCarColors(format, next);
      showColor(next[selected]);
      status.textContent = "Car colors randomized.";
      sendState(true);
    };

    refreshCarEditor = (online = false) => {
      const format = currentFormat();
      const profile = CAR_COLOR_PROFILES[format];
      if (shownFormat !== format) {
        shownFormat = format;
        shownColor = null;
        pending = null;
        status.textContent = "";
        if (isPad) updatePadHeader();
        else if (!profile.slots.includes(selected)) selected = profile.slots[0];
      }
      const colors = currentColors(format);
      const color = colors[selected];
      if (isPad) {
        const chip = $("padCarColor");
        const active = profile.slots.includes(selected);
        const ready = online && active && !!remoteState?.carColors?.[selected];
        if (chip.hidden === ready) chip.hidden = !ready;
        if (previewCard.hidden === active) previewCard.hidden = !active;
        if (controls.hidden === active) controls.hidden = !active;
        if (pending) {
          const reply = remoteState?.carColorReplies?.[slot];
          if (reply?.request === pending.request) {
            if (reply.conflict) showConflict(reply.conflict, format);
            else status.textContent = "Car color saved.";
          } else if (ready && Date.now() - pending.at < 2500) {
            return;
          } else {
            status.textContent = "Color change unconfirmed. Try again when connected.";
          }
          pending = null;
          shownColor = null;
        }
        if (controls.disabled === ready) controls.disabled = !ready;
        if (!ready) {
          const message = online && !active
            ? "Your controller slot is available in 2v2 matches."
            : "Connect to the arena to edit your color.";
          if (status.textContent !== message) status.textContent = message;
        } else if (!wasOnline) status.textContent = "";
        wasOnline = ready;
        if (ready && chip.title !== color) {
          chip.style.setProperty("--swatch", color);
          chip.title = color;
          chip.setAttribute("role", "img");
          chip.setAttribute("aria-label", "Your car color " + color);
        }
      }
      if (color && shownColor !== color) {
        shownColor = color;
        const label = playerId(selected, format);
        player.textContent = isPad ? "▾ Your car · " + label : label;
        const side = slotTeam(selected);
        team.dataset.team = side;
        team.textContent = side === "blue" ? "Blue team" : "Orange team";
        showColor(color);
      }
      for (const [s, button] of slotButtons) {
        button.hidden = !profile.slots.includes(s);
        if (button.hidden) continue;
        const label = playerId(s, format);
        button.textContent = label;
        button.setAttribute("aria-label", "Player " + label.slice(1));
        button.style.setProperty("--swatch", colors[s]);
        button.setAttribute("aria-pressed", String(s === selected));
      }
    };
    pickSlot(selected);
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
  const _kbBuf = {
    blue: blank(),
    blue2: blank(),
    orange: blank(),
    orange2: blank(),
  };
  const keyboard = (team) => {
    const out = _kbBuf[team] || (_kbBuf[team] = blank());
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      out[k] = held.has(team + ":" + k);
    }
    return out;
  };
  function padInput() {
    const kb = keyboard("blue");
    const input = {
      up: kb.up,
      down: kb.down,
      left: kb.left,
      right: kb.right,
      boost: kb.boost,
      dash: kb.dash,
      stickX: 0,
      stickY: 0,
    };
    for (const control of pointers.values()) input[control] = true;
    if (phoneTicket) {
      input.stickX = stick.x;
      input.stickY = stick.y;
    }
    return input;
  }

  function sendPadInput(force = false) {
    if (stick.timer !== null) {
      clearTimeout(stick.timer);
      stick.timer = null;
    }
    const input = padInput();
    const dashEdge = input.dash && !prevDashPressed;
    if (dashEdge) dashSeq++;
    prevDashPressed = input.dash;
    const isUrgent = force || dashEdge;
    stick.lastSent = performance.now();
    post("input", {
      input,
      seq: ++inputSeq,
      dashSeq,
      t: Date.now(),
      urgent: isUrgent,
    });
  }

  function scheduleStickSend() {
    const elapsed = performance.now() - stick.lastSent;
    if (elapsed >= INPUT_SEND_INTERVAL_MS) {
      sendPadInput(false);
    } else if (stick.timer === null) {
      stick.timer = setTimeout(
        () => sendPadInput(false),
        INPUT_SEND_INTERVAL_MS - elapsed,
      );
    }
  }

  const PAD_PREF_KEY = "turbo-arena-pad-prefs-" + slot;
  const defaultPadPrefs = () => ({
    name: "",
    sensitivity: 1,
    stickSize: 1,
    btnSize: 1,
    positions: {
      stick: { x: 0, y: 0 },
      boost: { x: 0, y: 0 },
      dash: { x: 0, y: 0 },
    },
  });
  let padPrefs = defaultPadPrefs();
  try {
    const raw = JSON.parse(localStorage.getItem(PAD_PREF_KEY) || "null");
    if (raw && typeof raw === "object") {
      padPrefs.name = cleanName(raw.name);
      if (Number.isFinite(raw.sensitivity))
        padPrefs.sensitivity = Math.max(0.5, Math.min(2, raw.sensitivity));
      if (Number.isFinite(raw.stickSize))
        padPrefs.stickSize = Math.max(0.7, Math.min(1.35, raw.stickSize));
      if (Number.isFinite(raw.btnSize))
        padPrefs.btnSize = Math.max(0.7, Math.min(1.35, raw.btnSize));
      if (raw.positions && typeof raw.positions === "object") {
        for (const k of ["stick", "boost", "dash"]) {
          const p = raw.positions[k];
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
            padPrefs.positions[k] = {
              x: Math.max(-240, Math.min(240, p.x)),
              y: Math.max(-200, Math.min(200, p.y)),
            };
          }
        }
      }
    }
  } catch {}
  function savePadPrefs() {
    try {
      localStorage.setItem(PAD_PREF_KEY, JSON.stringify(padPrefs));
    } catch {}
  }
  function updatePadHeader() {
    const format = carFormat(remoteState?.mode);
    const active = CAR_COLOR_PROFILES[format].slots.includes(slot);
    const label = active ? playerId(slot, format) : "2V2 SLOT";
    const base = label + " · " + slotTeam(slot).toUpperCase();
    $("padTeam").textContent = padPrefs.name
      ? padPrefs.name.toUpperCase() + " · " + base
      : base;
  }
  function applyPadLayout() {
    if (!isPad) return;
    const stickEl = phoneTicket ? $("analogSteering") : $("digitalSteering");
    const boostEl = document.querySelector('[data-control="boost"]');
    const dashEl = document.querySelector('[data-control="dash"]');
    const sp = padPrefs.positions.stick;
    const bp = padPrefs.positions.boost;
    const dp = padPrefs.positions.dash;
    if (stickEl) {
      stickEl.style.transform = `translate(${sp.x}px, ${sp.y}px) scale(${padPrefs.stickSize})`;
      stickEl.style.transformOrigin = "center";
    }
    if (boostEl) {
      boostEl.style.transform = `translate(${bp.x}px, ${bp.y}px) scale(${padPrefs.btnSize})`;
      boostEl.style.transformOrigin = "center";
    }
    if (dashEl) {
      dashEl.style.transform = `translate(${dp.x}px, ${dp.y}px) scale(${padPrefs.btnSize})`;
      dashEl.style.transformOrigin = "center";
    }
  }
  let editingLayout = false;
  function setLayoutEditMode(on) {
    editingLayout = on;
    document.body.classList.toggle("editing-layout", on);
    $("layoutEditBar").hidden = !on;
    if (on) {
      clearInput();
      setPadSettingsOpen(false);
    }
  }
  function resetPadLayout() {
    const keepName = padPrefs.name;
    padPrefs = defaultPadPrefs();
    padPrefs.name = keepName;
    savePadPrefs();
    syncPadPrefInputs();
    applyPadLayout();
  }
  function syncPadPrefInputs() {
    if (!$("padSensitivity")) return;
    $("padName").value = padPrefs.name;
    $("padSensitivity").value = String(padPrefs.sensitivity);
    $("padSensVal").textContent = padPrefs.sensitivity.toFixed(2).replace(/\.?0+$/, "") + "×";
    $("padStickSize").value = String(padPrefs.stickSize);
    $("padStickSizeVal").textContent = Math.round(padPrefs.stickSize * 100) + "%";
    $("padBtnSize").value = String(padPrefs.btnSize);
    $("padBtnSizeVal").textContent = Math.round(padPrefs.btnSize * 100) + "%";
  }
  function setupLayoutDrag(el, key) {
    if (!el) return;
    let dragId = null;
    let startX = 0,
      startY = 0,
      origX = 0,
      origY = 0;
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (!editingLayout) return;
        e.preventDefault();
        e.stopPropagation();
        dragId = e.pointerId;
        el.setPointerCapture(dragId);
        startX = e.clientX;
        startY = e.clientY;
        origX = padPrefs.positions[key].x;
        origY = padPrefs.positions[key].y;
      },
      true,
    );
    el.addEventListener(
      "pointermove",
      (e) => {
        if (!editingLayout || e.pointerId !== dragId) return;
        e.preventDefault();
        e.stopPropagation();
        padPrefs.positions[key].x = Math.round(
          Math.max(-240, Math.min(240, origX + (e.clientX - startX))),
        );
        padPrefs.positions[key].y = Math.round(
          Math.max(-200, Math.min(200, origY + (e.clientY - startY))),
        );
        applyPadLayout();
      },
      true,
    );
    const end = (e) => {
      if (e.pointerId !== dragId) return;
      dragId = null;
      savePadPrefs();
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      el.addEventListener(type, end, true);
    }
  }
  function inputChanged() {
    if (!isPad || editingLayout) return;
    const input = padInput();
    document.querySelectorAll("[data-control]").forEach((button) => {
      button.classList.toggle("pressed", input[button.dataset.control]);
    });
    sendPadInput(true);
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
    document.documentElement.style.setProperty(
      "--stick-accent",
      slotColor(slot),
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
      const sens = padPrefs.sensitivity || 1;
      const scaledMag = Math.min(
        1,
        ((magnitude - deadZone) / (1 - deadZone)) * sens,
      );
      const gain = magnitude > deadZone ? scaledMag / magnitude : 0;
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
      sendPadInput(true);
    });

    control.addEventListener("pointermove", (event) => {
      if (stick.pointer !== event.pointerId) return;
      move(event);
      // Transmit promptly (capped ~125Hz) with trailing flush for the latest thumbstick position.
      scheduleStickSend();
    });

    const release = (event) => {
      if (stick.pointer !== event.pointerId) return;
      resetStick();
      sendPadInput(true);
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
      if (!isPad) keyboardCar = a[0];
      held.add(a.join(":"));
      inputChanged();
    } else if (!e.repeat && e.key.toLowerCase() === "p") {
      if (isPad) post("action", { action: "pause" });
      else togglePause();
    } else if (!e.repeat && !isPad && e.key.toLowerCase() === "f") {
      toggleFullscreen();
    } else if (!e.repeat && !isPad && e.key.toLowerCase() === "g") {
      togglePerfHud();
    } else if (e.key === "Escape" && !isPad) {
      setSettingsOpen(false);
    } else if (e.key === "Escape" && isPad) {
      if (editingLayout) setLayoutEditMode(false);
      else setPadSettingsOpen(false);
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
      refreshCarEditor(online);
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
        $("padDifficulty").disabled = !canEdit;
        $("padDuration").disabled = !canEdit;
        $("padGraphics").disabled = !online;
        $("padSoundToggle").disabled = !online;
        $("padPerfToggle").disabled = !online;
        $("padSettingsHint").textContent = !online
          ? "Connect to the arena to change match settings."
          : canEdit
            ? "Changes apply to the arena right away."
            : "Match in progress. Mode, difficulty & duration unlock after full time.";
        if (remoteState) {
          const modalHidden = $("padSettingsModal").hidden;
          const active = document.activeElement;
          if (
            (modalHidden || active !== $("padMode")) &&
            VALID_MODES.includes(remoteState.mode)
          ) {
            $("padMode").value = remoteState.mode;
          }
          if (
            (modalHidden || active !== $("padDifficulty")) &&
            VALID_DIFFICULTIES.includes(remoteState.difficulty)
          ) {
            $("padDifficulty").value = remoteState.difficulty;
          }
          if (modalHidden || active !== $("padDuration")) {
            syncDurationSelect(
              $("padDuration"),
              $("padMode").value,
              remoteState.duration,
            );
          }
          if (
            (modalHidden || active !== $("padGraphics")) &&
            VALID_GFX.includes(remoteState.graphics)
          ) {
            $("padGraphics").value = remoteState.graphics;
          }
          const sndOn = !!remoteState.sound;
          $("padSoundToggle").setAttribute("aria-pressed", String(sndOn));
          $("padSoundToggle").textContent = "Sound: " + (sndOn ? "on" : "off");
          const hudOn = !!remoteState.perfHud;
          $("padPerfToggle").setAttribute("aria-pressed", String(hudOn));
          $("padPerfToggle").textContent = "Perf HUD: " + (hudOn ? "on" : "off");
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
    const now = Date.now();
    if (isPad) {
      let formatChanged = false;
      if (message.type === "ping") {
        socket?.send({ type: "pong", t: message.t, seq: message.seq });
        return;
      }
      if (message.type === "state") {
        lastGame = now;
        formatChanged = carFormat(message.state?.mode) !== carFormat(remoteState?.mode);
        remoteState = message.state;
        connDirty = true;
      } else if (message.type === "hello") {
        lastGame = now;
        sendPadInput(true);
        connDirty = true;
      } else if (message.type === "bye") {
        lastGame = 0;
        connection();
        return;
      }
      if (formatChanged || now - lastConnDomAt >= 150) {
        lastConnDomAt = now;
        connDirty = false;
        connection();
      }
      return;
    }

    if (message.type === "pong" && Number.isFinite(message.t)) {
      const sample = performance.now() - message.t;
      if (sample >= 0 && sample < 5000) {
        if (perf.lastRtt !== null) {
          const diff = Math.abs(sample - perf.lastRtt);
          perf.jitter += (diff - perf.jitter) / 16;
        }
        perf.lastRtt = sample;
        perf.rtt = perf.rtt === null ? sample : perf.rtt * 0.72 + sample * 0.28;
      }
      return;
    }

    if (message.type === "bye") {
      peers.delete(message.id);
      networkPeers.delete(message.id);
      connection();
      return;
    }

    let isNew = false;
    let peer = peers.get(message.id);
    if (!peer) {
      peer = {
        slot: message.slot,
        input: blank(),
        inputAt: 0,
        inputPerfAt: 0,
        lastSeq: -1,
        lastDashSeq: 0,
        dashTapAt: 0,
        time: now,
      };
      peers.set(message.id, peer);
      isNew = true;
    }
    peer.time = now;
    if (message.type === "input" && message.input) {
      const seq = message.seq;
      if (Number.isFinite(seq)) {
        if (seq <= peer.lastSeq) {
          perf.stalePackets++;
          return;
        }
        peer.lastSeq = seq;
      }
      const dSeq = message.dashSeq;
      if (Number.isFinite(dSeq) && dSeq > peer.lastDashSeq) {
        if (phase === "playing") peer.dashTapAt = now;
        peer.lastDashSeq = dSeq;
      } else if (
        network &&
        !Number.isFinite(dSeq) &&
        message.input.dash &&
        !peer.input.dash &&
        phase === "playing"
      ) {
        peer.dashTapAt = now;
      }
      peer.input = message.input;
      peer.inputAt = now;
      peer.inputPerfAt = performance.now();
    } else if (message.type === "hello") {
      peer.lastSeq = -1;
      peer.lastDashSeq = 0;
      sendState(true);
      isNew = true;
    } else if (message.type === "action") {
      if (message.action === "start") startMatch();
      if (message.action === "pause") togglePause();
      if (message.action === "settings")
        applyRemoteSettings(message, message.slot);
      if (message.action === "car-color" && message.role === "controller") {
        const edit = readCarColorEdit(message);
        const format = carFormat(matchMode);
        if (
          edit?.format === format &&
          peer.slot === message.slot &&
          CAR_COLOR_PROFILES[format].slots.includes(peer.slot)
        ) {
          const colors = carColorsByFormat[format];
          const conflict = carColorConflict(colors, peer.slot, edit.color);
          carColorReplies[peer.slot] = { request: edit.request, conflict };
          if (!conflict) saveCarColors(format, { ...colors, [peer.slot]: edit.color });
          sendState(true);
        }
      }
    }
    if (network) networkPeers.add(message.id);
    if (isNew) {
      lastConnDomAt = now;
      connDirty = false;
      connection();
    } else {
      connDirty = true;
    }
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
        const batch = pending.splice(0, 8);
        await fetch("/send?" + query, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(batch),
        });
      } catch {
        // The next 50ms heartbeat restores the latest input or scoreboard after a dropped request.
      } finally {
        busy = false;
        perf.queueBytes = pending.length * 128;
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
          !message.urgent &&
          last?.type === "input" &&
          !last.urgent &&
          last.input.dash === message.input.dash &&
          last.input.boost === message.input.boost;
        if (mergeInput || (message.type === "state" && last?.type === "state"))
          pending.pop();
        if (pending.length >= 8) {
          // Drop oldest non-urgent continuous input first so button edges & actions survive.
          const idx = pending.findIndex(
            (m) => m.type === "input" && !m.urgent,
          );
          if (idx >= 0) pending.splice(idx, 1);
          else pending.shift();
        }
        pending.push(message);
        perf.queueBytes = pending.length * 128;
        flush();
      },
    };
    events.onopen = () => {
      onStatus("open");
      if (isPad) {
        if (padPrefs.name)
          post("action", { action: "settings", name: padPrefs.name });
        sendPadInput(true);
      } else sendState(true);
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

  function getBufferedAmount(conn) {
    try {
      return conn?.dataChannel?.bufferedAmount || 0;
    } catch {
      return 0;
    }
  }

  function connectOnlineHost(roomId, slotTickets, onStatus = () => {}) {
    const slotConns = new Map();
    let peer = null;
    let closed = false;
    let retriedId = false;
    let pingTimer = null;

    const sendReliable = (entry, message) => {
      const c = entry?.ctrl || entry?.input;
      if (!c?.open) return;
      if (message.type === "state" && getBufferedAmount(c) > STATE_BUFFER_LIMIT)
        return;
      try {
        c.send(message);
      } catch {}
    };

    const sendAll = (message) => {
      let maxBuf = 0;
      for (const entry of slotConns.values()) {
        const c = entry.ctrl || entry.input;
        if (c?.open) maxBuf = Math.max(maxBuf, getBufferedAmount(c));
        sendReliable(entry, message);
      }
      perf.queueBytes = maxBuf;
    };

    const sendPing = () => {
      if (closed || !slotConns.size) return;
      const msg = { type: "ping", t: performance.now(), seq: ++perf.pingSeq };
      let maxBuf = 0;
      for (const entry of slotConns.values()) {
        // Probe the fast unreliable input channel when available so RTT reflects true control path.
        const c = entry.input?.open ? entry.input : entry.ctrl;
        if (!c?.open) continue;
        const buf = getBufferedAmount(c);
        if (buf > maxBuf) maxBuf = buf;
        if (buf > INPUT_BUFFER_LIMIT) continue;
        try {
          c.send(msg);
        } catch {}
      }
      perf.queueBytes = maxBuf;
    };

    const closeAll = () => {
      closed = true;
      clearInterval(pingTimer);
      for (const entry of slotConns.values()) {
        try {
          entry.ctrl?.close();
        } catch {}
        try {
          entry.input?.close();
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
        if (closed || !message) return;
        if (message.type === "state") {
          sendAll({
            type: "state",
            id: "arena",
            role: "game",
            state: message.state,
          });
        }
      },
    };

    pingTimer = setInterval(sendPing, 1000);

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
        const kind = meta.kind === "input" ? "input" : "ctrl";
        if (!ALL_SLOTS.includes(peerSlot) || ticket !== slotTickets[peerSlot]) {
          conn.on("open", () => conn.close());
          return;
        }
        const existing = slotConns.get(peerSlot);
        const sameSession =
          existing &&
          meta.session &&
          existing.session &&
          existing.session === meta.session;
        if (
          existing &&
          !sameSession &&
          (existing.ctrl?.open || existing.input?.open)
        ) {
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
        const entry = sameSession
          ? existing
          : {
              id: "rtc-" + makeToken(8),
              session: meta.session || "",
              ctrl: null,
              input: null,
            };
        entry[kind] = conn;
        slotConns.set(peerSlot, entry);
        const peerId = entry.id;

        const drop = () => {
          const cur = slotConns.get(peerSlot);
          if (!cur) return;
          if (cur[kind] === conn) cur[kind] = null;
          if (!cur.ctrl?.open && !cur.input?.open) {
            slotConns.delete(peerSlot);
            receive(
              { type: "bye", id: peerId, role: "controller", slot: peerSlot },
              true,
            );
          }
        };
        conn.on("open", () => {
          if (kind === "ctrl" || !entry.ctrl?.open) {
            receive(
              { type: "hello", id: peerId, role: "controller", slot: peerSlot },
              true,
            );
            sendState(true);
          }
        });
        conn.on("data", (data) => {
          if (!data || typeof data !== "object") return;
          if (data.type === "pong") {
            receive(
              {
                type: "pong",
                id: peerId,
                role: "controller",
                slot: peerSlot,
                t: data.t,
                seq: data.seq,
              },
              true,
            );
            return;
          }
          if (data.type === "input" && data.input) {
            receive(
              {
                type: "input",
                id: peerId,
                role: "controller",
                slot: peerSlot,
                seq: data.seq,
                dashSeq: data.dashSeq,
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
            if (VALID_DIFFICULTIES.includes(data.difficulty))
              fields.difficulty = data.difficulty;
            if (VALID_GFX.includes(data.graphics))
              fields.graphics = data.graphics;
            if (typeof data.sound === "boolean") fields.sound = data.sound;
            if (typeof data.perfHud === "boolean")
              fields.perfHud = data.perfHud;
            if (typeof data.name === "string")
              fields.name = cleanName(data.name);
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
          } else if (data.type === "action" && data.action === "car-color" &&
                     kind === "ctrl" && slotConns.get(peerSlot)?.ctrl === conn) {
            const edit = readCarColorEdit(data);
            if (edit) receive(
              {
                type: "action",
                action: "car-color",
                id: peerId,
                role: "controller",
                slot: peerSlot,
                ...edit,
              },
              true,
            );
          } else if (data.type === "hello") {
            receive(
              { type: "hello", id: peerId, role: "controller", slot: peerSlot },
              true,
            );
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
    let ctrlConn = null;
    let inputConn = null;
    let closed = false;
    let occupied = false;
    let retryTimer = null;
    let retries = 0;
    const session = makeToken(8);

    const hintEl = $("phoneControlHint");
    const retryBtn = $("remoteReconnect");

    function setPadHint(text, showRetry = false) {
      if (hintEl) hintEl.textContent = text;
      if (retryBtn) retryBtn.hidden = !showRetry;
    }

    function sendMsg(message) {
      if (!message) return;
      if (message.type === "input") {
        // Send continuous movement over unreliable unordered channel (zero head-of-line blocking).
        const fast = inputConn?.open ? inputConn : ctrlConn;
        if (!fast?.open) return;
        const limit = message.urgent ? INPUT_BUFFER_LIMIT * 4 : INPUT_BUFFER_LIMIT;
        if (getBufferedAmount(fast) > limit) return;
        try {
          fast.send(message);
        } catch {}
        return;
      }
      if (message.type === "pong") {
        const fast = inputConn?.open ? inputConn : ctrlConn;
        if (!fast?.open || getBufferedAmount(fast) > INPUT_BUFFER_LIMIT) return;
        try {
          fast.send(message);
        } catch {}
        return;
      }
      // Actions (start, pause, settings, hello, bye) always use reliable ordered channel.
      if (!ctrlConn?.open) return;
      try {
        ctrlConn.send(message);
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
        inputConn?.close();
      } catch {}
      try {
        ctrlConn?.close();
      } catch {}
      try {
        peer?.destroy();
      } catch {}
      inputConn = null;
      ctrlConn = null;
      peer = null;
    }

    function handleData(data) {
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
            ctrlConn = peer.connect(roomId, {
              reliable: true,
              serialization: "json",
              metadata: { slot: slotName, ticket, kind: "ctrl", session },
            });
            inputConn = peer.connect(roomId, {
              reliable: false,
              serialization: "json",
              metadata: { slot: slotName, ticket, kind: "input", session },
            });
            const onReady = () => {
              retries = 0;
              occupied = false;
              lastGame = Date.now();
              setPadHint(
                "Connected! Push the stick where you want the car to go. Hold Boost or tap Dash.",
                false,
              );
              sendMsg({ type: "hello" });
              if (padPrefs.name)
                sendMsg({
                  type: "action",
                  action: "settings",
                  name: padPrefs.name,
                });
              sendPadInput(true);
              connection();
            };
            ctrlConn.on("open", onReady);
            ctrlConn.on("data", handleData);
            inputConn.on("data", handleData);
            ctrlConn.on("close", () => {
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
            ctrlConn.on("error", () => {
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
      if (
        !document.hidden &&
        !closed &&
        !occupied &&
        (!ctrlConn || !ctrlConn.open)
      ) {
        retries = 0;
        openPeer();
      }
    });

    openPeer();
  }
  const _inBuf = {
    blue: blank(),
    blue2: blank(),
    orange: blank(),
    orange2: blank(),
  };
  function getInput(team) {
    const kb = keyboard(team);
    const input = _inBuf[team] || (_inBuf[team] = blank());
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      input[k] = kb[k];
    }
    input.stickX = 0;
    input.stickY = 0;
    input.dashTap = false;
    const now = Date.now();
    const perfNow = performance.now();
    let newestStick = 0;
    for (const [pid, peer] of peers) {
      if (now - peer.time > 2200) {
        peers.delete(pid);
        continue;
      }
      if (peer.slot !== team || now - peer.inputAt > inputTimeout) continue;
      if (peer.inputPerfAt > 0) {
        const delay = perfNow - peer.inputPerfAt;
        if (delay >= 0 && delay < 500) {
          perf.inputDelayMs = perf.inputDelayMs * 0.8 + delay * 0.2;
        }
      }
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (peer.input[k]) input[k] = true;
      }
      if (peer.dashTapAt) {
        if (now - peer.dashTapAt < inputTimeout) input.dashTap = true;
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
    CAR_COLOR_PROFILES[carFormat(matchMode)].slots;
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
  const GFX_PRESETS = {
    low: { glow: false, maxParticles: 60, maxTrail: 8, burstScale: 0.45 },
    medium: { glow: false, maxParticles: 150, maxTrail: 14, burstScale: 0.75 },
    high: { glow: true, maxParticles: 280, maxTrail: 24, burstScale: 1 },
  };
  let graphics = "medium";
  try {
    const savedGfx = localStorage.getItem("turbo-arena-graphics");
    if (savedGfx && GFX_PRESETS[savedGfx]) graphics = savedGfx;
  } catch {}
  let bgCanvas = null;
  let ballCanvas = null;
  const _lastHud = {};
  const _hudEls = {};
  function getHudEl(id) {
    return _hudEls[id] || (_hudEls[id] = $(id));
  }
  function setText(id, val) {
    if (_lastHud[id] === val) return;
    _lastHud[id] = val;
    const el = getHudEl(id);
    if (el) el.textContent = val;
  }
  function setWidth(id, val) {
    const key = id + ":w";
    if (_lastHud[key] === val) return;
    _lastHud[key] = val;
    const el = getHudEl(id);
    if (el) el.style.width = val;
  }
  function invalidateCaches() {
    bgCanvas = null;
    ballCanvas = null;
  }
  function buildBgCache() {
    const off = document.createElement("canvas");
    off.width = W;
    off.height = H;
    const g = off.getContext("2d");
    const useGlow = graphics !== "low";
    g.fillStyle = "#07101d";
    g.fillRect(0, 0, W, H);
    for (let x = 15; x < W; x += 24) {
      g.fillStyle = x < CX ? "#49e4ff" : "#ff9a51";
      g.globalAlpha = 0.11 + 0.08 * Math.sin(x * 2.1);
      g.fillRect(x, 12, 13, 14);
      g.fillRect(x, H - 26, 13, 14);
    }
    g.globalAlpha = 1;
    g.save();
    g.beginPath();
    g.roundRect(L, T, R - L, B - T, CORNER);
    g.clip();
    g.fillStyle = "#0e323a";
    g.fillRect(L, T, R - L, B - T);
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i % 2 ? "#123840" : "#10313a";
      g.fillRect(L + (i * (R - L)) / 10, T, (R - L) / 10, B - T);
    }
    g.restore();
    g.strokeStyle = "#3f757d";
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(L, T, R - L, B - T, CORNER);
    g.stroke();
    g.strokeStyle = "#52848a";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(CX, T);
    g.lineTo(CX, B);
    g.stroke();
    g.beginPath();
    g.arc(CX, CY, CENTER_R, 0, TAU);
    g.stroke();
    g.fillStyle = "#52848a";
    g.beginPath();
    g.arc(CX, CY, 4, 0, TAU);
    g.fill();
    for (const [x, c, sign] of [
      [L, "#49e4ff", 1],
      [R, "#ff9a51", -1],
    ]) {
      g.fillStyle = sign === 1 ? "#163c50" : "#4a302a";
      g.fillRect(sign === 1 ? x - 45 : x, G1, 45, G2 - G1);
      g.strokeStyle = c;
      g.lineWidth = 3;
      g.strokeRect(sign === 1 ? x - 45 : x, G1, 45, G2 - G1);
      g.globalAlpha = 0.32;
      g.lineWidth = 1;
      g.beginPath();
      for (let y = G1 + 10; y < G2; y += 10) {
        g.moveTo(x, y);
        g.lineTo(x - sign * 45, y);
      }
      for (let dx = 8; dx < 45; dx += 8) {
        g.moveTo(x - sign * dx, G1);
        g.lineTo(x - sign * dx, G2);
      }
      g.stroke();
      g.globalAlpha = 1;
      g.strokeStyle = "#49727d";
      g.lineWidth = 2;
      g.strokeRect(
        sign === 1 ? x : x - PEN_W,
        CY - PEN_H / 2,
        PEN_W,
        PEN_H,
      );
      if (useGlow) {
        g.shadowColor = c;
        g.shadowBlur = 10;
      }
      g.strokeStyle = c;
      g.lineWidth = 3;
      g.beginPath();
      if (sign === 1) {
        g.moveTo(L + CORNER, T);
        g.arc(L + CORNER, T + CORNER, CORNER, -Math.PI / 2, Math.PI, true);
        g.lineTo(L, G1);
        g.moveTo(L, G2);
        g.lineTo(L, B - CORNER);
        g.arc(L + CORNER, B - CORNER, CORNER, Math.PI, Math.PI / 2, true);
      } else {
        g.moveTo(R - CORNER, T);
        g.arc(R - CORNER, T + CORNER, CORNER, -Math.PI / 2, 0, false);
        g.lineTo(R, G1);
        g.moveTo(R, G2);
        g.lineTo(R, B - CORNER);
        g.arc(R - CORNER, B - CORNER, CORNER, 0, Math.PI / 2, false);
      }
      g.stroke();
      g.shadowBlur = 0;
      g.fillStyle = c;
      g.beginPath();
      g.arc(x, G1, 5, 0, TAU);
      g.arc(x, G2, 5, 0, TAU);
      g.fill();
    }
    g.font = "900 26px system-ui";
    g.textAlign = "center";
    g.fillStyle = "#d5ffff12";
    g.fillText("TURBO-ARENA", CX, CY + 8);
    g.font = "700 11px system-ui";
    g.fillText("CAR FOOTBALL", CX, CY + 26);
    bgCanvas = off;
  }
  function buildBallCache() {
    const pad = 16;
    const size = (BR + pad) * 2;
    const off = document.createElement("canvas");
    off.width = size;
    off.height = size;
    const g = off.getContext("2d");
    const cx = size / 2;
    const cy = size / 2;
    if (graphics !== "low") {
      g.shadowColor = "#e1f7ff";
      g.shadowBlur = 12;
    }
    const grad = g.createRadialGradient(cx - 4, cy - 5, 1, cx, cy, BR);
    grad.addColorStop(0, "#fff");
    grad.addColorStop(1, "#91aab8");
    g.beginPath();
    g.arc(cx, cy, BR, 0, TAU);
    g.fillStyle = grad;
    g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = "#f4ffff";
    g.lineWidth = 1.5;
    g.stroke();
    ballCanvas = off;
  }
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
    invalidateCaches();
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
  function sendState(force = false) {
    if (isPad) return;
    const now = performance.now();
    if (!force && now - lastStatePushAt < 95) return;
    lastStatePushAt = now;
    post("state", {
      state: {
        phase,
        mode: matchMode,
        difficulty,
        graphics,
        sound,
        perfHud: perf.showHud,
        names: { ...slotNames },
        carColors: carColorsByFormat[carFormat(matchMode)],
        carColorReplies: { ...carColorReplies },
        duration: Number($("duration").value) || 90,
        blue,
        orange,
        time,
        rtt: perf.rtt !== null ? Math.round(perf.rtt) : null,
        blueBoost: carBySlot("blue")?.boost ?? 100,
        blue2Boost: carBySlot("blue2")?.boost ?? 100,
        orangeBoost: carBySlot("orange")?.boost ?? 100,
        orange2Boost: carBySlot("orange2")?.boost ?? 100,
      },
    });
  }
  function hud() {
    setText("blueScore", String(blue));
    setText("orangeScore", String(orange));
    setText("clock", overtime ? "OT " + fmt(time) : fmt(time));
    setText(
      "phaseLabel",
      phase === "playing"
        ? overtime
          ? "GOLDEN GOAL"
          : "LIVE"
        : phase.toUpperCase(),
    );
    const two = is2v2Mode(matchMode);
    const b1 = carBySlot("blue")?.boost ?? 100;
    const b2 = carBySlot("blue2")?.boost ?? 100;
    const o1 = carBySlot("orange")?.boost ?? 100;
    const o2 = carBySlot("orange2")?.boost ?? 100;
    if (two) {
      setText("blueBoost", Math.round(b1) + "% · " + Math.round(b2) + "%");
      setWidth("blueBar", Math.round((b1 + b2) / 2) + "%");
      setText("orangeBoost", Math.round(o1) + "% · " + Math.round(o2) + "%");
      setWidth("orangeBar", Math.round((o1 + o2) / 2) + "%");
    } else {
      setText("blueBoost", Math.round(b1) + "%");
      setWidth("blueBar", Math.round(b1) + "%");
      setText("orangeBoost", Math.round(o1) + "%");
      setWidth("orangeBar", Math.round(o1) + "%");
    }
  }
  function updatePerfHud(now) {
    if (!perf.showHud || isPad || now - perf.lastHudAt < 250) return;
    perf.lastHudAt = now;
    let connected = 0;
    for (const s of ALL_SLOTS) if (live(s)) connected++;
    const maxSlots = is2v2Mode(matchMode) ? 4 : 2;
    setText("pfFps", String(Math.round(perf.fps)));
    setText("pfFrame", perf.frameMs.toFixed(1) + "ms");
    setText("pfRtt", perf.rtt !== null ? Math.round(perf.rtt) + "ms" : "--");
    setText("pfJitter", perf.rtt !== null ? perf.jitter.toFixed(1) + "ms" : "--");
    setText("pfQueue", perf.queueBytes + "B");
    setText("pfStale", String(perf.stalePackets));
    setText("pfInDelay", perf.inputDelayMs.toFixed(1) + "ms");
    setText("pfPads", connected + "/" + maxSlots);
  }
  function togglePerfHud() {
    perf.showHud = !perf.showHud;
    const el = $("perfHud");
    const btn = $("perfToggle");
    if (el) el.hidden = !perf.showHud;
    if (btn) {
      btn.setAttribute("aria-pressed", String(perf.showHud));
      btn.textContent = perf.showHud
        ? "Hide performance HUD (G)"
        : "Show performance HUD (G)";
    }
    if (perf.showHud) {
      perf.lastHudAt = 0;
      updatePerfHud(performance.now());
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
    refreshCarEditor();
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
    const orangeId = playerId("orange", carFormat(m));
    setText("orangePeerLabel", "Orange " + orangeId);
    setText("orangePairSlot", "Orange / Player " + orangeId.slice(1));
    const blueName = !two && slotNames.blue ? slotNames.blue.toUpperCase() : "";
    const orangeCustom =
      !two && slotNames.orange ? slotNames.orange.toUpperCase() : "";
    $("orangeName").textContent = orangeCustom
      ? orangeCustom
      : m === "bot"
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
      $("blueScore").previousElementSibling.textContent = blueName
        ? blueName
        : two
          ? "BLUE / 2P"
          : "BLUE / YOU";
    }
  }
  function applyRemoteSettings(payload, fromSlot) {
    if (isPad || !payload || typeof payload !== "object") return;
    let changed = false;
    // Display name, graphics, sound, and perf HUD can change anytime.
    if (typeof payload.name === "string" && ALL_SLOTS.includes(fromSlot)) {
      const cleaned = cleanName(payload.name);
      if ((slotNames[fromSlot] || "") !== cleaned) {
        if (cleaned) slotNames[fromSlot] = cleaned;
        else delete slotNames[fromSlot];
        updateModeLabels();
        changed = true;
      }
    }
    if (VALID_GFX.includes(payload.graphics) && graphics !== payload.graphics) {
      graphics = payload.graphics;
      $("graphics").value = graphics;
      try {
        localStorage.setItem("turbo-arena-graphics", graphics);
      } catch {}
      invalidateCaches();
      changed = true;
    }
    if (typeof payload.perfHud === "boolean" && perf.showHud !== payload.perfHud) {
      togglePerfHud();
      changed = true;
    }
    if (typeof payload.sound === "boolean" && sound !== payload.sound) {
      sound = payload.sound;
      if (sound) {
        try {
          if (!audio)
            audio = new (window.AudioContext || window.webkitAudioContext)();
          if (audio.state === "suspended") audio.resume().catch(() => {});
        } catch {}
      }
      $("sound").textContent = "Sound: " + (sound ? "on" : "off");
      $("sound").setAttribute("aria-pressed", String(sound));
      changed = true;
    }
    // Mode, difficulty & duration only apply before kickoff or after a match.
    const canMatchEdit = ["ready", "over"].includes(phase);
    let pitchChanged = false;
    if (canMatchEdit) {
      if (
        VALID_MODES.includes(payload.mode) &&
        $("mode").value !== payload.mode
      ) {
        $("mode").value = payload.mode;
        matchMode = payload.mode;
        pitchChanged = true;
        changed = true;
      }
      if (
        VALID_DIFFICULTIES.includes(payload.difficulty) &&
        difficulty !== payload.difficulty
      ) {
        difficulty = payload.difficulty;
        $("difficulty").value = difficulty;
        updateModeLabels();
        changed = true;
      }
      const modeNow = $("mode").value;
      const prevDur = Number($("duration").value);
      const nextDur = syncDurationSelect(
        $("duration"),
        modeNow,
        payload.duration !== undefined ? payload.duration : prevDur,
      );
      if (nextDur !== prevDur) {
        if (phase === "ready") time = nextDur;
        changed = true;
      }
      if (pitchChanged) {
        time = Number($("duration").value) || 90;
        updateModeLabels();
        resetPitch();
        if (typeof syncQrLayout === "function") syncQrLayout();
        connection();
      }
    }
    if (!changed) return;
    hud();
    sendState(true);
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
    sendState(true);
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
    sendState(true);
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
    sendState(true);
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
    sendState(true);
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
    const preset = GFX_PRESETS[graphics] || GFX_PRESETS.medium;
    const count = Math.max(2, Math.round(n * preset.burstScale));
    for (let i = 0; i < count; i++) {
      if (particles.length >= preset.maxParticles) break;
      const a = Math.random() * TAU,
        v = Math.random() * speed;
      particles.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: 0.25 + Math.random() * 0.55,
        color,
        r: 1 + Math.random() * 2.8,
      });
    }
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
  const _botPred = { x: 0, y: 0, vx: 0, vy: 0 };
  const _botTarget = { x: 0, y: 0, vx: 0, vy: 0 };
  const _goalSamples = [0, 0, 0, 0, 0];
  function botInput(c) {
    const s = c.botInput || (c.botInput = blank());
    s.up = s.down = s.left = s.right = s.boost = s.dash = false;
    const dir = c.team === "blue" ? 1 : -1,
      ownGoalX = c.team === "blue" ? L : R,
      enemyGoalX = c.team === "blue" ? R : L,
      dx = ball.x - c.x,
      dy = ball.y - c.y,
      dist = Math.hypot(dx, dy);

    // Light ball prediction so the bot intercepts moving shots instead of trailing behind.
    const predT = clamp(dist / 430, 0, 0.36);
    _botPred.x = clamp(ball.x + ball.vx * predT, L + BR, R - BR);
    _botPred.y = clamp(ball.y + ball.vy * predT, T + BR, B - BR);
    _botPred.vx = 0;
    _botPred.vy = 0;
    clampToCorner(_botPred, BR, 0);
    const bx = _botPred.x,
      by = _botPred.y;

    // 2v2 role split: closest teammate attacks, farther teammate guards behind the play.
    let mate = null;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (o.team === c.team && o.slot !== c.slot) {
        mate = o;
        break;
      }
    }
    const mateDist = mate ? Math.hypot(bx - mate.x, by - mate.y) : Infinity;
    const isSupport =
      !!mate &&
      dist > mateDist + 45 &&
      (c.team === "blue" ? bx > CX - 60 : bx < CX + 60);

    // Pick the clearest open target in the enemy goal mouth (dodge any defender/AFK goalie).
    _goalSamples[0] = G1 + 26;
    _goalSamples[1] = G1 + 48;
    _goalSamples[2] = CY;
    _goalSamples[3] = G2 - 48;
    _goalSamples[4] = G2 - 26;
    let aimY = CY;
    let bestClear = -1;
    for (let si = 0; si < 5; si++) {
      const cy = _goalSamples[si];
      const lx = enemyGoalX - bx,
        ly = cy - by,
        lenSq = lx * lx + ly * ly || 1;
      let minClear = 999;
      for (let ei = 0; ei < cars.length; ei++) {
        const e = cars[ei];
        if (e.team === c.team) continue;
        const t = clamp(((e.x - bx) * lx + (e.y - by) * ly) / lenSq, 0, 1);
        if (t > 0.05 && t < 0.98) {
          const px = bx + lx * t,
            py = by + ly * t;
          const clr = Math.hypot(e.x - px, e.y - py);
          if (clr < minClear) minClear = clr;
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

    _botTarget.x = tx;
    _botTarget.y = ty;
    _botTarget.vx = 0;
    _botTarget.vy = 0;
    clampToCorner(_botTarget, 28, 0);
    tx = _botTarget.x;
    ty = _botTarget.y;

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
    let driveLimit = 325;

    if (input.stickX || input.stickY) {
      const strength = Math.min(1, Math.hypot(input.stickX, input.stickY));
      const target = Math.atan2(input.stickY, input.stickX);
      const error = angleDiff(target, c.a);
      // Faster low-speed bite and crisper high-speed turn response for mobile thumbstick.
      const turnStep = (7.4 - Math.min(speed / 340, 1) * 1.9) * dt;
      c.a += clamp(error, -turnStep, turnStep);
      throttle = strength * Math.max(0.28, Math.cos(error));
      driveLimit = 95 + strength * 230;
    } else {
      const turn = Number(input.right) - Number(input.left);
      c.a +=
        turn * (3.6 + Math.min(speed / 260, 1) * 1.1) * dt * difficultyScale;
    }

    const fx = Math.cos(c.a),
      fy = Math.sin(c.a),
      sx = -fy,
      sy = fx;
    let forward = c.vx * fx + c.vy * fy;
    // Tighter lateral grip reduces sloppy drift delay on quick direction changes.
    const side = (c.vx * sx + c.vy * sy) * Math.exp(-11 * dt);
    const boost = input.boost && c.boost > 1;
    c.boosting = boost;
    c.boost = clamp(c.boost + (boost ? -34 : 8) * dt, 0, 100);
    // Snappier acceleration + 1.75x counter-braking when reversing direction.
    const braking = throttle * forward < -5;
    const accel = (braking ? 980 : 560) * difficultyScale;
    forward +=
      (throttle * accel + (boost ? 610 * difficultyScale : 0)) * dt;
    forward *= Math.exp(-(throttle || boost ? 0.62 : 2.1) * dt);
    let maxSpeed = (boost ? 495 : driveLimit) * difficultyScale;
    if (c.cool > 0.95)
      maxSpeed = Math.max(maxSpeed, (620 * difficultyScale * c.cool) / 1.25);
    forward = clamp(forward, -185 * difficultyScale, maxSpeed);

    if ((input.dashTap || (input.dash && !c.dashHeld)) && c.cool <= 0) {
      forward = Math.min(620, Math.max(forward, 165) + 275 * difficultyScale);
      c.cool = 1.25;
      burst(c.x, c.y, carColorsByFormat[carFormat(matchMode)][c.slot], 12, 120);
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
    const maxTrail = (GFX_PRESETS[graphics] || GFX_PRESETS.medium).maxTrail;
    if ((boost || speed > 340) && maxTrail > 0) {
      c.trail.push({ x: c.x - fx * 19, y: c.y - fy * 19, life: 0.25 });
      if (c.trail.length > maxTrail) c.trail.shift();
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
    // In-place particle compaction (zero array allocations per substep).
    let pw = 0;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.life -= dt;
      if (p.life > 0) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        particles[pw++] = p;
      }
    }
    particles.length = pw;
    shake *= Math.exp(-8 * dt);
    flash = Math.max(0, flash - dt);
    for (let ci = 0; ci < cars.length; ci++) {
      const trs = cars[ci].trail;
      let tw = 0;
      for (let ti = 0; ti < trs.length; ti++) {
        const tr = trs[ti];
        tr.life -= dt;
        if (tr.life > 0) trs[tw++] = tr;
      }
      trs.length = tw;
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
    for (let i = 0; i < pads.length; i++) {
      if (pads[i].cd > 0) pads[i].cd = Math.max(0, pads[i].cd - dt);
    }
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const bot = isBotSlot(c.slot);
      let inp;
      if (bot) {
        // Run bot AI at 30 Hz (4x fewer evaluations than 120 Hz) while physics stays full-rate.
        c.botTimer = (c.botTimer || 0) - dt;
        if (c.botTimer <= 0 || !c.botInput) {
          c.botInput = botInput(c);
          c.botTimer = 1 / 30;
        }
        inp = c.botInput;
      } else {
        inp = getInput(c.slot);
      }
      moveCar(c, inp, dt, bot);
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
  function circle(x, y, r, fill, stroke, line = 1, target = ctx) {
    target.beginPath();
    target.arc(x, y, r, 0, TAU);
    if (fill) {
      target.fillStyle = fill;
      target.fill();
    }
    if (stroke) {
      target.strokeStyle = stroke;
      target.lineWidth = line;
      target.stroke();
    }
  }
  function rect(x, y, w, h, r, fill, target = ctx) {
    target.fillStyle = fill;
    target.beginPath();
    target.roundRect(x, y, w, h, r);
    target.fill();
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
    if (!bgCanvas || bgCanvas.width !== W || bgCanvas.height !== H) {
      buildBgCache();
    }
    ctx.drawImage(bgCanvas, 0, 0);
    const useGlow = graphics === "high";
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      const active = p.cd <= 0;
      if (useGlow && active) {
        ctx.shadowColor = "#49e4ff";
        ctx.shadowBlur = 12;
      }
      circle(
        p.x,
        p.y,
        11,
        active ? "#123f52" : "#1c2d3a",
        active ? "#49e4ff" : "#3a5060",
        2,
      );
      if (useGlow) ctx.shadowBlur = 0;
      if (active) {
        circle(p.x, p.y, 4.5, "#e6fbff");
      }
    }
  }
  function paintCarBody(target, color, glow) {
    if (glow) {
      target.shadowColor = color;
      target.shadowBlur = 12;
    }
    target.fillStyle = color;
    target.fill();
    if (glow) target.shadowBlur = 0;
    target.lineJoin = "round";
    target.strokeStyle = color;
    target.lineWidth = 4;
    target.stroke();
    target.strokeStyle = "#050b13";
    target.lineWidth = 2;
    target.stroke();
  }

  function drawCarBody(target, carSlot, color, glow) {
    target.fillStyle = "#02050b";
    if (carSlot === "blue2") {
      // B2: Pointed open-wheel Formula / Interceptor wedge.
      target.fillRect(-19, -18, 12, 7);
      target.fillRect(6, -16, 10, 6);
      target.fillRect(-19, 11, 12, 7);
      target.fillRect(6, 10, 10, 6);
      target.beginPath();
      target.moveTo(-22, -10);
      target.lineTo(4, -12);
      target.lineTo(24, -3);
      target.lineTo(24, 3);
      target.lineTo(4, 12);
      target.lineTo(-22, 10);
      target.closePath();
      paintCarBody(target, color, glow);
      // Front wing + rear spoiler + center pod + racing stripe.
      rect(18, -12, 3.5, 24, 1.5, "#dce7ff", target);
      rect(-22, -13, 5, 26, 1.5, "#1d2f66", target);
      rect(-8, -6, 14, 12, 4, "#0f1e38", target);
      rect(7, -1.8, 12, 3.6, 1.5, "#eef4ff", target);
      rect(19, -8, 3, 4, 1, "#f4ffff", target);
      rect(19, 4, 3, 4, 1, "#f4ffff", target);
      rect(-22, -9, 3, 4.5, 1, "#fb4566", target);
      rect(-22, 4.5, 3, 4.5, 1, "#fb4566", target);
    } else if (carSlot === "orange") {
      // O1: Wide beveled Muscle Brawler.
      target.fillRect(-18, -18, 12, 7);
      target.fillRect(6, -18, 12, 7);
      target.fillRect(-18, 11, 12, 7);
      target.fillRect(6, 11, 12, 7);
      target.beginPath();
      target.moveTo(-22, -13);
      target.lineTo(13, -13);
      target.lineTo(21, -8);
      target.lineTo(21, 8);
      target.lineTo(13, 13);
      target.lineTo(-22, 13);
      target.closePath();
      paintCarBody(target, color, glow);
      // Heavy cabin, twin hood stripes & flat spoiler.
      rect(-10, -9, 15, 18, 2, "#241914", target);
      rect(7, -6.5, 11, 3.2, 1, "#fff1e0cc", target);
      rect(7, 3.3, 11, 3.2, 1, "#fff1e0cc", target);
      rect(-21, -11, 6, 22, 1, "#3b2318", target);
      rect(16, -9, 4, 5, 1, "#fffdf5", target);
      rect(16, 4, 4, 5, 1, "#fffdf5", target);
      rect(-22, -10, 3.5, 5, 1, "#ff3b5c", target);
      rect(-22, 5, 3.5, 5, 1, "#ff3b5c", target);
    } else if (carSlot === "orange2") {
      // O2: Compact rounded Buggy / Armored SUV.
      target.fillRect(-15, -17, 10, 6);
      target.fillRect(5, -17, 10, 6);
      target.fillRect(-15, 11, 10, 6);
      target.fillRect(5, 11, 10, 6);
      target.beginPath();
      target.roundRect(-20, -13, 40, 26, 11);
      paintCarBody(target, color, glow);
      // Oversized rounded cabin + roof crossbars + bull-bar nose.
      rect(-14, -9, 20, 18, 7, "#2a1212", target);
      rect(-10, -1.5, 14, 3, 1.5, "#ffd0c7b8", target);
      target.strokeStyle = "#ffd6cf";
      target.lineWidth = 2.2;
      target.beginPath();
      target.arc(13, 0, 7.5, -Math.PI * 0.42, Math.PI * 0.42);
      target.stroke();
      circle(15, -5.5, 2.5, "#fff8f0", null, 1, target);
      circle(15, 5.5, 2.5, "#fff8f0", null, 1, target);
      rect(-20, -8, 3, 5, 1, "#ffccd5", target);
      rect(-20, 3, 3, 5, 1, "#ffccd5", target);
    } else {
      // B1: Classic rounded GT Sport Coupe.
      target.fillRect(-17, -17, 11, 7);
      target.fillRect(7, -17, 11, 7);
      target.fillRect(-17, 10, 11, 7);
      target.fillRect(7, 10, 11, 7);
      target.beginPath();
      target.roundRect(-22, -12, 44, 24, 6);
      paintCarBody(target, color, glow);
      rect(-7, -9, 14, 18, 4, "#112538", target);
      rect(-19, -8, 8, 16, 3, "#294559", target);
      rect(14, -9, 5, 6, 2, "#f4ffff", target);
      rect(14, 3, 5, 6, 2, "#f4ffff", target);
      rect(-22, -10, 4, 5, 1, "#fb4566", target);
      rect(-22, 5, 4, 5, 1, "#fb4566", target);
    }
  }

  function currentPlayerSlot(slots) {
    if (keyboardCar && !isBotSlot(keyboardCar) && !live(keyboardCar))
      return keyboardCar;
    const now = Date.now();
    let onlyPhone = null;
    for (const peer of peers.values()) {
      if (!slots.includes(peer.slot) || now - peer.time >= 2200) continue;
      if (onlyPhone && onlyPhone !== peer.slot) return null;
      onlyPhone = peer.slot;
    }
    return onlyPhone || "blue";
  }

  function drawPlayerMarker(c, label, currentSlot) {
    const y = c.y - 32;
    ctx.save();
    ctx.translate(c.x, y);
    rect(-21, -8, 42, 17, 6, "#08101a");
    ctx.fillStyle = TEAM_COLOR[c.team];
    if (c.team === "blue") {
      circle(-12, 0, 3, TEAM_COLOR.blue);
    } else {
      ctx.beginPath();
      ctx.moveTo(-12, -4);
      ctx.lineTo(-8, 0);
      ctx.lineTo(-12, 4);
      ctx.lineTo(-16, 0);
      ctx.fill();
    }
    ctx.font = "800 12px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#f4f9ff";
    ctx.fillText(label, 5, 0);
    const bot = isBotSlot(c.slot);
    const name = slotNames[c.slot] || (bot ? "BOT" : "");
    if (name) {
      ctx.font = "bold 10px system-ui";
      ctx.strokeStyle = "#08101a";
      ctx.lineWidth = 3;
      ctx.strokeText(name.toUpperCase(), 0, -15);
      ctx.fillText(name.toUpperCase(), 0, -15);
    }
    if (c.slot === currentSlot) {
      const tip = name ? -23 : -11;
      ctx.beginPath();
      ctx.moveTo(-5, tip - 6);
      ctx.lineTo(5, tip - 6);
      ctx.lineTo(0, tip);
      ctx.closePath();
      ctx.strokeStyle = "#08101a";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fill();
    }
    ctx.restore();
  }

  function drawCar(c, color, label, currentSlot) {
    const useGlow = graphics === "high";
    const trs = c.trail;
    for (let i = 0; i < trs.length; i++) {
      const t = trs[i];
      ctx.globalAlpha = t.life * 2;
      circle(t.x, t.y, 5, color);
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.a);
    if (c.boosting) {
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(-19, -8);
      ctx.lineTo(-47 - Math.random() * 11, 0);
      ctx.lineTo(-19, 8);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.moveTo(-19, -4);
      ctx.lineTo(-33 - Math.random() * 6, 0);
      ctx.lineTo(-19, 4);
      ctx.fill();
    }
    drawCarBody(ctx, c.slot, color, useGlow);
    ctx.restore();
    drawPlayerMarker(c, label, currentSlot);
    if (c.cool > 0) {
      ctx.fillStyle = "#ffffff33";
      ctx.fillRect(c.x - 15, c.y + 23, 30, 2);
      ctx.fillStyle = color;
      ctx.fillRect(c.x - 15, c.y + 23, 30 * (1 - c.cool / 1.25), 2);
    }
  }
  function drawBall() {
    if (!ballCanvas) buildBallCache();
    circle(ball.x + 3, ball.y + 5, BR, "#05101999");
    const half = ballCanvas.width / 2;
    ctx.drawImage(ballCanvas, ball.x - half, ball.y - half);
    ctx.save();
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
    ctx.strokeStyle = "#506779";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = (i * TAU) / 5 - Math.PI / 2;
      ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
      ctx.lineTo(Math.cos(a) * 12, Math.sin(a) * 12);
    }
    ctx.stroke();
    ctx.restore();
  }
  function draw() {
    ctx.save();
    if (shake > 0.05) {
      ctx.translate(
        (Math.random() - 0.5) * shake,
        (Math.random() - 0.5) * shake,
      );
    }
    drawField();
    const format = carFormat(matchMode);
    const colors = carColorsByFormat[format];
    const currentSlot = currentPlayerSlot(CAR_COLOR_PROFILES[format].slots);
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      drawCar(car, colors[car.slot], playerId(car.slot, format), currentSlot);
    }
    drawBall();
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      ctx.globalAlpha = p.life < 0.5 ? p.life * 2 : 1;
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
  const FIXED_DT = 1 / 120;
  let accumulator = 0;
  function frame(now) {
    if (!lastFrame) lastFrame = now;
    const rawMs = now - lastFrame;
    lastFrame = now;
    const dt = Math.min(0.05, rawMs / 1000);
    if (!perf.fpsStart) perf.fpsStart = now;
    perf.fpsFrames++;
    perf.frameMs = perf.frameMs ? perf.frameMs * 0.9 + rawMs * 0.1 : rawMs;
    if (now - perf.fpsStart >= 500) {
      perf.fps = (perf.fpsFrames * 1000) / (now - perf.fpsStart);
      perf.fpsFrames = 0;
      perf.fpsStart = now;
    }
    if (phase !== "paused") {
      accumulator += dt;
      let steps = 0;
      while (accumulator >= FIXED_DT && steps < 6) {
        step(FIXED_DT);
        accumulator -= FIXED_DT;
        steps++;
      }
      if (steps === 6) accumulator = 0;
    } else {
      accumulator = 0;
    }
    draw();
    if (now - lastSync > 100) {
      hud();
      sendState();
      lastSync = now;
    }
    if (connDirty && now - lastConnDomAt >= 200) {
      lastConnDomAt = now;
      connDirty = false;
      connection();
    }
    updatePerfHud(now);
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
  setupCarEditor();
  if (isPad) {
    $("controller").hidden = false;
    if (phoneTicket) setupThumbstick();
    updatePadHeader();
    $("padTeam").style.color = slotColor(slot);
    syncDurationSelect($("padDuration"), "bot", 90);
    syncPadPrefInputs();
    applyPadLayout();
    setupLayoutDrag(
      phoneTicket ? $("analogSteering") : $("digitalSteering"),
      "stick",
    );
    setupLayoutDrag(document.querySelector('[data-control="boost"]'), "boost");
    setupLayoutDrag(document.querySelector('[data-control="dash"]'), "dash");
    $("padFullscreen").onclick = togglePadFullscreen;
    for (const ev of ["fullscreenchange", "webkitfullscreenchange"])
      document.addEventListener(ev, syncPadFullscreen);
    $("padSettingsBtn").onclick = () =>
      setPadSettingsOpen($("padSettingsModal").hidden);
    $("closePadSettings").onclick = () => setPadSettingsOpen(false);
    $("donePadSettings").onclick = () => setPadSettingsOpen(false);
    $("padSettingsBackdrop").onclick = () => setPadSettingsOpen(false);
    $("padEditLayoutBtn").onclick = () => setLayoutEditMode(true);
    $("padResetLayoutBtn").onclick = resetPadLayout;
    $("layoutResetBtn").onclick = resetPadLayout;
    $("layoutDoneBtn").onclick = () => setLayoutEditMode(false);
    let nameTimer = null;
    $("padName").oninput = () => {
      padPrefs.name = cleanName($("padName").value);
      updatePadHeader();
      savePadPrefs();
      clearTimeout(nameTimer);
      nameTimer = setTimeout(() => {
        post("action", { action: "settings", name: padPrefs.name });
      }, 220);
    };
    $("padSensitivity").oninput = () => {
      padPrefs.sensitivity = Number($("padSensitivity").value) || 1;
      $("padSensVal").textContent =
        padPrefs.sensitivity.toFixed(2).replace(/\.?0+$/, "") + "×";
      savePadPrefs();
    };
    $("padStickSize").oninput = () => {
      padPrefs.stickSize = Number($("padStickSize").value) || 1;
      $("padStickSizeVal").textContent =
        Math.round(padPrefs.stickSize * 100) + "%";
      applyPadLayout();
      savePadPrefs();
    };
    $("padBtnSize").oninput = () => {
      padPrefs.btnSize = Number($("padBtnSize").value) || 1;
      $("padBtnSizeVal").textContent =
        Math.round(padPrefs.btnSize * 100) + "%";
      applyPadLayout();
      savePadPrefs();
    };
    $("padMode").onchange = () => {
      const nextMode = $("padMode").value;
      const nextDur = syncDurationSelect(
        $("padDuration"),
        nextMode,
        $("padDuration").value,
      );
      post("action", { action: "settings", mode: nextMode, duration: nextDur });
    };
    $("padDifficulty").onchange = () => {
      post("action", {
        action: "settings",
        difficulty: $("padDifficulty").value,
      });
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
    $("padGraphics").onchange = () => {
      post("action", { action: "settings", graphics: $("padGraphics").value });
    };
    $("padSoundToggle").onclick = () => {
      const next = !(remoteState?.sound);
      post("action", { action: "settings", sound: next });
    };
    $("padPerfToggle").onclick = () => {
      const next = !(remoteState?.perfHud);
      post("action", { action: "settings", perfHud: next });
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
      sendState(true);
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
      sendState(true);
    };
    $("graphics").value = graphics;
    $("graphics").onchange = () => {
      const next = $("graphics").value;
      if (GFX_PRESETS[next]) {
        graphics = next;
        try {
          localStorage.setItem("turbo-arena-graphics", graphics);
        } catch {}
        invalidateCaches();
        sendState(true);
      }
    };
    $("difficulty").onchange = () => {
      if (phase === "ready" || phase === "over") {
        difficulty = $("difficulty").value;
        updateModeLabels();
        sendState(true);
      }
    };
    $("perfToggle").onclick = togglePerfHud;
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
        card.className = "qr-card qr-" + s;
        const head = document.createElement("div");
        head.className = "qr-card-head";
        const dot = document.createElement("i");
        dot.id = "qrDot-" + s;
        dot.classList.toggle("online", live(s));
        const txt = document.createElement("span");
        txt.textContent = PLAYER_ID[s] + " · " + slotTeam(s).toUpperCase();
        head.append(dot, txt);
        const img = document.createElement("img");
        img.src = opt[s].qr;
        img.alt = txt.textContent + " phone QR code";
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
  if (isPad && padPrefs.name) {
    post("action", { action: "settings", name: padPrefs.name });
  }
  connection();
  if (isPad) {
    // 50ms controller heartbeat paired with 300ms server inputTimeout.
    setInterval(() => {
      sendPadInput(false);
    }, HEARTBEAT_MS);
    setInterval(connection, 250);
  } else {
    setInterval(() => {
      sendState(true);
      connection();
    }, 300);
  }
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
    } else if (message.type === "action" && message.action === "car-color") {
      const edit = readCarColorEdit(message);
      if (edit) deliver("game", { ...from, type: "action", action: "car-color", ...edit });
    } else if (message.type === "action" && message.action === "settings") {
      const fields = {};
      if (validModes.includes(message.mode)) fields.mode = message.mode;
      if (["rookie", "pro", "elite"].includes(message.difficulty))
        fields.difficulty = message.difficulty;
      if (["low", "medium", "high"].includes(message.graphics))
        fields.graphics = message.graphics;
      if (typeof message.sound === "boolean") fields.sound = message.sound;
      if (typeof message.perfHud === "boolean")
        fields.perfHud = message.perfHud;
      if (typeof message.name === "string") {
        fields.name = message.name
          .replace(/[\u0000-\u001f\u007f]/g, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 14);
      }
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
      const extra = {};
      if (Number.isFinite(message.seq)) extra.seq = message.seq;
      if (Number.isFinite(message.dashSeq)) extra.dashSeq = message.dashSeq;
      deliver("game", { ...from, type: "input", input, ...extra });
    } else if (message.type === "pong" && Number.isFinite(message.t)) {
      deliver("game", {
        ...from,
        type: "pong",
        t: message.t,
        seq: message.seq,
      });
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
