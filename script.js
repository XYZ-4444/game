"use strict";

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
    (format === "1v1" || format === "2v2" || format === "boomerang") &&
    typeof request === "string" &&
    /^[a-z0-9]{1,16}-\d{1,10}$/.test(request)
  ) {
    return { color, request, format };
  }
  return null;
}

const taunts = ["😂","🤡","😭","🥱","💀","🤫"];
function readReaction(message) {
  if (message.action !== "reaction" || !taunts.includes(message.emoji) ||
      typeof message.goal !== "string" || message.goal.length > 80) return null;
  return { emoji: message.emoji, goal: message.goal };
}

function readRematchId(message) {
  return typeof message.resultId === "string" && /^[a-z0-9]{1,16}-[1-9][0-9]{0,9}$/.test(message.resultId)
    ? message.resultId
    : null;
}

const PERFORMANCE_POINTS = {
  goals: 100, assists: 50, saves: 50, onTarget: 20, touches: 2, ownGoals: -50,
};
const SCORE_ACTIONS = Object.entries(PERFORMANCE_POINTS);
const MATCH_MODE_NAMES = {
  bot: "1v1 Computer Rival",
  local: "1v1 Local Controllers",
  bot2v2: "2v2 Bot Match",
  boomerang: "Boomerang 1v1v1",
  local2v2: "2v2 Local / Phone Controllers",
};

function performancePoints(player) {
  return SCORE_ACTIONS.reduce((points, [stat, weight]) => points + player[stat] * weight, 0);
}

function shotAccuracy(player) {
  return player.shots ? player.onTarget / player.shots : 0;
}

function matchAwards(players, winner) {
  const ranked = players.filter((p) => (!winner || p.team === winner) && p.points > 0);
  ranked.sort((a, b) =>
    b.points - a.points ||
    b.goals - a.goals ||
    b.assists - a.assists ||
    b.saves - a.saves ||
    shotAccuracy(b) - shotAccuracy(a) ||
    a.ownGoals - b.ownGoals,
  );
  const mvp = ranked[0]?.slot ?? null;
  const awards = [
    ["Golden Boot", (p) => p.goals],
    ["Playmaker", (p) => p.assists],
    ["Guardian", (p) => p.saves],
    ["Sharpshooter", shotAccuracy],
    ["Ball Master", (p) => p.touches],
  ].flatMap(([name, value]) => {
    const best = Math.max(...players.map(value));
    return best > 0 ? [{ name, slots: players.filter((p) => value(p) === best).map((p) => p.slot) }] : [];
  });
  if (mvp) awards.unshift({ name: "MVP", slots: [mvp] });
  return { mvp, awards };
}

function createMatchStats(slots, pitch, ballRadius) {
  const players = Object.fromEntries(slots.map((slot) => [slot, {
    goals: 0, assists: 0, shots: 0, onTarget: 0, saves: 0, touches: 0,
    ownGoals: 0, boost: 0, distance: 0,
  }]));
  const contacts = Object.fromEntries(slots.map((slot) => [slot, {}]));
  const left = pitch.L - ballRadius;
  const right = pitch.R + ballRadius;
  const mouthTop = pitch.G1 + ballRadius;
  const mouthBottom = pitch.G2 - ballRadius;
  const shotMargin = (mouthBottom - mouthTop) * 0.75;
  let elapsed = 0;
  let lastTouch = null;
  let assistTouch = null;

  // The existing drag limits the straight-line range to velocity / 0.4.
  // Classify the shot at impact, without forecasting rebounds or later touches.
  function goalLineY(x, y, vx, vy, direction) {
    const distance = direction === 1 ? right - x : x - left;
    const forwardSpeed = vx * direction;
    const speed = Math.hypot(vx, vy);
    if (forwardSpeed <= 0 || forwardSpeed * Math.min(1, 720 / speed) <= distance * 0.4)
      return Infinity;
    return y + (vy * Math.max(0, distance)) / forwardSpeed;
  }

  function onTarget(y) {
    return y > mouthTop && y < mouthBottom;
  }

  function inShotLane(y) {
    return y > mouthTop - shotMargin && y < mouthBottom + shotMargin;
  }

  function creditShot(player, touch, target) {
    if (!touch.shot) {
      player.shots++;
      touch.shot = true;
    }
    if (target && !touch.target) {
      player.onTarget++;
      touch.target = true;
    }
  }

  return {
    tick(dt) {
      elapsed += dt;
    },
    resetPossession() {
      lastTouch = assistTouch = null;
      for (const slot of slots) contacts[slot] = {};
    },
    movement(slot, boost, dx, dy) {
      const player = players[slot];
      player.boost += boost;
      player.distance += Math.hypot(dx, dy);
    },
    trioGoal(slot, defender) {
      if (lastTouch?.slot === defender) players[defender].ownGoals++;
      if (slot) players[slot].goals++;
    },
    impact(car, ball, vxBefore, vyBefore, impulse) {
      if (impulse < 6) return false;
      let saved = false;
      const { slot, team } = car;
      const player = players[slot];
      const contact = contacts[slot];
      const x = ball.x;
      const y = ball.y;
      const valid = impulse >= 12 &&
        elapsed - (contact.hit ?? -Infinity) >= 0.10 &&
        elapsed - (contact.counted ?? -Infinity) >= 0.35 &&
        (elapsed - (contact.counted ?? -Infinity) >= 1.2 ||
          Math.hypot(x - contact.x, y - contact.y) >= ballRadius * 2);
      contact.hit = elapsed;
      if (valid) {
        player.touches++;
        contact.counted = elapsed;
        contact.x = x;
        contact.y = y;
      }
      if (slots.length === 3) {
        if (lastTouch?.slot !== slot) ball.previous = lastTouch?.slot;
        lastTouch = { slot };
        ball.last = slot;
        return false;
      }
      const direction = team === "blue" ? 1 : -1;
      const samePlayer = lastTouch?.slot === slot;
      if (lastTouch && !samePlayer) {
        if (lastTouch.team === team) {
          assistTouch = lastTouch;
        } else {
          assistTouch = null;
          const distanceToOwnGoal = team === "blue" ? x - left : right - x;
          if (lastTouch.target && distanceToOwnGoal <= (right - left) * 0.30 &&
              onTarget(goalLineY(x, y, vxBefore, vyBefore, -direction)) &&
              !onTarget(goalLineY(x, y, ball.vx, ball.vy, -direction))) {
            player.saves++;
            saved = true;
          }
        }
      }
      if (!samePlayer) lastTouch = { slot, team, at: elapsed, shot: false, target: false };
      if (!samePlayer || valid) lastTouch.at = elapsed;
      if (!valid) return saved;
      const aimedY = goalLineY(x, y, ball.vx, ball.vy, direction);
      if (!inShotLane(aimedY) || Math.hypot(ball.vx, ball.vy) < 145) return saved;
      if (samePlayer && lastTouch.shot &&
          !inShotLane(goalLineY(x, y, vxBefore, vyBefore, direction))) {
        lastTouch.shot = lastTouch.target = false;
      }
      creditShot(player, lastTouch, onTarget(aimedY));
      return saved;
    },
    goal(team) {
      if (!lastTouch) return;
      const scorer = players[lastTouch.slot];
      if (lastTouch.team !== team) {
        scorer.ownGoals++;
        return "own";
      }
      scorer.goals++;
      creditShot(scorer, lastTouch, true);
      if (assistTouch && elapsed - assistTouch.at <= 6) {
        players[assistTouch.slot].assists++;
      }
      return "scored";
    },
    snapshot(identify) {
      return slots.map((slot) => {
        const player = { slot, ...identify(slot), ...players[slot] };
        player.points = performancePoints(player);
        player.accuracy = Math.round(shotAccuracy(player) * 1000) / 10;
        player.boost = Math.round(player.boost);
        player.distance = Math.round(player.distance);
        return player;
      });
    },
    get duration() {
      return Math.round(elapsed);
    },
  };
}

const AUDIO_LEVELS = {
  master: ["Master volume", 70], music: ["Background music", 25],
  engine: ["Engine", 50], effects: ["Gameplay effects", 65],
  crowd: ["Crowd", 35], announcer: ["Announcer", 65], ui: ["UI sounds", 40],
};

const AUDIO_EVENTS = {
  ui: [480, 720, 0.075, "sine", 0, 0.08],
  touch: [240, 105, 0.09, "triangle", 0.28, 0.075],
  shot: [156, 52, 0.24, "triangle", 0.7, 0.16],
  ballWall: [330, 130, 0.10, "triangle", 0.25, 0.09],
  post: [740, 460, 0.29, "triangle", 0.16, 0.115],
  carHit: [112, 47, 0.20, "triangle", 0.67, 0.16],
  carWall: [86, 42, 0.22, "triangle", 0.75, 0.15],
  boost: [110, 380, 0.23, "triangle", 0.44, 0.105],
  boostRelease: [320, 96, 0.19, "triangle", 0.28, 0.06],
  boostLow: [520, 390, 0.12, "sine", 0, 0.055],
  empty: [270, 110, 0.19, "triangle", 0.18, 0.075],
  dash: [160, 430, 0.15, "triangle", 0.43, 0.12],
  pad: [530, 790, 0.15, "sine", 0, 0.085],
  count: [410, 345, 0.15, "triangle", 0, 0.11],
  go: [430, 860, 0.24, "triangle", 0.09, 0.12],
  goal: [220, 540, 0.68, "triangle", 0.28, 0.15],
  ownGoal: [360, 105, 0.56, "triangle", 0.20, 0.12],
  save: [380, 635, 0.32, "triangle", 0.19, 0.12],
  overtime: [196, 392, 0.65, "triangle", 0.13, 0.13],
  end: [620, 310, 0.54, "sine", 0.06, 0.13],
};

const MUSIC_SCENES = {
  menu: [0.84, 0.58, [0, 4, 7, 11, 9, 7, 4, 2]],
  customization: [0.79, 0.55, [7, 4, 0, 2, 9, 7, 11, 14]],
  selection: [0.88, 0.57, [0, 7, 9, 4, 11, 7, 2, 4]],
  match: [1, 0.75, [0, 4, 9, 7, 11, 4, 2, 7]],
  final: [1.17, 0.81, [0, 7, 12, 11, 9, 7, 14, 11]],
  overtime: [1.26, 0.83, [0, 2, 7, 12, 11, 9, 14, 7]],
  victory: [0.98, 0.77, [0, 4, 7, 12, 16, 11, 14, 19]],
  defeat: [0.72, 0.48, [11, 7, 4, 2, 0, 4, 2, -3]],
  results: [0.76, 0.52, [0, 7, 4, 2, 9, 11, 7, 4]],
};

class AudioManager {
  constructor(isController) {
    this.isController = isController;
    this.storageKey = "turbo-arena-audio-" + (isController ? "controller" : "host");
    this.prefs = this.defaults();
    try {
      const stored = JSON.parse(localStorage.getItem(this.storageKey));
      for (const key of Object.keys(this.prefs)) {
        if (typeof stored?.[key] !== typeof this.prefs[key]) continue;
        this.prefs[key] = typeof this.prefs[key] === "number"
          ? Math.max(0, Math.min(100, stored[key]))
          : stored[key];
      }
    } catch {}
    this.context = null;
    this.voices = new Map();
    this.tracks = [];
    this.nodes = new Set();
    this.cooldowns = new Map();
    this.reaction = 0;
    this.theme = null;
    this.scene = "menu";
    this.lastCarUpdate = -Infinity;
    this.activeVoice = null;
    this.nextVoice = null;
    this.duckUntil = 0;
  }

  defaults() {
    return {
      ...Object.fromEntries(Object.entries(AUDIO_LEVELS).map(([key, [, level]]) => [key, level])),
      muted: false, speech: true, spatial: true, musicEnabled: true,
      feedback: false, vibration: false,
    };
  }

  get audible() {
    return this.context?.state === "running" && !this.prefs.muted && this.prefs.master > 0;
  }

  async unlock() {
    if (this.prefs.muted || (this.isController && !this.prefs.feedback)) return false;
    try {
      if (!this.context) this.initialize();
      if (this.context.state !== "running") await this.context.resume();
      return this.context.state === "running";
    } catch {
      return false;
    }
  }

  initialize() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error("Web Audio unavailable");
    const c = this.context = new Context();
    this.master = c.createGain();
    this.master.gain.value = 0;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -17;
    limiter.knee.value = 16;
    limiter.ratio.value = 7;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.2;
    this.master.connect(limiter).connect(c.destination);
    this.buses = {};
    for (const key of ["music", "engine", "effects", "crowd", "ui"]) {
      const bus = c.createGain();
      bus.connect(this.master);
      this.buses[key] = bus;
    }
    this.musicDuck = c.createGain();
    this.musicDuck.connect(this.buses.music);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.applyPreferences();
    if (!this.isController) this.scheduler = setInterval(() => this.serviceMusic(), 70);
  }

  setPreferences(changes) {
    Object.assign(this.prefs, changes);
    try { localStorage.setItem(this.storageKey, JSON.stringify(this.prefs)); } catch {}
    this.applyPreferences();
  }

  applyPreferences() {
    if (this.prefs.muted || !this.prefs.speech || !this.prefs.announcer || !this.prefs.master)
      this.cancelSpeech();
    if (!this.context) return;
    const at = this.context.currentTime;
    this.master.gain.setTargetAtTime(this.prefs.muted ? 0 : this.prefs.master / 100, at, 0.045);
    for (const [name, bus] of Object.entries(this.buses)) {
      const enabled = name !== "music" || this.prefs.musicEnabled;
      bus.gain.setTargetAtTime(enabled ? this.prefs[name] / 100 : 0, at, 0.055);
    }
    if (this.prefs.muted || !this.prefs.master) this.silenceEnvironment();
  }

  filter(type, frequency, q) {
    const filter = this.context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    return filter;
  }

  output(bus, pan) {
    if (!this.prefs.spatial || !pan || !this.context.createStereoPanner)
      return { input: bus, panner: null };
    const panner = this.context.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(bus);
    return { input: panner, panner };
  }

  oneShot(source, gain, at, span, level, destination, extra = null) {
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, level), at + Math.min(0.02, span / 4));
    gain.gain.exponentialRampToValueAtTime(0.0001, at + span);
    gain.connect(destination);
    this.nodes.add(source);
    source.onended = () => {
      this.nodes.delete(source);
      source.disconnect();
      gain.disconnect();
      extra?.disconnect();
    };
    source.start(at);
    source.stop(at + span + 0.015);
  }

  tone(destination, at, span, from, to, level, waveform) {
    const c = this.context;
    const source = c.createOscillator();
    const gain = c.createGain();
    source.type = waveform;
    source.frequency.setValueAtTime(from, at);
    source.frequency.exponentialRampToValueAtTime(Math.max(25, to), at + span);
    source.connect(gain);
    this.oneShot(source, gain, at, span, level, destination);
  }

  hiss(destination, at, span, frequency, q, level) {
    const c = this.context;
    const source = c.createBufferSource();
    const filter = this.filter("bandpass", frequency, q);
    const gain = c.createGain();
    source.buffer = this.noise;
    source.connect(filter).connect(gain);
    this.oneShot(source, gain, at, span, level, destination, filter);
  }

  play(key, pan = 0, intensity = 1) {
    if (!this.audible || (this.isController && (key !== "ui" || !this.prefs.feedback))) return;
    const channel = key === "ui" ? "ui" : "effects";
    if (!this.prefs[channel] || this.nodes.size > 54) return;
    const t = this.context.currentTime;
    if ((this.cooldowns.get(key) ?? -Infinity) > t) return;
    this.cooldowns.set(key, t + (["carHit", "carWall", "touch", "ballWall"].includes(key) ? 0.10 : 0.15));
    const [from, to, span, wave, noise, gain] = AUDIO_EVENTS[key];
    const timbre = key === "ui" ? null : this.theme;
    const pitch = timbre?.pitch || 1;
    const level = gain * Math.max(0.25, Math.min(1.25, intensity));
    const { input, panner } = this.output(this.buses[channel], pan);
    this.tone(input, t, span, from * pitch, to * pitch, level, timbre?.digital && noise > 0.2 ? "sawtooth" : wave);
    if (noise) this.hiss(input, t, span, timbre?.impact || 660, 0.75, level * noise);
    if (key === "goal" || key === "save" || key === "overtime" || key === "go") {
      this.tone(input, t + 0.08, span * 0.7, to * pitch * 1.5, to * pitch * 1.6, level * 0.35, "sine");
    }
    if (panner) setTimeout(() => panner.disconnect(), (span + 0.18) * 1000);
    if (["shot", "goal", "ownGoal", "save", "overtime", "end"].includes(key))
      this.duck(key === "goal" || key === "ownGoal" ? 1.2 : 0.65);
  }

  duck(seconds) {
    if (!this.context || this.isController) return;
    const t = this.context.currentTime;
    this.duckUntil = Math.max(this.duckUntil, t + seconds);
    const param = this.musicDuck.gain;
    param.cancelScheduledValues(t);
    param.setTargetAtTime(0.29, t, 0.055);
    param.setTargetAtTime(1, this.duckUntil, 0.32);
  }

  say(text, priority = 1) {
    if (!this.audible || this.isController || !this.prefs.speech || !this.prefs.announcer ||
        !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    if (this.activeVoice && priority <= this.activeVoice.priority) {
      // Discard incidental commentary while another call is playing.
      if (priority >= 4 && priority >= (this.nextVoice?.priority || 0))
        this.nextVoice = { text, priority, expires: performance.now() + 3500 };
      return;
    }
    if (this.activeVoice) this.cancelSpeech();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = 1.13;
    utterance.volume = Math.min(0.72, 0.86 * this.prefs.announcer * this.prefs.master / 10000);
    this.activeVoice = { utterance, priority };
    this.duck(Math.min(5, 0.8 + text.length / 17));
    const done = () => {
      if (this.activeVoice?.utterance !== utterance) return;
      clearTimeout(this.speechTimeout);
      this.activeVoice = null;
      const next = this.nextVoice;
      this.nextVoice = null;
      if (next && next.expires >= performance.now()) this.say(next.text, next.priority);
    };
    utterance.onend = utterance.onerror = done;
    this.speechTimeout = setTimeout(() => {
      if (this.activeVoice?.utterance !== utterance) return;
      this.cancelSpeech();
    }, 6500);
    try { window.speechSynthesis.speak(utterance); } catch { done(); }
  }

  cancelSpeech() {
    this.nextVoice = null;
    clearTimeout(this.speechTimeout);
    if (!this.activeVoice) return;
    this.activeVoice = null;
    window.speechSynthesis?.cancel();
  }

  setScene(scene, theme) {
    this.scene = scene;
    this.theme = theme;
  }

  serviceMusic() {
    if (!this.audible || document.hidden || !this.prefs.musicEnabled || !this.prefs.music || !this.theme) return;
    const c = this.context;
    const at = c.currentTime;
    const key = this.theme.id + ":" + this.scene;
    let track = this.tracks.at(-1);
    if (!track || track.key !== key) {
      if (track) {
        track.until = at + 0.55;
        track.gain.gain.setTargetAtTime(0.0001, at, 0.11);
      }
      const [tempo, volume, melody] = MUSIC_SCENES[this.scene];
      const gain = c.createGain();
      gain.gain.value = 0.0001;
      gain.connect(this.musicDuck);
      gain.gain.setTargetAtTime(volume, at, 0.15);
      track = { key, gain, theme: this.theme, scene: this.scene, melody, beat: 60 / (this.theme.bpm * tempo), next: at + 0.04, count: 0, until: Infinity };
      this.tracks.push(track);
      if (this.tracks.length > 2) this.tracks.shift().gain.disconnect();
    }
    while (this.tracks[0]?.until < at) this.tracks.shift().gain.disconnect();
    for (const part of this.tracks) {
      if (part.next < at - 0.15) part.next = at + 0.03;
      while (part.next < at + 0.15 && part.next < part.until) {
        this.musicStep(part);
        part.next += part.beat / 2;
        part.count++;
      }
    }
  }

  musicStep(track) {
    const { gain, theme, scene, melody, beat, next, count } = track;
    const step = count % 16;
    const root = theme.root * 2 ** (theme.progression[Math.floor(count / 16) % 4] / 12);
    const notes = scene === "defeat" ? [0, 3, 7] : theme.chord;
    const tense = scene === "final" || scene === "overtime";
    const subdued = scene === "defeat" || scene === "results";
    if (step === 0) {
      for (const offset of notes) {
        const pitch = root * 2 ** ((offset + 12) / 12);
        this.tone(gain, next, beat * 6.5, pitch, pitch, 0.025, "sine");
      }
    }
    if (step % 4 === 0 || (!subdued && step % 4 === 2)) {
      const bass = root * (step % 8 === 6 ? 1.5 : 1);
      this.tone(gain, next, beat * (subdued ? 1.5 : 0.72), bass, bass, 0.075, theme.bass);
      if (!subdued) this.tone(gain, next, 0.13, 104, 43, 0.099, "sine");
    }
    if (!subdued && step % 4 === 2)
      this.hiss(gain, next, 0.11, theme.drum, 0.55, 0.044);
    if (tense && step % 2 === 1)
      this.hiss(gain, next, 0.045, 4200, 0.7, 0.024);
    if (step % (subdued ? 4 : 2) === 0 || (tense && step % 4 === 3)) {
      const note = melody[Math.floor(count / 2) % melody.length];
      const pitch = root * 2 ** ((24 + note) / 12);
      this.tone(gain, next + (step % 4 === 2 ? 0.026 : 0), beat * 0.64, pitch, pitch, 0.041, theme.lead);
    }
  }

  loopNoise() {
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    source.start(0, Math.random() * this.noise.duration);
    return source;
  }

  createEngine() {
    const c = this.context;
    const gain = c.createGain();
    const motor = c.createOscillator();
    const motorFilter = this.filter("lowpass", 240, 1);
    const air = c.createGain();
    const airFilter = this.filter("bandpass", 750, 1);
    const noise = this.loopNoise();
    const output = c.createStereoPanner ? c.createStereoPanner() : c.createGain();
    gain.gain.value = air.gain.value = 0;
    motor.type = this.theme.motor;
    motor.frequency.value = this.theme.engine;
    motor.connect(motorFilter).connect(gain).connect(output);
    noise.connect(airFilter).connect(air).connect(output);
    output.connect(this.buses.engine);
    motor.start();
    return { motor, motorFilter, gain, air, airFilter, output, noise, speed: 0 };
  }

  stopEngine(voice) {
    const t = this.context.currentTime;
    voice.gain.gain.setTargetAtTime(0, t, 0.035);
    voice.air.gain.setTargetAtTime(0, t, 0.035);
    voice.motor.stop(t + 0.15);
    voice.noise.stop(t + 0.15);
    voice.noise.onended = () => {
      for (const key of ["output", "motor", "noise", "motorFilter", "airFilter", "gain", "air"]) voice[key].disconnect();
    };
  }

  silenceEnvironment() {
    for (const voice of this.voices.values()) this.stopEngine(voice);
    this.voices.clear();
    if (this.crowd) this.crowd.gain.gain.setTargetAtTime(0, this.context.currentTime, 0.12);
  }

  react(level) {
    if (this.audible) this.reaction = Math.max(this.reaction, level);
  }

  update(now, cars, active, stadium, tension, panForX) {
    if (!this.audible || this.isController || document.hidden || !this.theme || now - this.lastCarUpdate < 45) return;
    const elapsed = Math.min(0.3, (now - this.lastCarUpdate) / 1000);
    this.lastCarUpdate = now;
    const t = this.context.currentTime;
    const carsAudible = active && this.prefs.engine > 0;
    for (const [slot, voice] of this.voices) {
      if (carsAudible && cars.some((car) => car.slot === slot)) continue;
      this.stopEngine(voice);
      this.voices.delete(slot);
    }
    if (carsAudible) {
      for (const car of cars) {
        const speed = Math.hypot(car.vx, car.vy);
        if (!Number.isFinite(speed) || !Number.isFinite(car.a)) continue;
        let voice = this.voices.get(car.slot);
        if (!voice) {
          voice = this.createEngine();
          this.voices.set(car.slot, voice);
        }
        const rev = Math.min(1, speed / 560);
        const acceleration = Math.max(-1, Math.min(1, (speed - voice.speed) / Math.max(elapsed * 560, 1)));
        const skid = Math.min(1, Math.abs(car.vy * Math.cos(car.a) - car.vx * Math.sin(car.a)) / 120);
        voice.motor.frequency.setTargetAtTime(this.theme.engine * (1 + 2.6 * rev + acceleration * 0.2), t, 0.08);
        voice.motorFilter.frequency.setTargetAtTime(180 + rev * 640 + Math.max(0, acceleration) * 310, t, 0.09);
        voice.gain.gain.setTargetAtTime(0.018 + rev * 0.040 + Math.max(0, acceleration) * 0.014, t, 0.08);
        const boostLevel = car.boostRamp ?? (car.boosting ? 1 : 0);
        voice.airFilter.frequency.setTargetAtTime(
          boostLevel > 0.05
            ? 930 + (this.theme.boost - 930) * boostLevel * (0.65 + 0.35 * rev)
            : car.audioBrake
              ? 1780
              : 930,
          t,
          0.06,
        );
        voice.air.gain.setTargetAtTime(
          boostLevel * (0.068 + 0.042 * rev) + skid * 0.055 + (car.audioBrake ? rev * 0.06 : 0),
          t,
          0.065,
        );
        if (voice.output.pan) voice.output.pan.setTargetAtTime(this.prefs.spatial ? panForX(car.x) : 0, t, 0.075);
        voice.speed = speed;
      }
    }
    if (!this.crowd && stadium && this.prefs.crowd) {
      const source = this.loopNoise();
      const filter = this.filter("bandpass", this.theme.crowd, 0.7);
      const voices = this.filter("bandpass", 1370, 2.1);
      const swell = this.context.createGain();
      const gain = this.context.createGain();
      gain.gain.value = 0;
      swell.gain.value = 0;
      source.connect(filter).connect(gain);
      source.connect(voices).connect(swell).connect(gain);
      gain.connect(this.buses.crowd);
      this.crowd = { source, filter, voices, swell, gain };
    }
    if (this.crowd) {
      this.reaction *= Math.exp(-elapsed * 1.10);
      const swell = 0.88 + 0.07 * Math.sin(t * 2.37) + 0.05 * Math.sin(t * 4.13);
      this.crowd.filter.frequency.setTargetAtTime(this.theme.crowd + tension * 380 + this.reaction * 610, t, 0.30);
      this.crowd.voices.frequency.setTargetAtTime(1170 + this.reaction * 780 + 250 * swell, t, 0.22);
      this.crowd.swell.gain.setTargetAtTime(0.22 + swell * this.reaction * 0.60, t, 0.18);
      this.crowd.gain.gain.setTargetAtTime(stadium ? (0.036 + tension * 0.048 + this.reaction * 0.23) * swell : 0, t, 0.15);
    }
  }

  visibility() {
    if (!this.context) return;
    if (document.hidden) {
      this.cancelSpeech();
      this.silenceEnvironment();
      this.context.suspend().catch(() => {});
    } else if (!this.prefs.muted) {
      this.context.resume().catch(() => {});
    }
  }

  dispose() {
    this.cancelSpeech();
    clearInterval(this.scheduler);
    if (this.context && this.context.state !== "closed") this.context.close().catch(() => {});
  }
}

const ARENA_THEMES = {
  neon: {
    id: "neon", name: "Neon City", description: "Night skyline, violet rails and a reflective blue pitch.",
    sky: ["#101334", "#38235a"], surface: ["#152e48", "#16253d"],
    accent: "#77a5ff", light: "#e68aff", lines: "#6889ac", ground: "#101b34",
    engine: 62, motor: "sawtooth", boost: 1420, impact: 850, crowd: 870, pitch: 1.04,
    bpm: 119, root: 43.65, progression: [0, -3, 4, 2], chord: [0, 3, 7], bass: "triangle", lead: "triangle", drum: 1020,
  },
  space: {
    id: "space", name: "Space Arena", description: "Orbital dome, starlight and white-blue energy goals.",
    sky: ["#040b20", "#202e51"], surface: ["#23394a", "#142738"],
    accent: "#79eaff", light: "#dceaff", lines: "#6f8da4", ground: "#0d1b2c",
    engine: 55, motor: "triangle", boost: 2450, impact: 1300, crowd: 610, pitch: 1.22,
    bpm: 94, root: 36.71, progression: [0, 5, 2, -2], chord: [0, 5, 9], bass: "sine", lead: "sine", drum: 790,
  },
  desert: {
    id: "desert", name: "Desert Stadium", description: "Amber sunset, canyon silhouettes and a copper pitch.",
    sky: ["#39213e", "#9f5738"], surface: ["#4a3a25", "#2d2923"],
    accent: "#ffc479", light: "#fff1ac", lines: "#a18c63", ground: "#2b2125",
    engine: 44, motor: "sawtooth", boost: 760, impact: 440, crowd: 460, pitch: 0.78,
    bpm: 107, root: 41.20, progression: [0, 3, -2, 5], chord: [0, 3, 7], bass: "triangle", lead: "sine", drum: 520,
  },
  cyber: {
    id: "cyber", name: "Cyber Arena", description: "Green circuitry, holographic rails and hex-grid turf.",
    sky: ["#051522", "#123745"], surface: ["#103f3a", "#102726"],
    accent: "#64f9cb", light: "#81eaff", lines: "#64a59d", ground: "#071f26",
    engine: 75, motor: "square", boost: 1830, impact: 1680, crowd: 966, pitch: 1.34, digital: true,
    bpm: 132, root: 49, progression: [0, 2, -3, 5], chord: [0, 4, 7], bass: "triangle", lead: "triangle", drum: 1630,
  },
};
const ARENA_IDS = Object.keys(ARENA_THEMES);

function arenaTheme(id) {
  return Object.hasOwn(ARENA_THEMES, id) ? ARENA_THEMES[id] : ARENA_THEMES.neon;
}

class ArenaManager {
  constructor() {
    this.selected = "neon";
    try {
      const saved = localStorage.getItem("turbo-arena-arena");
      if (saved === "random" || ARENA_IDS.includes(saved)) this.selected = saved;
    } catch {}
    this.active = this.selected === "random" ? "neon" : this.selected;
    this.matchArena = null;
    this.effects = Array.from({ length: 34 }, (_, i) => ({
      x: this.seed(i + 35), y: this.seed(i + 130), speed: 0.009 + this.seed(i + 247) * 0.023,
    }));
    this.goal = null;
    this.adaptive = true;
    try { this.adaptive = localStorage.getItem("turbo-arena-adaptive") !== "off"; } catch {}
    this.slowSamples = 0;
    this.fastSamples = 0;
    this.reduced = false;
    this.sampleAt = 0;
  }

  get theme() {
    return arenaTheme(this.active);
  }

  select(id, ready) {
    if (id !== "random" && !ARENA_IDS.includes(id)) return;
    this.selected = id;
    if (ready && id !== "random") this.active = id;
    try { localStorage.setItem("turbo-arena-arena", id); } catch {}
  }

  beginMatch() {
    if (this.selected === "random") {
      const choices = ARENA_IDS.filter((id) => id !== this.matchArena);
      this.active = choices[Math.floor(Math.random() * choices.length)];
    } else this.active = this.selected;
    this.matchArena = this.active;
    this.goal = null;
  }

  sample(now, frameMs, running) {
    if (!this.adaptive || !running || now - this.sampleAt < 1000) return;
    this.sampleAt = now;
    this.slowSamples = frameMs > 24 ? this.slowSamples + 1 : 0;
    this.fastSamples = frameMs < 19 ? this.fastSamples + 1 : 0;
    if (this.slowSamples >= 3) this.reduced = true;
    if (this.fastSamples >= 6) this.reduced = false;
  }

  quality(quality) {
    if (!this.adaptive || !this.reduced) return quality;
    return quality === "high" ? "medium" : "low";
  }

  seed(index) {
    const n = Math.sin(index * 91.767 + 10.15) * 43758.5453;
    return n - Math.floor(n);
  }

  background(g, pitch, theme, quality) {
    const { W, H, L, R, T, B, CORNER, G1, G2, CENTER_R, PEN_W, PEN_H } = pitch;
    const cx = W / 2, cy = H / 2;
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, theme.sky[0]);
    sky.addColorStop(0.60, theme.sky[1]);
    sky.addColorStop(1, theme.ground);
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);
    this.scenery(g, pitch, theme);
    g.save();
    g.beginPath();
    g.roundRect(L, T, R - L, B - T, CORNER);
    g.clip();
    const surface = g.createLinearGradient(L, T, R, B);
    surface.addColorStop(0, theme.surface[0]);
    surface.addColorStop(0.52, theme.surface[1]);
    surface.addColorStop(1, theme.surface[0]);
    g.fillStyle = surface;
    g.fillRect(L, T, R - L, B - T);
    g.globalAlpha = theme.id === "cyber" ? 0.13 : 0.07;
    g.strokeStyle = theme.accent;
    g.lineWidth = 1;
    g.beginPath();
    for (let x = L + 24; x < R; x += 34) {
      g.moveTo(x, T);
      g.lineTo(theme.id === "desert" ? x + 38 : x, B);
    }
    for (let y = T + 24; y < B; y += 28) {
      g.moveTo(L, y);
      g.lineTo(R, y);
    }
    g.stroke();
    if (theme.id === "cyber") {
      for (let x = L + 70; x < R; x += 115) {
        for (const y of [T + 42, B - 42]) {
          g.beginPath();
          for (let j = 0; j < 6; j++) {
            const a = j * Math.PI / 3;
            g.lineTo(x + Math.cos(a) * 18, y + Math.sin(a) * 18);
          }
          g.closePath();
          g.stroke();
        }
      }
    }
    if (theme.id === "neon" || theme.id === "space") {
      const gloss = g.createLinearGradient(0, T, 0, B);
      gloss.addColorStop(0, theme.accent + "32");
      gloss.addColorStop(0.30, theme.accent + "00");
      gloss.addColorStop(0.75, theme.light + "00");
      gloss.addColorStop(1, theme.light + "26");
      g.fillStyle = gloss;
      g.globalAlpha = 0.65;
      g.fillRect(L, T, R - L, B - T);
    }
    g.restore();

    g.strokeStyle = theme.lines;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx, T);
    g.lineTo(cx, B);
    g.moveTo(cx + CENTER_R, cy);
    g.arc(cx, cy, CENTER_R, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = theme.lines;
    g.beginPath();
    g.arc(cx, cy, 4, 0, Math.PI * 2);
    g.fill();
    this.goals(g, pitch, theme, quality);
    g.fillStyle = theme.light + "33";
    g.font = "800 22px system-ui";
    g.textAlign = "center";
    g.fillText(theme.name.toUpperCase(), cx, cy + 34);
  }

  scenery(g, { W, H, L, R, T, B }, theme) {
    const { id, accent, light } = theme;
    if (id === "neon") {
      for (let i = 0; i < W / 26; i++) {
        const h = 16 + this.seed(i) * 54;
        const x = i * 26;
        g.fillStyle = i % 2 ? "#11192e" : "#1e2042";
        g.fillRect(x, T + 7 - h, 20, h);
        g.fillRect(x - 7, B - 6, 25, Math.max(12, h - 5));
        g.fillStyle = i % 3 ? accent + "70" : light + "b0";
        for (let y = T + 5 - h; y < T - 4; y += 8) {
          g.fillRect(x + 4, y, 4, 3);
          if (this.seed(i + y) > 0.3) g.fillRect(x + 12, y, 4, 3);
        }
      }
      g.font = "bold 9px system-ui";
      g.fillStyle = light;
      g.fillText("NEON CITY", L + 34, T - 8);
      g.fillStyle = accent;
      g.fillText("NIGHT LEAGUE", R - 104, B + 19);
    } else if (id === "space") {
      for (let i = 0; i < 125; i++) {
        g.fillStyle = i % 7 ? "#b1d1ef85" : "#ffffff";
        g.fillRect(this.seed(i + 340) * W, this.seed(i + 517) * H, i % 7 ? 1 : 2, 1);
      }
      const planet = g.createRadialGradient(W * 0.89, 2, 4, W * 0.94, T + 14, 89);
      planet.addColorStop(0, "#bcceff");
      planet.addColorStop(0.62, "#415f83");
      planet.addColorStop(1, "#121a32");
      g.fillStyle = planet;
      g.beginPath();
      g.arc(W * 0.94, T + 14, 68, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = "#a2efff64";
      g.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        g.beginPath();
        g.ellipse(W / 2, H / 2, W / 2 - 7 - i * 12, H / 2 - 8 - i * 5, 0, Math.PI, Math.PI * 2);
        g.stroke();
      }
    } else if (id === "desert") {
      g.fillStyle = "#ffd08d";
      g.beginPath();
      g.arc(W * 0.82, T + 6, 38, 0, Math.PI * 2);
      g.fill();
      for (let row = 0; row < 2; row++) {
        g.fillStyle = row ? "#3a2427" : "#66363c";
        g.beginPath();
        g.moveTo(0, T + 34);
        for (let i = 0; i <= 24; i++)
          g.lineTo(i * W / 24, T + 19 - this.seed(i + row * 24) * (row ? 27 : 53));
        g.lineTo(W, H);
        g.lineTo(0, H);
        g.fill();
      }
      for (let i = 0; i < W / 37; i++) {
        g.fillStyle = i % 2 ? "#815738" : "#563927";
        g.fillRect(i * 37 + 5, B + 7, 23, 10);
      }
    } else {
      g.strokeStyle = accent + "45";
      g.lineWidth = 1;
      for (let i = 0; i < W / 24; i++) {
        const x = i * 24;
        const y = 4 + this.seed(i) * (T - 10);
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x, y);
        g.lineTo(x + 12, y);
        g.lineTo(x + 12, T + 3);
        g.stroke();
        g.fillStyle = light + "75";
        g.fillRect(x + 12, B + 6 + this.seed(i + 20) * 20, 8, 2);
      }
    }
    g.globalAlpha = 0.35;
    for (let x = L + 15; x < R; x += 22) {
      g.fillStyle = this.seed(x) > 0.5 ? accent : light;
      g.fillRect(x, T - 5, 10, 2);
      g.fillRect(x, B + 4, 10, 2);
    }
    g.globalAlpha = 1;
  }

  goals(g, { L, R, T, B, CORNER, CY, G1, G2, PEN_W, PEN_H }, theme, quality) {
    for (const [x, team, side] of [[L, "#49e4ff", -1], [R, "#ff9a51", 1]]) {
      const depth = 45 * side;
      g.fillStyle = team + "29";
      g.fillRect(Math.min(x, x + depth), G1, 45, G2 - G1);
      g.strokeStyle = team;
      g.lineWidth = 3;
      g.strokeRect(Math.min(x, x + depth), G1, 45, G2 - G1);
      g.lineWidth = 1;
      g.globalAlpha = 0.43;
      g.beginPath();
      for (let y = G1 + 9; y < G2; y += 10) {
        g.moveTo(x, y);
        g.lineTo(x + depth, y);
      }
      for (let dx = 9; dx < 45; dx += 9) {
        g.moveTo(x + dx * side, G1);
        g.lineTo(x + dx * side, G2);
      }
      g.stroke();
      g.globalAlpha = 1;
      g.strokeStyle = theme.lines;
      g.strokeRect(side < 0 ? x : x - PEN_W, CY - PEN_H / 2, PEN_W, PEN_H);
      g.strokeStyle = theme.accent;
      g.lineWidth = theme.id === "desert" ? 5 : 3;
      if (quality === "high") {
        g.shadowColor = theme.accent;
        g.shadowBlur = 11;
      }
      if (theme.id === "cyber") g.setLineDash([13, 3]);
      const curveX = x - side * CORNER;
      g.beginPath();
      g.moveTo(curveX, T);
      g.arcTo(x, T, x, G1, CORNER);
      g.lineTo(x, G1);
      g.moveTo(x, G2);
      g.arcTo(x, B, curveX, B, CORNER);
      g.lineTo(curveX, B);
      g.stroke();
      g.setLineDash([]);
      g.shadowBlur = 0;
      for (const y of [G1, G2]) {
        g.fillStyle = theme.id === "desert" ? theme.light : team;
        if (theme.id === "cyber" || theme.id === "desert") {
          g.fillRect(x - 5, y - 5, 10, 10);
        } else {
          g.beginPath();
          g.arc(x, y, theme.id === "space" ? 7 : 5, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  }

  preview(canvas, pitch, id) {
    const g = canvas.getContext("2d");
    if (!g) return;
    g.save();
    g.scale(canvas.width / pitch.W, canvas.height / pitch.H);
    this.background(g, pitch, arenaTheme(id), "medium");
    g.restore();
  }

  goalEvent(x, y, now) {
    this.goal = { x, y, start: now, id: this.active };
  }

  drawEffects(g, pitch, now, quality, reducedMotion) {
    const goal = this.goal;
    const theme = this.theme;
    const tier = reducedMotion ? "low" : this.quality(quality);
    if (tier !== "low") {
      const count = tier === "high" ? 34 : 14;
      g.save();
      for (let i = 0; i < count; i++) {
        const dot = this.effects[i];
        const x = (dot.x + now * dot.speed / 1000) % 1 * pitch.W;
        const y = dot.y * pitch.H;
        if (x > pitch.L + 12 && x < pitch.R - 12 && y > pitch.T + 10 && y < pitch.B - 10) continue;
        g.globalAlpha = 0.20 + (Math.sin(now * 0.002 + i) + 1) * 0.17;
        g.fillStyle = i % 3 ? theme.accent : theme.light;
        g.fillRect(x, y, theme.id === "desert" ? 5 : 2, theme.id === "cyber" ? 2 : 1.5);
      }
      g.fillStyle = theme.light;
      g.globalAlpha = 0.26 + Math.sin(now * 0.003) * 0.16;
      const sweep = (now / 20) % (pitch.R - pitch.L);
      if (theme.id === "cyber") {
        g.fillRect(pitch.L + sweep, pitch.T - 5, 18, 2);
        g.fillRect(pitch.R - sweep, pitch.B + 4, 18, 2);
      } else if (theme.id === "neon") {
        g.fillRect(pitch.L + 27, pitch.T - 17, 88, 12);
        g.fillRect(pitch.R - 112, pitch.B + 8, 76, 12);
      } else if (theme.id === "space" && tier === "high") {
        g.fillRect(pitch.L + sweep, pitch.T - 18, 3, 11);
      }
      g.restore();
    }
    if (!goal) return;
    const t = (now - goal.start) / 1000;
    if (t >= 0.85) {
      this.goal = null;
      return;
    }
    const range = 25 + t * (theme.id === "desert" ? 200 : 280);
    g.save();
    g.globalAlpha = (1 - t / 0.85) * (reducedMotion ? 0.30 : 0.75);
    g.strokeStyle = theme.accent;
    g.lineWidth = theme.id === "desert" ? 6 : 3;
    if (tier === "high") {
      g.shadowColor = theme.accent;
      g.shadowBlur = 12;
    }
    if (tier === "low") {
      g.strokeRect(goal.x - 18, goal.y - 18, 36, 36);
    } else if (theme.id === "cyber") {
      g.strokeRect(goal.x - range, goal.y - range, range * 2, range * 2);
      g.strokeStyle = theme.light;
      g.strokeRect(goal.x - range * 0.72, goal.y - range * 0.72, range * 1.44, range * 1.44);
    } else {
      g.beginPath();
      g.ellipse(goal.x, goal.y, range, range * (theme.id === "desert" ? 0.45 : 0.78), 0, 0, Math.PI * 2);
      g.stroke();
      if (theme.id === "space" || theme.id === "neon") {
        g.beginPath();
        g.strokeStyle = theme.light;
        g.arc(goal.x, goal.y, range * 0.62, 0, Math.PI * 2);
        g.stroke();
      }
    }
    g.restore();
  }
}

// Browser entry point and optional dependency-free local phone host.
if (typeof window === "undefined") startLanHost();
else startBrowserGame();

function startBrowserGame() {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const ALL_SLOTS = ["blue", "blue2", "orange", "orange2"];
  const HASH_KEYS = { blue: "b", blue2: "b2", orange: "o", orange2: "o2" };
  const PLAYER_ID = { blue: "P1", blue2: "P2", orange: "P3", orange2: "P4" };
  const TEAM_COLOR = { blue: "#49e4ff", orange: "#ff9a51" };
  const DEFAULT_2V2_COLORS = {
    blue: "#316BFF",
    blue2: "#00E5FF",
    orange: "#FF364F",
    orange2: "#FF9B24",
  };
  const CAR_COLOR_PROFILES = {
    boomerang: {
      slots: ["blue", "blue2", "orange"],
      defaults: { blue: "#2587FF", blue2: "#FF8524", orange: "#21ED86" },
      storageKey: "turbo-arena-car-colors-boomerang",
    },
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
  const is2v2Mode = (m) => m === "boomerang" || m === "bot2v2" || m === "local2v2";
  const carFormat = (mode) => mode === "boomerang" ? mode : (is2v2Mode(mode) ? "2v2" : "1v1");
  const playerId = (s, format) => (format === "1v1" && s === "orange" ? "P2" : PLAYER_ID[s]);
  const isLocalMode = (m) => m === "boomerang" || m === "local" || m === "local2v2";
  const VALID_MODES = ["boomerang", "bot", "local", "bot2v2", "local2v2"];
  const VALID_DIFFICULTIES = ["easy", "normal", "hard", "expert", "rookie", "pro", "elite"];
  const DIFF_ALIAS = { rookie: "easy", pro: "normal", elite: "expert" };
  function normalizeDifficulty(v) {
    const mapped = DIFF_ALIAS[v] || v;
    return ["easy", "normal", "hard", "expert"].includes(mapped) ? mapped : "normal";
  }
  const AI_DIFFICULTY = {
    easy: {
      aiRate: 12,
      predHorizon: 0.28,
      aimJitter: 24,
      boostMin: 38,
      useDash: false,
      shotAlign: 0.56,
      saveSense: 0.72,
      wallRebound: false,
      skillScale: 0.88,
    },
    normal: {
      aiRate: 20,
      predHorizon: 0.58,
      aimJitter: 10,
      boostMin: 22,
      useDash: false,
      shotAlign: 0.46,
      saveSense: 0.9,
      wallRebound: true,
      skillScale: 0.95,
    },
    hard: {
      aiRate: 28,
      predHorizon: 0.88,
      aimJitter: 4,
      boostMin: 12,
      useDash: true,
      shotAlign: 0.38,
      saveSense: 1,
      wallRebound: true,
      skillScale: 1,
    },
    expert: {
      aiRate: 36,
      predHorizon: 1.15,
      aimJitter: 0,
      boostMin: 6,
      useDash: true,
      shotAlign: 0.32,
      saveSense: 1,
      wallRebound: true,
      skillScale: 1,
    },
  };
  let showAiTags = false;
  try {
    showAiTags = localStorage.getItem("turbo-arena-ai-tags") === "1";
  } catch {}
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
  const audioManager = new AudioManager(isPad);
  const arenas = isPad ? null : new ArenaManager();
  const carColorsByFormat = {
    boomerang: loadCarColors(CAR_COLOR_PROFILES.boomerang),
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
  const stick = { pointer: null, rect: null, scale: 1, x: 0, y: 0, timer: null, lastSent: 0 };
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
      const isTrio = (isPad ? remoteState?.mode : matchMode) === "boomerang";
      const profile = isTrio ? { slots: trioSlots } : CAR_COLOR_PROFILES[format];
      if (!isPad && !profile.slots.includes(selected)) selected = profile.slots[0];
      if (shownFormat !== format) {
        shownFormat = format;
        shownColor = null;
        pending = null;
        status.textContent = "";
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
        showColor(color);
      }
      team.textContent = isTrio ? (home[selected] || "Spectator") :
        slotTeam(selected) === "blue" ? "Blue team" : "Orange team";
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
      stickX: stick.x,
      stickY: stick.y,
    };
    for (const control of pointers.values()) input[control] = true;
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
  const padControls = {
    stick: $("thumbstick"),
    boost: $("padBoostBtn"),
    dash: $("padDashBtn"),
  };
  const padButtons = [padControls.boost, padControls.dash];
  function updatePadHeader() {
    const format = carFormat(remoteState?.mode);
    const active = CAR_COLOR_PROFILES[format].slots.includes(slot);
    const label = playerId(slot, format);
    const team = slotTeam(slot);
    const name = padPrefs.name || cleanName(remoteState?.names?.[slot]);
    setText("padUsername", name || "Player " + label.slice(1));
    if (remoteState?.mode === "boomerang")
      return setText("padTeam", home[slot] ? label + " · " + home[slot] : "Spectator");
    setText("padTeam", label + " · " + (active ? teamName(team) + " Team" : "2v2 slot"));
  }

  // Bound stored offsets and sizes to each control's own space after rotation.
  function applyPadLayout() {
    for (const [key, control] of Object.entries(padControls)) {
      const lane = control.parentElement;
      const size = key === "stick" ? padPrefs.stickSize : padPrefs.btnSize;
      const position = padPrefs.positions[key];
      const diameter = control.offsetWidth;
      if (!diameter) continue;
      const width = lane.clientWidth;
      const height = lane.clientHeight;
      const scale = Math.min(size, (Math.min(width, height) - 6) / diameter);
      if (key === "stick") stick.scale = scale;
      const radius = scale * diameter / 2 + 2;
      const x = control.offsetLeft + diameter / 2;
      const y = control.offsetTop + diameter / 2;
      const dx = clamp(position.x, radius - x, width - x - radius);
      const dy = clamp(position.y, radius - y, height - y - radius);
      control.style.setProperty("--size", scale);
      control.style.setProperty("--x", dx + "px");
      control.style.setProperty("--y", dy + "px");
    }
    if (stick.pointer !== null) stick.rect = padControls.stick.getBoundingClientRect();
  }
  let editingLayout = false;
  function setLayoutEditMode(on) {
    if (on) clearInput();
    editingLayout = on;
    document.body.classList.toggle("editing-layout", on);
    $("layoutEditBar").hidden = !on;
    if (on) setPadSettingsOpen(false);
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
        origX = parseFloat(el.style.getPropertyValue("--x")) || 0;
        origY = parseFloat(el.style.getPropertyValue("--y")) || 0;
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
    padButtons.forEach((button) => {
      button.classList.toggle("pressed", input[button.dataset.control]);
    });
    sendPadInput(true);
  }

  function paintStick(x, y) {
    $("stickKnob").style.transform = "translate(" + x + "px, " + y + "px)";
    const control = padControls.stick;
    control.classList.toggle("active", stick.pointer !== null);
    const horizontal = stick.x < -0.18 ? "left" : stick.x > 0.18 ? "right" : "";
    const vertical = stick.y < -0.18 ? "up" : stick.y > 0.18 ? "down" : "";
    const direction = (horizontal + " " + vertical).trim();
    if (control.dataset.direction !== direction) control.dataset.direction = direction;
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
    if (isPad) resetStick();
    inputChanged();
  }

  function setupThumbstick() {
    document.documentElement.classList.add("phone-pad");
    const control = padControls.stick;
    $("padDeck").addEventListener("contextmenu", (event) => event.preventDefault());
    function move(event) {
      const rect = stick.rect;
      const radius = rect.width * 0.32;
      if (!radius) return;
      const x = (event.clientX - rect.left - rect.width / 2) / radius;
      const y = (event.clientY - rect.top - rect.height / 2) / radius;
      const magnitude = Math.hypot(x, y);
      const deadZone = 0.12;
      const visualScale = radius / (stick.scale * Math.max(1, magnitude));
      const sens = padPrefs.sensitivity || 1;
      const scaledMag = Math.min(
        1,
        ((magnitude - deadZone) / (1 - deadZone)) * sens,
      );
      const gain = magnitude > deadZone ? scaledMag / magnitude : 0;
      stick.x = Math.round(x * gain * 100) / 100;
      stick.y = Math.round(y * gain * 100) / 100;
      paintStick(x * visualScale, y * visualScale);
    }

    control.addEventListener("pointerdown", (event) => {
      if (editingLayout || stick.pointer !== null || event.button !== 0) return;
      stick.rect = control.getBoundingClientRect();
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
    if ($("resultsDialog").open || $("padResultsDialog").open || $("historyDialog").open || $("arenaDialog").open || $("tournamentDialog").open) return;
    if (isPad && (!$("padSettingsModal").hidden || editingLayout)) {
      if (e.key === "Escape") {
        if (editingLayout) setLayoutEditMode(false);
        else setPadSettingsOpen(false);
      }
      return;
    }
    if (e.target.matches("select,input,textarea")) return;
    if (e.target.matches("button") && e.key === "Enter") return;
    const a = routeKey(e);
    if (a) {
      e.preventDefault();
      if (!isPad) keyboardCar = a[0];
      held.add(a.join(":"));
      inputChanged();
    } else if (!e.repeat && !isPad && e.key.toLowerCase() === "p") {
      togglePause();
    } else if (!e.repeat && !isPad && e.key.toLowerCase() === "f") {
      toggleFullscreen();
    } else if (!e.repeat && !isPad && e.key.toLowerCase() === "g") {
      togglePerfHud();
    } else if (e.key === "Escape" && !isPad) {
      setSettingsOpen(false);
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
    audioManager.visibility();
  });
  window.addEventListener("pagehide", () => {
    leaving = true;
    audioManager.dispose();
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

  function syncPadLink(online) {
    const link = $("padLink");
    const rtt = online ? remoteState?.rtt : null;
    const measured = Number.isFinite(rtt) && rtt >= 0;
    const status = !online ? "offline" : !measured ? "connected" :
      rtt >= 150 ? "poor" : rtt >= 80 ? "elevated" : "healthy";
    const latency = measured ? Math.round(rtt) + " ms" : online ? "– ms" : "Offline";
    if (link.dataset.status !== status) link.dataset.status = status;
    setText("padLatency", latency);
    const text = !online ? "Disconnected" : measured ? "Connected · " + latency : "Connected · Latency unavailable";
    if (link.title !== text) {
      link.title = text;
      link.setAttribute("aria-label", text);
    }
    const phase = online ? remoteState?.phase || "ready" : "offline";
    const live = phase === "playing";
    setText("remotePhase", live ? "LIVE" : phase === "countdown" ? "Kickoff" : phase.toUpperCase());
    $("remotePhase").classList.toggle("live", live);
    const number = online && remoteState?.sequence;
    const showNumber = number > 0 && phase !== "ready";
    const counter = $("padMatchNumber");
    if (showNumber === counter.hidden) counter.hidden = !showNumber;
    if (showNumber) setText("padMatchNumber", "Match " + number);
  }

  function syncPadSetup(online) {
    const ready = online && !!remoteState;
    const details = $("padMatchDetails");
    if (details.hidden === ready) details.hidden = !ready;
    if (!ready) {
      setText("padMatchInfo", "Waiting for the arena.");
      return;
    }
    const state = remoteState;
    setText("padMatchInfo", MATCH_MODE_NAMES[state.mode] + " · " + fmt(state.duration));
    setText("padSetupArena", state.arenaChoice === "random" ? "Random" : arenaTheme(state.arenaChoice || state.arena).name);
    setText("padSetupDifficulty", isLocalMode(state.mode) ? "Off" : state.difficulty);
    setText("padSetupGraphics", state.graphics);
    setText("padSetupPerf", state.perfHud ? "On" : "Off");
  }

  let lastEnergy, lastCharge;
  function syncPadEnergy(online) {
    const active = online && remoteState?.carColors?.[slot];
    const value = active ? remoteState[slot + "Boost"] : null;
    const energy = Number.isFinite(value) ? clamp(Math.round(value), 0, 100) : null;
    if (lastEnergy !== energy) {
      lastEnergy = energy;
      const meter = $("padEnergy");
      const color = energy >= 75 ? "cyan" : energy >= 40 ? "blue" : energy >= 15 ? "orange" : "red";
      meter.style.setProperty("--energy", "var(--" + color + ")");
      if (energy === null) meter.removeAttribute("aria-valuenow");
      else meter.setAttribute("aria-valuenow", energy);
      meter.setAttribute("aria-valuetext", energy === null ? "Unavailable" : energy + "%");
      setText("remoteBoost", energy === null ? "––%" : energy + "%");
      $("remoteBar").style.transform = "scaleX(" + (energy ?? 0) / 100 + ")";
    }
    const disabled = Number.isFinite(value) && value < BOOST_CONFIG.minActivateEnergy;
    if (padControls.boost.getAttribute("aria-disabled") !== String(disabled))
      padControls.boost.setAttribute("aria-disabled", String(disabled));
    const isBoosting = !!(active && remoteState.boosting?.[slot]);
    padControls.boost.classList.toggle("boosting", isBoosting);
    const charge = active ? remoteState.dashCharge?.[slot] ?? 100 : 100;
    if (charge !== lastCharge) {
      lastCharge = charge;
      padControls.dash.classList.toggle("cooling", charge < 100);
      padControls.dash.style.setProperty("--charge", charge + "%");
    }
  }

  function syncPadScore(id, score) {
    const el = $(id);
    const previous = el.textContent;
    if (previous === String(score)) return;
    setText(id, String(score));
    if (score > Number(previous) && !motionQuery.matches && remoteState.graphics !== "low")
      el.classList.add("score-pop");
  }

  function connection() {
    if (isPad) {
      const online = Date.now() - lastGame < 2200;
      if (!online) reactions.hidden = true;
      if (!online && lastGame) {
        lastGame = 0;
        clearInput();
      }
      refreshCarEditor(online);
      $("dot").classList.toggle("online", online);
      setText("connection", online ? "Arena connected" : "Waiting for arena");
      updatePadHeader();
      syncPadLink(online);
      syncPadResults(online);
      syncPadArena(online);
      syncPadEnergy(online);
      if (!$("padSettingsModal").hidden) syncPadSetup(online);
      if (!remoteState) return;
      $("padDeck").classList.toggle("low-effects", remoteState.graphics === "low");
      const three = remoteState.mode === "boomerang";
      $("remoteBlue").previousElementSibling.textContent = three ? "P1" : "Blue";
      $("remoteOrange").previousElementSibling.textContent = three ? "P3" : "Orange";
      syncPadScore("remoteBlue", remoteState.blue);
      syncPadScore("remoteOrange", remoteState.orange);
      setText("remoteTime", fmt(remoteState.time));
      setText("padClockLabel", remoteState.mode === "boomerang" ? "P2 · " + remoteState.topScore : remoteState.overtime ? "OT" : "Time");
      return;
    }

    let connected = 0;
    const two = is2v2Mode($("mode")?.value || matchMode);
    for (const s of ALL_SLOTS) {
      const online = live(s);
      if (online && (!trio() || s !== "orange2")) connected++;
      const dot = $(s + "Dot");
      const conn = $(s + "Conn");
      if (dot) dot.classList.toggle("online", online);
      if (conn) conn.textContent = online ? "Online" : "Offline";
      const qrDot = $("qrDot-" + s);
      if (qrDot) qrDot.classList.toggle("online", online);
    }
    document.querySelectorAll('[data-p2="true"]').forEach((el) => {
      el.hidden = trio() ? !!el.querySelector("#orange2Dot") : !two && !live("blue2") && !live("orange2");
    });
    $("dot").classList.toggle("online", connected > 0);
    $("connection").textContent =
      connected === 0
        ? "Waiting for controller"
        : connected === 1
          ? "1 controller connected"
          : connected + " controllers connected";
  }

  let reactionId = "", goalSerial = 0, reactionEnd = 0, sentGoal = "";
  const reacted = new Set();
  const reactions = element("div", "goal-reactions");
  reactions.hidden = true;
  (isPad ? $("padDeck") : document.querySelector(".gamepanel")).append(reactions);
  if (isPad) {
    for (const emoji of taunts) {
      const button = element("button", "", emoji);
      button.type = "button";
      button.onclick = () => {
        const goal = remoteState?.reactionId;
        if (!goal || sentGoal === goal) return;
        post("action", { action: "reaction", goal, emoji });
        sentGoal = goal;
        reactions.hidden = true;
      };
      reactions.append(button);
    }
  }
  function showReaction(s, message) {
    const data = readReaction(message);
    if (!data || !reactionId || data.goal !== reactionId || performance.now() >= reactionEnd ||
        reacted.has(s) || !activeSlots().includes(s)) return;
    reacted.add(s);
    const label = playerId(s, carFormat(matchMode));
    const chip = element("span", "", (slotNames[s] || label) + " " + data.emoji);
    reactions.append(chip);
    reactions.hidden = false;
    setTimeout(() => {
      chip.remove();
      reactions.hidden = !reactions.childElementCount;
    }, 2100);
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
        const goal = remoteState?.reactionId;
        const eligible = remoteState?.mode === "boomerang" ? trioSlots :
          CAR_COLOR_PROFILES[carFormat(remoteState?.mode)].slots;
        reactions.hidden = !goal || goal === sentGoal || !eligible.includes(slot);
        connDirty = true;
      } else if (message.type === "hello") {
        lastGame = now;
        sendPadInput(true);
        connDirty = true;
      } else if (message.type === "bye") {
        lastGame = 0;
        clearInput();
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
      if (matchStats && phase !== "over" && ALL_SLOTS.includes(peer.slot)) {
        if (peer.slot === "blue") careerEligible = false;
        if (!matchHumanSlots.has(peer.slot)) matchHumanSlots.add(peer.slot);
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
      if (message.action === "reaction" && message.role === "controller" && peer.slot === message.slot)
        showReaction(peer.slot, message);
      if (message.action === "settings" && ALL_SLOTS.includes(peer.slot) &&
          typeof message.name === "string") {
        const name = cleanName(message.name);
        if ((slotNames[peer.slot] || "") !== name) {
          slotNames[peer.slot] = name;
          updateModeLabels();
          sendState(true);
        }
      }
      if (message.action === "rematch-request" && message.role === "controller" &&
          phase === "over" && peer.slot === message.slot && finalResult?.id === readRematchId(message) &&
          finalResult.players.some((player) => player.slot === peer.slot) && !rematchRequests.has(peer.slot)) {
        rematchRequests.add(peer.slot);
        renderRematchRequests();
        sendState(true);
      }
      if (message.action === "car-color" && message.role === "controller") {
        const edit = readCarColorEdit(message);
        const format = carFormat(matchMode);
        if (
          edit?.format === format &&
          peer.slot === message.slot &&
          activeSlots().includes(peer.slot)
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
      if (isPad) {
        $("phoneControlHint").hidden = false;
        $("phoneControlHint").textContent = "Slot occupied. Close the other controller and reload.";
      }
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
        // The desktop HUD averages all peers. Send each phone its own recent RTT.
        const rtt = Date.now() - entry.rttAt < 3500 ? entry.rtt : null;
        sendReliable(entry, { ...message, state: { ...message.state, rtt } });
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
            const elapsed = performance.now() - data.t;
            if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 5000) {
              entry.rtt = Math.round(elapsed);
              entry.rttAt = Date.now();
            }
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
          } else if (data.type === "action" && kind === "ctrl" &&
                     slotConns.get(peerSlot)?.ctrl === conn &&
                     ["settings", "rematch-request", "reaction"].includes(data.action)) {
            const fields = data.action === "reaction" ? readReaction(data) : data.action === "settings"
              ? (typeof data.name === "string" ? { name: cleanName(data.name) } : null)
              : (readRematchId(data) ? { resultId: data.resultId } : null);
            if (fields) receive(
              {
                type: "action",
                id: peerId,
                role: "controller",
                slot: peerSlot,
                action: data.action,
                ...fields,
              },
              true,
            );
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
      hintEl.hidden = !text;
      hintEl.textContent = text;
      retryBtn.hidden = !showRetry;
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
              setPadHint("");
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

    retryBtn.onclick = () => {
      retries = 0;
      occupied = false;
      openPeer();
    };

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
  ARENAS.boomerang = { ...ARENAS["2v2"], CY: 263 };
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
    difficulty = "normal",
    time = 90,
    blue = 0,
    orange = 0,
    countdown = 0,
    goalWait = 0,
    overtime = false,
    lastFrame = 0,
    lastSync = 0,
    shake = 0,
    flash = 0,
    particles = [],
    pads = [];
  let matchStats = null;
  const DASH_COOLDOWN = 1.25;
  let matchSequence = 0;
  let careerEligible = false;
  let finalResult = null;
  let lastLiveStatsAt = 0;
  const impactCounters = {};
  const impactTimes = {};
  let lastSoundTick = -Infinity;
  let lastCallout = -Infinity;
  let calloutTimer = null;
  const matchHumanSlots = new Set();
  const rematchRequests = new Set();
  const trio = () => matchMode === "boomerang";
  const trioSlots = CAR_COLOR_PROFILES.boomerang.slots;
  let topScore = 0;
  const scoreOf = s => s === "blue" ? blue : s === "orange" ? orange : topScore;
  const trioBoard = () => trioSlots.map(s => PLAYER_ID[s] + " " + scoreOf(s)).join("   /   ");
  const activeSlots = () => trio() ? trioSlots :
    CAR_COLOR_PROFILES[carFormat(matchMode)].slots;
  const isBotSlot = (s) => {
    if (live(s)) return false;
    if (matchMode === "bot") return s === "orange";
    if (matchMode === "bot2v2") return s !== "blue";
    return false;
  };
  const BOOST_CONFIG = {
    maxEnergy: 100,
    consumePerSec: 34,
    rechargePerSec: 9.5,
    rechargeDelay: 0.28,
    minActivateEnergy: 2,
    lowWarningEnergy: 20,
    reserveEnergy: 12,
    accel: 640,
    rampRate: 9.5,
    maxSpeed: 505,
    airMultiplier: 0.85,
    padRefill: 38,
    padCooldown: 4,
    exhaustFadeRate: 5.5,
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
      boost: BOOST_CONFIG.maxEnergy,
      boostRamp: 0,
      boostFade: 0,
      boostDelay: 0,
      boostBurst: 0,
      boostRecharging: false,
      airborne: false,
      audioLowWarned: false,
      audioDepleted: false,
      sparkAcc: 0,
      aiState: "ATTACK",
      aiAimSeed: (Math.random() - 0.5) * 2,
      stuckTimer: 0,
      recoverTimer: 0,
      recoverTurn: 1,
      prevX: x,
      prevY: y,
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
  let bgCacheKey = "";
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
  function buildBgCache(cacheKey) {
    const off = document.createElement("canvas");
    off.width = W;
    off.height = H;
    arenas.background(off.getContext("2d"), ARENAS[carFormat(matchMode)], arenas.theme, arenas.quality(graphics));
    bgCanvas = off;
    bgCacheKey = cacheKey;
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
    if (arenas.quality(graphics) !== "low") {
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
    const a = trio() ? ARENAS.boomerang : ARENAS[two ? "2v2" : "1v1"];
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
      invalidateCaches();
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
  function sendState(force = false) {
    if (isPad) return;
    const now = performance.now();
    if (!force && now - lastStatePushAt < 95) return;
    lastStatePushAt = now;
    const dashCharge = {};
    for (const car of cars) {
      if (car.cool > 0) dashCharge[car.slot] = Math.floor(100 * (1 - car.cool / DASH_COOLDOWN));
    }
    post("state", {
      state: {
        phase,
        mode: matchMode,
        topScore,
        reactionId: performance.now() < reactionEnd ? reactionId : "",
        difficulty,
        graphics,
        sound: !audioManager.prefs.muted,
        arena: arenas.active,
        arenaChoice: arenas.selected,
        sequence: matchSequence,
        impacts: { ...impactCounters },
        perfHud: perf.showHud,
        names: { ...slotNames },
        carColors: carColorsByFormat[carFormat(matchMode)],
        carColorReplies: { ...carColorReplies },
        ...(finalResult && { result: finalResult, rematchSlots: [...rematchRequests] }),
        duration: Number($("duration").value) || 90,
        blue,
        orange,
        time,
        rtt: null,
        overtime,
        dashCharge,
        blueBoost: carBySlot("blue")?.boost ?? 100,
        blue2Boost: carBySlot("blue2")?.boost ?? 100,
        orangeBoost: carBySlot("orange")?.boost ?? 100,
        orange2Boost: carBySlot("orange2")?.boost ?? 100,
        boosting: {
          blue: !!carBySlot("blue")?.boosting,
          blue2: !!carBySlot("blue2")?.boosting,
          orange: !!carBySlot("orange")?.boosting,
          orange2: !!carBySlot("orange2")?.boosting,
        },
      },
    });
  }
  function updateBoostMeter(boxId, barId, valId, tagId, etaId, carsList) {
    let total = 0,
      anyBoost = false,
      anyRecharge = false;
    for (let i = 0; i < carsList.length; i++) {
      const c = carsList[i];
      total += c ? c.boost : 100;
      if (c?.boosting) anyBoost = true;
      if (c?.boostRecharging) anyRecharge = true;
    }
    const avg = carsList.length ? total / carsList.length : 100;
    const isLow = avg <= BOOST_CONFIG.lowWarningEnergy;
    const box = getHudEl(boxId);
    if (box) {
      box.classList.toggle("is-boosting", anyBoost);
      box.classList.toggle("is-recharging", !anyBoost && anyRecharge);
      box.classList.toggle("is-low", isLow);
    }
    const bar = getHudEl(barId);
    const scaleKey = barId + ":sx";
    const scaleVal = (clamp(avg, 0, 100) / 100).toFixed(3);
    if (bar && _lastHud[scaleKey] !== scaleVal) {
      _lastHud[scaleKey] = scaleVal;
      bar.style.transform = "scaleX(" + scaleVal + ")";
    }
    if (carsList.length === 2) {
      const a = Math.round(carsList[0]?.boost ?? 100);
      const b = Math.round(carsList[1]?.boost ?? 100);
      setText(valId, a + "% · " + b + "%");
    } else {
      setText(valId, Math.round(avg) + "%");
    }
    const tag = getHudEl(tagId);
    if (tag) {
      const txt = anyBoost ? "ACTIVE" : isLow ? "LOW" : anyRecharge ? "CHARGE" : "";
      if (tag.hidden === !!txt) tag.hidden = !txt;
      if (txt) setText(tagId, txt);
    }
    const missing = BOOST_CONFIG.maxEnergy - avg;
    setText(
      etaId,
      !anyBoost && anyRecharge && missing > 1
        ? "~" + (missing / BOOST_CONFIG.rechargePerSec).toFixed(1) + "s"
        : "",
    );
  }
  function hud() {
    if (trio()) setText("matchLabel", "P2 · RIGHT  " + topScore);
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
    updateBoostMeter(
      "blueBoostBox",
      "blueBar",
      "blueBoost",
      "blueBoostTag",
      "blueBoostEta",
      two && !trio() ? [carBySlot("blue"), carBySlot("blue2")] : [carBySlot("blue")],
    );
    updateBoostMeter(
      "orangeBoostBox",
      "orangeBar",
      "orangeBoost",
      "orangeBoostTag",
      "orangeBoostEta",
      two && !trio() ? [carBySlot("orange"), carBySlot("orange2")] : [carBySlot("orange")],
    );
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
    $("chooseArena").disabled = on;
    $("setupHint").textContent = on
      ? "Match in progress. Settings unlock when it ends."
      : "Change settings before kickoff or after a match.";
  }
  function resetPitch() {
    applyArena(is2v2Mode(matchMode));
    cars = activeSlots().map(makeCar);
    if (trio()) {
      pads = [];
      for (const edge of arms) {
        pads.push({ x: CX + edge.x * 231, y: CY + edge.y * 231, cd: 0 });
        Object.assign(carBySlot(edge.slot), {
          x: CX + edge.x * 182, y: CY + edge.y * 182,
          a: Math.atan2(-edge.y, -edge.x)
        });
      }
    }
    ball = { x: CX, y: CY, vx: 0, vy: 0 };
    pads.forEach((p) => (p.cd = 0));
    particles = [];
    shake = 0;
    flash = 0;
    if (arenas) arenas.goal = null;
    refreshCarEditor();
  }
  function kickoff() {
    resetPitch();
    matchStats.resetPossession();
    countdown = 3;
    phase = "countdown";
    updateArenaLabel();
    announce("3");
    refreshAudioScene();
    audioManager.play("count");
    audioManager.say("Three!", 3);
  }
  let activeTournamentMatch = null;
  function updateModeLabels() {
    const m = matchMode;
    const two = is2v2Mode(m);
    const orangeId = playerId("orange", carFormat(m));
    setText("blue2PeerLabel", trio() ? "Right P2" : "Blue P2");
    setText("orangePeerLabel", trio() ? "Bottom P3" : "Orange " + orangeId);
    setText("orangePairSlot", trio() ? "Bottom / Player 3" : "Orange / Player " + orangeId.slice(1));
    if (activeTournamentMatch) {
      $("orangeName").textContent = (activeTournamentMatch.orangeName || "RIVAL").toUpperCase();
      $("matchLabel").textContent = activeTournamentMatch.matchLabel || "TOURNAMENT";
      if ($("blueScore").previousElementSibling) {
        $("blueScore").previousElementSibling.textContent =
          (activeTournamentMatch.blueName || "YOU").toUpperCase();
      }
      return;
    }
    if (trio()) {
      $("blueScore").previousElementSibling.textContent = "P1 · LEFT";
      $("orangeName").textContent = "P3 · BOTTOM";
      setText("matchLabel", "P2 · RIGHT  " + topScore);
      return;
    }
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
  function startMatch() {
    if (isPad) return;
    if (phase === "paused") {
      togglePause();
      return;
    }
    if (!["ready", "over"].includes(phase)) return;
    if (activeTournamentMatch) {
      const tm = activeTournamentMatch;
      matchMode = tm.mode;
      difficulty = normalizeDifficulty(tm.difficulty);
      time = tm.duration;
      if (tm.arena === "random") {
        arenas.active = ARENA_IDS[Math.floor(Math.random() * ARENA_IDS.length)];
      } else {
        arenas.active = tm.arena;
      }
    } else {
      matchMode = $("mode").value;
      difficulty = normalizeDifficulty($("difficulty").value);
      time = syncDurationSelect($("duration"), matchMode);
      arenas.beginMatch();
    }
    const isRematch = phase === "over";
    hideResults();
    resetCallout();
    audioManager.cancelSpeech();
    audioManager.silenceEnvironment();
    updateArenaLabel();
    const banner = $("champFinalBanner");
    if (banner) {
      const showFinal = !!activeTournamentMatch?.isFinal;
      banner.hidden = !showFinal;
      if (showFinal) {
        setText(
          "champFinalBannerText",
          (activeTournamentMatch.tournamentName || "TURBO CUP").toUpperCase() +
            " · CHAMPIONSHIP FINAL",
        );
      }
    }
    finalResult = null;
    rematchRequests.clear();
    matchSequence++;
    careerEligible = !live("blue");
    matchHumanSlots.clear();
    for (const s of activeSlots()) if (!isBotSlot(s)) matchHumanSlots.add(s);
    matchStats = createMatchStats(activeSlots(), ARENAS[carFormat(matchMode)], BR);
    topScore = blue = orange = 0;
    reactionId = "";
    overtime = false;
    updateModeLabels();
    $("overlay").hidden = true;
    $("pause").disabled = false;
    $("pause").textContent = "Pause";
    lockSetup(true);
    kickoff();
    if (isRematch && !activeTournamentMatch) audioManager.say("Let's go again! Three!", 4);
    else if (activeTournamentMatch?.isFinal) audioManager.say("Championship final! Three!", 5);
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
    refreshAudioScene();
    hud();
    sendState(true);
  }
  function finish() {
    if (!matchStats || phase === "over") return;
    phase = "over";
    announce("");
    if (trio()) {
      const high = Math.max(blue, orange, topScore);
      const leaders = trioSlots.filter(s => scoreOf(s) === high);
      const title = leaders.length === 1 ? PLAYER_ID[leaders[0]] + " wins!" : "Draw";
      lockSetup(false);
      $("pause").disabled = true;
      overlay("BOOMERANG", title, trioBoard(), "Play again");
      hud();
      sendState(true);
      return;
    }
    const winner = blue === orange ? null : blue > orange ? "blue" : "orange";
    const players = matchStats.snapshot(resultIdentity);
    finalResult = {
      id: id + "-" + matchSequence,
      arena: arenas.active,
      date: Date.now(),
      mode: matchMode,
      difficulty,
      blue,
      orange,
      winner,
      duration: matchStats.duration,
      overtime,
      players,
      ...matchAwards(players, winner),
    };
    const tourHook = activeTournamentMatch;
    const banner = $("champFinalBanner");
    if (banner) banner.hidden = true;
    if (tourHook && typeof onTournamentMatchFinished === "function") {
      onTournamentMatchFinished(tourHook, finalResult);
    }
    saveMatchHistory(finalResult, careerEligible);
    record.played++;
    record.goals += blue;
    if (blue > orange) record.wins++;
    try {
      localStorage.setItem("turbo-arena-record", JSON.stringify(record));
    } catch {}
    renderRecord();
    lockSetup(false);
    $("pause").disabled = true;
    hud();
    sendState(true);
    showResults(finalResult);
  }
  function scoreGoal(team) {
    if (phase !== "playing") return;
    let outcome;
    if (trio()) {
      const defender = team;
      team = ball.last === defender ? ball.previous : ball.last;
      matchStats.trioGoal(team, defender);
      outcome = ball.last === defender ? "own" : "scored";
      if (team === "blue2") topScore++;
    } else outcome = matchStats.goal(team);
    if (team === "blue") blue++;
    if (team === "orange") orange++;
    reactionId = id + "-" + matchSequence + "-" + ++goalSerial;
    reacted.clear();
    setTimeout(() => {
      if (reactionId && performance.now() >= reactionEnd) {
        reactionId = "";
        sendState(true);
      }
    }, 5100);
    reactionEnd = performance.now() + 5000;
    phase = "goal";
    goalWait = 2;
    shake = 12;
    flash = 0.65;
    const theme = arenas.theme;
    arenas.goalEvent(ball.x, ball.y, performance.now());
    burst(ball.x, ball.y, theme.accent, 49, 260, theme.id);
    burst(ball.x, ball.y, theme.light, 26, 310, theme.id);
    announce(
      !team ? "OWN GOAL · NO POINT" : (trio() ? PLAYER_ID[team] : team.toUpperCase()) + " GOAL!",
      trio() && team ? carColorsByFormat.boomerang[team] : TEAM_COLOR[team],
    );
    audioManager.play(outcome === "own" ? "ownGoal" : "goal", pitchPan(ball.x));
    audioManager.react(1);
    const first = blue + orange + topScore === 1;
    if (outcome === "own" || overtime || first) {
      const call = overtime ? "Golden goal!" : outcome === "own" ? "Own goal!" : "First goal!";
      matchCallout(call, 6, 1500, true);
    }
    hud();
    sendState(true);
  }
  function pitchPan(x) {
    return Number.isFinite(x) ? Math.max(-0.65, Math.min(0.65, (x - CX) / Math.max(1, R - CX) * 0.65)) : 0;
  }

  function resetCallout() {
    clearTimeout(calloutTimer);
    $("matchCallout").hidden = true;
    lastCallout = -Infinity;
  }

  function matchCallout(text, priority, duration = 1400, force = false) {
    const now = performance.now();
    if (!force && now - lastCallout < 2500) return;
    lastCallout = now;
    setText("matchCallout", text);
    $("matchCallout").hidden = false;
    clearTimeout(calloutTimer);
    calloutTimer = setTimeout(() => { $("matchCallout").hidden = true; }, duration);
    audioManager.say(text, priority);
  }

  function noteImpact(slot, strength) {
    if (strength < 145) return;
    const now = performance.now();
    if (now - (impactTimes[slot] ?? -Infinity) < 250) return;
    impactTimes[slot] = now;
    impactCounters[slot] = (impactCounters[slot] || 0) + 1;
  }

  function wallImpact(entity, speed, post = false) {
    if (speed < 24) return;
    audioManager.play(entity === ball ? (post ? "post" : "ballWall") : "carWall", pitchPan(entity.x), speed / 255);
    if (entity !== ball) noteImpact(entity.slot, speed);
  }

  function burst(x, y, color, n, speed, shape = null) {
    const preset = GFX_PRESETS[arenas.quality(graphics)];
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
        shape,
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
        if (restitution > 0) wallImpact(e, vn);
      }
    }
    return true;
  }
  // Zero-allocation ball trajectory predictor (exact game drag, wall & curved-corner bounce).
  const PRED_STEPS = 24;
  const PRED_DT = 0.05;
  const _predX = new Float64Array(PRED_STEPS);
  const _predY = new Float64Array(PRED_STEPS);
  const _predTmp = { x: 0, y: 0, vx: 0, vy: 0 };
  const _ballPredInfo = {
    frameId: -1,
    count: 0,
    threatTeam: null,
    threatTime: Infinity,
    threatY: 270,
    rebounded: false,
  };
  let aiTickId = 0;
  function predictBallTrajectory(horizon) {
    if (_ballPredInfo.frameId === aiTickId) return _ballPredInfo;
    _ballPredInfo.frameId = aiTickId;
    const steps = Math.min(PRED_STEPS, Math.max(2, Math.ceil(horizon / PRED_DT)));
    const drag = Math.exp(-0.4 * PRED_DT);
    _predTmp.x = ball.x;
    _predTmp.y = ball.y;
    _predTmp.vx = ball.vx;
    _predTmp.vy = ball.vy;
    let threatTeam = null;
    let threatTime = Infinity;
    let threatY = CY;
    let rebounded = false;
    for (let i = 0; i < steps; i++) {
      _predTmp.x += _predTmp.vx * PRED_DT;
      _predTmp.y += _predTmp.vy * PRED_DT;
      _predTmp.vx *= drag;
      _predTmp.vy *= drag;
      const inMouth = _predTmp.y > G1 + BR && _predTmp.y < G2 - BR;
      if (inMouth) {
        if (_predTmp.x < L - BR && threatTeam === null) {
          threatTeam = "blue";
          threatTime = (i + 1) * PRED_DT;
          threatY = _predTmp.y;
        } else if (_predTmp.x > R + BR && threatTeam === null) {
          threatTeam = "orange";
          threatTime = (i + 1) * PRED_DT;
          threatY = _predTmp.y;
        }
      }
      if (clampToCorner(_predTmp, BR, 0.92, true)) {
        rebounded = true;
      } else {
        if (_predTmp.y < T + BR || _predTmp.y > B - BR) {
          _predTmp.y = clamp(_predTmp.y, T + BR, B - BR);
          _predTmp.vy *= -0.86;
          rebounded = true;
        }
        if (_predTmp.x < L + BR && !inMouth) {
          _predTmp.x = L + BR;
          _predTmp.vx = Math.abs(_predTmp.vx) * 0.86;
          rebounded = true;
        } else if (_predTmp.x > R - BR && !inMouth) {
          _predTmp.x = R - BR;
          _predTmp.vx = -Math.abs(_predTmp.vx) * 0.86;
          rebounded = true;
        }
      }
      _predX[i] = _predTmp.x;
      _predY[i] = _predTmp.y;
    }
    _ballPredInfo.count = steps;
    _ballPredInfo.threatTeam = threatTeam;
    _ballPredInfo.threatTime = threatTime;
    _ballPredInfo.threatY = threatY;
    _ballPredInfo.rebounded = rebounded;
    return _ballPredInfo;
  }

  const _botTarget = { x: 0, y: 0, vx: 0, vy: 0 };
  const _goalSamples = [0, 0, 0, 0, 0];
  function botInput(c) {
    const s = c.botInput || (c.botInput = blank());
    s.up = s.down = s.left = s.right = s.boost = s.dash = false;
    const cfg = AI_DIFFICULTY[normalizeDifficulty(difficulty)];
    const dir = c.team === "blue" ? 1 : -1;
    const ownGoalX = c.team === "blue" ? L : R;
    const enemyGoalX = c.team === "blue" ? R : L;
    const dx = ball.x - c.x;
    const dy = ball.y - c.y;
    const dist = Math.hypot(dx, dy);

    // Match-state awareness (score & clock pressure).
    const ownScore = c.team === "blue" ? blue : orange;
    const enemyScore = c.team === "blue" ? orange : blue;
    const scoreDiff = ownScore - enemyScore;
    const lateLosing = scoreDiff < 0 && time <= 25;
    const lateWinning = scoreDiff > 0 && time <= 25;

    // Stuck detection & natural wall-recovery (uses normal car controls, zero teleporting).
    const moved = Math.hypot(c.x - (c.prevX ?? c.x), c.y - (c.prevY ?? c.y));
    c.prevX = c.x;
    c.prevY = c.y;
    const stepDt = 1 / cfg.aiRate;
    if (c.recoverTimer > 0) {
      c.recoverTimer = Math.max(0, c.recoverTimer - stepDt);
      c.aiState = "RECOVER";
      s.down = true;
      s.left = c.recoverTurn < 0;
      s.right = c.recoverTurn > 0;
      return s;
    }
    const nearWall = c.x < L + 34 || c.x > R - 34 || c.y < T + 34 || c.y > B - 34;
    if (nearWall && moved < 3.2 && dist > 38) {
      c.stuckTimer = (c.stuckTimer || 0) + stepDt;
      if (c.stuckTimer >= 0.45) {
        c.stuckTimer = 0;
        c.recoverTimer = 0.42;
        c.recoverTurn = angleDiff(Math.atan2(CY - c.y, CX - c.x), c.a) >= 0 ? -1 : 1;
        c.aiState = "RECOVER";
        s.down = true;
        s.left = c.recoverTurn < 0;
        s.right = c.recoverTurn > 0;
        return s;
      }
    } else {
      c.stuckTimer = Math.max(0, (c.stuckTimer || 0) - stepDt * 2);
    }

    // Real-time ball trajectory prediction with wall & curved-corner rebounds.
    const traj = predictBallTrajectory(cfg.predHorizon);
    const estStep = clamp(
      Math.floor(Math.min(dist / 420, cfg.predHorizon) / PRED_DT) - 1,
      0,
      Math.max(0, traj.count - 1),
    );
    const bx = cfg.wallRebound
      ? _predX[estStep]
      : clamp(ball.x + ball.vx * Math.min(dist / 430, cfg.predHorizon), L + BR, R - BR);
    const by = cfg.wallRebound
      ? _predY[estStep]
      : clamp(ball.y + ball.vy * Math.min(dist / 430, cfg.predHorizon), T + BR, B - BR);

    // 2v2 dynamic role coordination (ETA-to-ball-behind prevents double-committing).
    let mate = null;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (o.team === c.team && o.slot !== c.slot) {
        mate = o;
        break;
      }
    }
    let isSupport = false;
    let isDefender = false;
    if (mate) {
      const myWrong = (c.x - bx) * dir > 8;
      const mateWrong = (mate.x - bx) * dir > 8;
      const myEta = Math.hypot(bx - c.x, by - c.y) + (myWrong ? 115 : 0);
      const mateEta = Math.hypot(bx - mate.x, by - mate.y) + (mateWrong ? 115 : 0);
      const mateThreatened = traj.threatTeam === c.team && Math.abs(mate.x - ownGoalX) < Math.abs(c.x - ownGoalX);
      if (mateThreatened || (myEta > mateEta + 48 && !lateLosing)) {
        isSupport = true;
        isDefender =
          lateWinning ||
          traj.threatTeam === c.team ||
          (c.team === "blue" ? bx < CX - 40 : bx > CX + 40);
      }
    }

    // Pick clearest open lane in opponent's goal mouth (dodge defenders/AFK goalie).
    _goalSamples[0] = G1 + 26;
    _goalSamples[1] = G1 + 48;
    _goalSamples[2] = CY;
    _goalSamples[3] = G2 - 48;
    _goalSamples[4] = G2 - 26;
    let aimY = CY;
    let bestClear = -1;
    for (let si = 0; si < 5; si++) {
      const cy = _goalSamples[si];
      const lx = enemyGoalX - bx;
      const ly = cy - by;
      const lenSq = lx * lx + ly * ly || 1;
      let minClear = 999;
      for (let ei = 0; ei < cars.length; ei++) {
        const e = cars[ei];
        if (e.team === c.team) continue;
        const t = clamp(((e.x - bx) * lx + (e.y - by) * ly) / lenSq, 0, 1);
        if (t > 0.05 && t < 0.98) {
          const px = bx + lx * t;
          const py = by + ly * t;
          const clr = Math.hypot(e.x - px, e.y - py);
          if (clr < minClear) minClear = clr;
        }
      }
      const score = minClear - Math.abs(cy - CY) * 0.08;
      if (score > bestClear) {
        bestClear = score;
        aimY = cy;
      }
    }
    // Slight difficulty-scaled aim imperfection (slowly drifts, zero cheating).
    if (cfg.aimJitter > 0) {
      aimY = clamp(aimY + Math.sin(time * 1.4 + c.aiAimSeed * 3) * cfg.aimJitter, G1 + 20, G2 - 20);
    }

    // Goal-threat detection: sprint back to intercept/clear incoming shots.
    const ballHeadingHome = ball.vx * dir < -100;
    const directThreat = traj.threatTeam === c.team && traj.threatTime <= 1.2 * cfg.saveSense;
    const ownGoalSave =
      !isSupport &&
      (directThreat ||
        (ballHeadingHome &&
          (c.x - ball.x) * dir > -25 &&
          Math.abs(ball.x - ownGoalX) > 30));

    // Unit vector from predicted ball toward open goal target.
    let sdx = enemyGoalX - bx;
    let sdy = aimY - by;
    const sLen = Math.hypot(sdx, sdy) || 1;
    sdx /= sLen;
    sdy /= sLen;

    // Strict wrong-side check (both actual and predicted ball) prevents own-goals.
    const cdx = bx - c.x;
    const cdy = by - c.y;
    const cDist = Math.hypot(cdx, cdy) || 1;
    const ux = cdx / cDist;
    const uy = cdy / cDist;
    const rawSideDot =
      ((ball.x - c.x) / (dist || 1)) * sdx +
      ((ball.y - c.y) / (dist || 1)) * sdy;
    const sideDot = Math.min(ux * sdx + uy * sdy, rawSideDot);
    const wrongSide =
      (c.x - ball.x) * dir > 4 || (c.x - bx) * dir > 4 || sideDot < 0.25;

    const perpX = -sdy;
    const perpY = sdx;
    const cross = (ball.x - c.x) * perpX + (ball.y - c.y) * perpY;

    let tx,
      ty,
      shouldStrike = false,
      avoidBall = false,
      saving = false;

    if (isSupport) {
      if (isDefender) {
        c.aiState = "DEFEND";
        tx = clamp(ownGoalX + dir * (lateWinning ? 78 : 115), L + 55, R - 55);
        ty = clamp(CY + (by - CY) * 0.45, G1 + 8, G2 - 8);
      } else {
        c.aiState = "SUPPORT";
        // Midfield rebound slot trailing the attacker — never crowds the ball.
        tx = clamp(bx - dir * (lateLosing ? 155 : 210), L + 65, R - 65);
        ty = clamp(CY + (by - CY) * 0.35 + (by < CY ? 62 : -62), T + 65, B - 65);
      }
    } else if (ownGoalSave) {
      saving = true;
      c.aiState = "DEFEND";
      const tToGoal = Math.abs((ownGoalX - ball.x) / (ball.vx || -dir));
      const interceptY = clamp(
        traj.threatTeam === c.team
          ? traj.threatY
          : ball.y + ball.vy * Math.min(tToGoal, 1.2),
        G1 + 12,
        G2 - 12,
      );
      tx = ownGoalX + dir * 32;
      ty = interceptY;
      // Overtake cleanly on a parallel lane instead of bumping ball homeward.
      if (Math.abs(c.y - ball.y) < 44 && dist < 130) {
        ty = ball.y + (ball.y < CY ? 62 : -62);
        avoidBall = dist < 62;
      }
      tx = clamp(tx, L + 24, R - 24);
      ty = clamp(ty, T + 26, B - 26);
    } else if (wrongSide) {
      c.aiState = "RECOVER";
      const topRoom = ball.y - (T + 38);
      const botRoom = B - 38 - ball.y;
      let sideSign = cross >= 0 ? -1 : 1;
      if (topRoom < 90 && botRoom > topRoom) sideSign = 1;
      else if (botRoom < 90 && topRoom > botRoom) sideSign = -1;
      tx = clamp(bx - dir * 74, L + 34, R - 34);
      ty = clamp(by + sideSign * (dist < 85 ? 72 : 54), T + 34, B - 34);
      if (dist < 62) avoidBall = true;
    } else {
      const shotAngle = Math.atan2(sdy, sdx);
      const headingErr = Math.abs(angleDiff(shotAngle, c.a));
      const crossBall = Math.abs((ball.x - c.x) * sdy - (ball.y - c.y) * sdx);
      const alignThreshold = lateLosing ? cfg.shotAlign + 0.08 : cfg.shotAlign;
      const linedUp = sideDot > 0.78 && headingErr < alignThreshold && crossBall < 18;
      if (linedUp && dist < 195) {
        shouldStrike = true;
        c.aiState = "SHOOT";
        tx = ball.x + sdx * 22;
        ty = ball.y + sdy * 22;
      } else {
        c.aiState = cfg.wallRebound && traj.rebounded && dist < 240 ? "INTERCEPT" : "ATTACK";
        const backDist = clamp(cDist * 0.36, CR + BR - 3, 76);
        tx = bx - sdx * backDist;
        ty = by - sdy * backDist;
      }
      tx = clamp(tx, L + 24, R - 24);
      ty = clamp(ty, T + 24, B - 24);
    }

    // Teammate separation: steer gently around close teammates to avoid clumping/collisions.
    if (mate) {
      const mdx = c.x - mate.x;
      const mdy = c.y - mate.y;
      const mDist = Math.hypot(mdx, mdy);
      if (mDist > 0.1 && mDist < 68) {
        const push = (68 - mDist) * 0.85;
        tx += (mdx / mDist) * push;
        ty += (mdy / mDist) * push;
      }
    }

    // Side-wall push bias: drive ball diagonally out toward goal instead of pinning on wall.
    if (!isSupport && !wrongSide && (ball.y < T + 52 || ball.y > B - 52)) {
      ty = clamp(
        shouldStrike ? ball.y + (ball.y < CY ? 6 : -6) : ty,
        T + 26,
        B - 26,
      );
    }

    _botTarget.x = clamp(tx, L + 24, R - 24);
    _botTarget.y = clamp(ty, T + 24, B - 24);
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

    const rammingOwnGoal =
      avoidBall && toBallErr < 0.85 && (ball.x - c.x) * dir < 15;
    if (rammingOwnGoal) {
      s.down = true;
      s.up = false;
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

    // Avoid boosting straight into a wall ahead.
    const fx = Math.cos(c.a);
    const fy = Math.sin(c.a);
    const wallAhead =
      (fx > 0.35 && c.x > R - 62) ||
      (fx < -0.35 && c.x < L + 62) ||
      (fy > 0.35 && c.y > B - 62) ||
      (fy < -0.35 && c.y < T + 62);

    const minBoost = lateLosing ? Math.max(4, cfg.boostMin - 10) : cfg.boostMin;
    const safeToBoost =
      !isSupport &&
      !rammingOwnGoal &&
      !avoidBall &&
      !wallAhead &&
      Math.abs(err) < 0.25 &&
      (saving ||
        shouldStrike ||
        (!wrongSide && targetDist > 90) ||
        (wrongSide && dist > 135));
    s.boost =
      safeToBoost &&
      c.boost > (shouldStrike || saving ? 4 : minBoost) &&
      (cfg !== AI_DIFFICULTY.easy || shouldStrike);
    s.dash =
      cfg.useDash &&
      !isSupport &&
      !rammingOwnGoal &&
      shouldStrike &&
      bestClear > CR + BR + 6 &&
      Math.abs(err) < 0.2 &&
      dist < (lateLosing ? 120 : 105);
    return s;
  }
  function moveCar(c, input, dt, isBot) {
    const xBefore = c.x;
    const yBefore = c.y;
    const boostBefore = c.boost;
    const difficultyScale = isBot
      ? AI_DIFFICULTY[normalizeDifficulty(difficulty)].skillScale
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
    const wasBoosting = c.boosting;
    const canBoost = wasBoosting
      ? c.boost > 0.1
      : c.boost >= BOOST_CONFIG.minActivateEnergy;
    const boost = input.boost && canBoost;
    if (!input.boost || c.boost > 6) c.audioDepleted = false;
    if (c.boost > BOOST_CONFIG.lowWarningEnergy + 8) c.audioLowWarned = false;
    if (boost && !wasBoosting && !c.audioDepleted) {
      audioManager.play("boost", pitchPan(c.x), isBot ? 0.65 : 0.9);
      c.boostBurst = 1;
      if (arenas.quality(graphics) !== "low" && !motionQuery.matches) {
        burst(
          c.x - fx * 20,
          c.y - fy * 20,
          carColorsByFormat[carFormat(matchMode)][c.slot],
          6,
          135,
          arenas.theme.id,
        );
      }
    } else if (!boost && wasBoosting && c.boost > 1) {
      audioManager.play("boostRelease", pitchPan(c.x), isBot ? 0.5 : 0.72);
    }
    c.boosting = boost;
    if (boost) {
      c.boostDelay = BOOST_CONFIG.rechargeDelay;
      c.boostRecharging = false;
      const drainScale = c.boost <= BOOST_CONFIG.reserveEnergy ? 0.82 : 1;
      c.boost = clamp(
        c.boost - BOOST_CONFIG.consumePerSec * drainScale * dt,
        0,
        BOOST_CONFIG.maxEnergy,
      );
      if (
        c.boost <= BOOST_CONFIG.lowWarningEnergy &&
        c.boost > 2 &&
        !c.audioLowWarned &&
        !isBot
      ) {
        c.audioLowWarned = true;
        audioManager.play("boostLow", pitchPan(c.x), 0.75);
      }
      if (c.boost <= 0.1 && !c.audioDepleted) {
        c.audioDepleted = true;
        c.boosting = false;
        audioManager.play("empty", pitchPan(c.x), 0.72);
      }
    } else {
      if (c.boostDelay > 0) c.boostDelay = Math.max(0, c.boostDelay - dt);
      const canRecharge =
        c.boostDelay <= 0 && c.boost < BOOST_CONFIG.maxEnergy;
      c.boostRecharging = canRecharge;
      if (canRecharge) {
        c.boost = clamp(
          c.boost + BOOST_CONFIG.rechargePerSec * dt,
          0,
          BOOST_CONFIG.maxEnergy,
        );
      }
    }
    // Smooth thrust ramp & flame/burst fade (eliminates jerky on/off snaps).
    c.boostRamp = boost
      ? Math.min(1, c.boostRamp + BOOST_CONFIG.rampRate * dt)
      : Math.max(0, c.boostRamp - BOOST_CONFIG.rampRate * 1.35 * dt);
    c.boostFade = boost
      ? Math.min(1, c.boostFade + 14 * dt)
      : Math.max(0, c.boostFade - BOOST_CONFIG.exhaustFadeRate * dt);
    c.boostBurst = Math.max(0, c.boostBurst - 3.6 * dt);
    // Snappier acceleration + 1.75x counter-braking when reversing direction.
    const braking = throttle * forward < -5;
    c.audioBrake = braking;
    const accel = (braking ? 980 : 560) * difficultyScale;
    const airScale = c.airborne ? BOOST_CONFIG.airMultiplier : 1;
    const boostThrust =
      BOOST_CONFIG.accel * c.boostRamp * airScale * difficultyScale;
    forward += (throttle * accel + boostThrust) * dt;
    forward *= Math.exp(-(throttle || boost ? 0.62 : 2.1) * dt);
    const baseMax =
      driveLimit + (BOOST_CONFIG.maxSpeed - driveLimit) * c.boostRamp;
    let maxSpeed = baseMax * difficultyScale;
    if (c.cool > 0.95)
      maxSpeed = Math.max(maxSpeed, (620 * difficultyScale * c.cool) / DASH_COOLDOWN);
    forward = clamp(forward, -185 * difficultyScale, maxSpeed);

    if ((input.dashTap || (input.dash && !c.dashHeld)) && c.cool <= 0) {
      forward = Math.min(620, Math.max(forward, 165) + 275 * difficultyScale);
      c.cool = DASH_COOLDOWN;
      c.boostBurst = 0.85;
      burst(c.x, c.y, carColorsByFormat[carFormat(matchMode)][c.slot], 12, 120, arenas.theme.id);
      audioManager.play("dash", pitchPan(c.x), isBot ? 0.75 : 1);
    }
    c.dashHeld = input.dash;
    c.vx = fx * forward + sx * side;
    c.vy = fy * forward + sy * side;
    c.x += c.vx * dt;
    c.y += c.vy * dt;

    if (trio()) containTrio(c, CR);
    else if (!clampToCorner(c, CR, 0.45)) {
      if (c.x < L + CR || c.x > R - CR) {
        wallImpact(c, Math.abs(c.vx));
        c.x = clamp(c.x, L + CR, R - CR);
        c.vx *= -0.45;
      }
      if (c.y < T + CR || c.y > B - CR) {
        wallImpact(c, Math.abs(c.vy));
        c.y = clamp(c.y, T + CR, B - CR);
        c.vy *= -0.45;
      }
    }
    matchStats.movement(c.slot, boost ? boostBefore - c.boost : 0, c.x - xBefore, c.y - yBefore);
    const maxTrail = GFX_PRESETS[graphics].maxTrail;
    if ((boost || c.boostFade > 0.15 || speed > 340) && maxTrail > 0) {
      c.trail.push({
        x: c.x - fx * 20,
        y: c.y - fy * 20,
        vx: -fx * 40,
        vy: -fy * 40,
        life: 0.28,
        maxLife: 0.28,
        w: 3.5 + c.boostRamp * 3,
      });
      if (c.trail.length > maxTrail) c.trail.shift();
    }
    // Lightweight arena-surface ground sparks/dust while boosting near the ground.
    if (boost && !c.airborne && !motionQuery.matches && arenas.quality(graphics) !== "low") {
      c.sparkAcc = (c.sparkAcc || 0) + dt;
      if (c.sparkAcc >= 0.055 && particles.length < GFX_PRESETS[graphics].maxParticles) {
        c.sparkAcc = 0;
        const theme = arenas.theme;
        const sparkColor =
          theme.id === "desert"
            ? "#ffd28a"
            : theme.id === "space"
              ? "#c7e7ff"
              : theme.id === "cyber"
                ? theme.accent
                : carColorsByFormat[carFormat(matchMode)][c.slot];
        particles.push({
          x: c.x - fx * 21 + (Math.random() - 0.5) * 9,
          y: c.y - fy * 21 + (Math.random() - 0.5) * 9,
          vx: -fx * (70 + Math.random() * 80) + (Math.random() - 0.5) * 55,
          vy: -fy * (70 + Math.random() * 80) + (Math.random() - 0.5) * 55,
          life: 0.16 + Math.random() * 0.16,
          color: sparkColor,
          r: 1.2 + Math.random() * 1.6,
          shape: theme.id,
        });
      }
    }
    for (const p of pads) {
      if (
        p.cd <= 0 &&
        c.boost < BOOST_CONFIG.maxEnergy - 1 &&
        Math.hypot(c.x - p.x, c.y - p.y) < 29
      ) {
        p.cd = BOOST_CONFIG.padCooldown;
        c.boost = Math.min(BOOST_CONFIG.maxEnergy, c.boost + BOOST_CONFIG.padRefill);
        c.boostDelay = 0;
        c.audioLowWarned = false;
        burst(p.x, p.y, "#49e4ff", 12, 90, arenas.theme.id);
        audioManager.play("pad", pitchPan(c.x), isBot ? 0.7 : 0.9);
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
      const vxBefore = b.vx;
      const vyBefore = b.vy;
      a.vx -= j * nx * invA;
      a.vy -= j * ny * invA;
      b.vx += j * nx * invB;
      b.vy += j * ny * invB;
      if (ballHit) {
        const saved = matchStats.impact(a, b, vxBefore, vyBefore, j);
        if (-vn >= 20) audioManager.play(-vn >= 230 ? "shot" : "touch", pitchPan(b.x), -vn / 290);
        if (j > 45) {
          burst(b.x, b.y, "#eafaff", 9, 100);
          shake = Math.min(5, j / 90);
        }
        if (-vn >= 230) {
          noteImpact(a.slot, -vn);
          audioManager.react(0.46);
          if (!saved) matchCallout("What a shot!", 1);
        }
        if (saved) {
          audioManager.play("save", pitchPan(b.x));
          audioManager.react(0.75);
          matchCallout("Incredible save!", 4, 1400, true);
        }
      } else if (-vn >= 35) {
        audioManager.play("carHit", pitchPan((a.x + b.x) / 2), -vn / 270);
        noteImpact(a.slot, -vn);
        noteImpact(b.slot, -vn);
      }
    }
  }
  function ballWalls() {
    if (clampToCorner(ball, BR, 0.92, true)) return;
    if (ball.y < T + BR || ball.y > B - BR) {
      wallImpact(ball, Math.abs(ball.vy));
      ball.y = clamp(ball.y, T + BR, B - BR);
      ball.vy *= -0.86;
    }
    const inMouth = ball.y > G1 + BR && ball.y < G2 - BR;
    if (ball.x < L + BR && !inMouth) {
      wallImpact(ball, Math.abs(ball.vx), Math.min(Math.abs(ball.y - G1), Math.abs(ball.y - G2)) <= BR * 2);
      ball.x = L + BR;
      ball.vx = Math.abs(ball.vx) * 0.86;
    }
    if (ball.x > R - BR && !inMouth) {
      wallImpact(ball, Math.abs(ball.vx), Math.min(Math.abs(ball.y - G1), Math.abs(ball.y - G2)) <= BR * 2);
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
        audioManager.play("go");
        audioManager.say("Go!", 3);
      } else if (Math.ceil(countdown) !== old) {
        const count = Math.ceil(countdown);
        announce(String(count));
        audioManager.play("count");
        audioManager.say(count === 2 ? "Two!" : "One!", 3);
      }
      return;
    }
    if (phase === "goal") {
      goalWait -= dt;
      if (goalWait <= 0) {
        if (trio()) return time <= 0 ? finish() : kickoff();
        const mustFinish =
          overtime &&
          (blue !== orange || !activeTournamentMatch?.isKnockout);
        if (mustFinish || (time <= 0 && blue !== orange)) finish();
        else kickoff();
      }
      return;
    }
    if (phase !== "playing") return;
    matchStats.tick(dt);
    const previousTime = time;
    time = Math.max(0, time - dt);
    if (previousTime > 30 && time <= 30) matchCallout("Thirty seconds remaining!", 2, 1650, true);
    if (previousTime > 10 && time <= 10) matchCallout("Ten seconds remaining!", 4, 1650, true);
    for (let i = 0; i < pads.length; i++) {
      if (pads[i].cd > 0) pads[i].cd = Math.max(0, pads[i].cd - dt);
    }
    const aiRate = AI_DIFFICULTY[normalizeDifficulty(difficulty)].aiRate;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const bot = isBotSlot(c.slot);
      let inp;
      if (bot) {
        // Difficulty-scaled AI update cadence (12..36 Hz) with shared trajectory cache.
        c.botTimer = (c.botTimer || 0) - dt;
        if (c.botTimer <= 0 || !c.botInput) {
          aiTickId++;
          c.botInput = botInput(c);
          c.botTimer = 1 / aiRate;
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
    if (trio()) for (const c of cars) containTrio(c, CR);
    const bs = Math.hypot(ball.vx, ball.vy);
    if (bs > 720) {
      ball.vx *= 720 / bs;
      ball.vy *= 720 / bs;
    }
    if (trio()) containTrio(ball, BR);
    else ballWalls();
    if (phase === "playing" && time <= 0) {
      if (trio()) return finish();
      const tourNeedsGoal =
        activeTournamentMatch?.isKnockout ||
        (activeTournamentMatch && activeTournamentMatch.tiebreak === "overtime");
      if (blue !== orange || (overtime && !tourNeedsGoal) ||
          (activeTournamentMatch && !activeTournamentMatch.isKnockout && activeTournamentMatch.tiebreak === "draw")) {
        finish();
      } else {
        overtime = true;
        time = 60;
        kickoff();
        audioManager.play("overtime");
        audioManager.react(0.55);
        matchCallout(
          blue === orange && activeTournamentMatch?.isKnockout
            ? "Overtime! Sudden-death Golden Goal."
            : "Overtime! Golden goal wins.",
          5,
          2300,
          true,
        );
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
    const cacheKey = arenas.active + ":" + W + ":" + arenas.quality(graphics);
    if (trio()) drawTrio();
    else if (!bgCanvas || bgCacheKey !== cacheKey) {
      buildBgCache(cacheKey);
    }
    if (!trio()) ctx.drawImage(bgCanvas, 0, 0);
    const useGlow = arenas.quality(graphics) === "high";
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
    if (showAiTags && bot && c.aiState) {
      const tagColor =
        c.aiState === "SHOOT"
          ? "#ffe072"
          : c.aiState === "DEFEND"
            ? "#ff7a7a"
            : c.aiState === "INTERCEPT"
              ? "#49e4ff"
              : c.aiState === "RECOVER"
                ? "#ff9a51"
                : "#9ad1ff";
      ctx.font = "800 8px ui-monospace, SFMono-Regular, monospace";
      rect(-26, 48, 52, 12, 4, "#06101cd9");
      ctx.fillStyle = tagColor;
      ctx.fillText(c.aiState, 0, 54);
    }
    ctx.restore();
  }

  function drawCar(c, color, label, currentSlot) {
    const q = arenas.quality(graphics);
    const useGlow = q === "high";
    const reduced = motionQuery.matches;
    const trs = c.trail;
    if (trs.length > 0) {
      if (q === "low" || reduced || trs.length < 2) {
        for (let i = 0; i < trs.length; i++) {
          const t = trs[i];
          const a = t.life / (t.maxLife || 0.25);
          ctx.globalAlpha = a * 0.55;
          circle(t.x, t.y, 4.5 * a + 1, color);
        }
      } else {
        // Smooth velocity-streak motion ribbon behind the car.
        ctx.lineCap = "round";
        ctx.strokeStyle = color;
        for (let i = 1; i < trs.length; i++) {
          const t0 = trs[i - 1];
          const t1 = trs[i];
          const a = t1.life / (t1.maxLife || 0.28);
          ctx.globalAlpha = a * 0.55;
          ctx.lineWidth = (t1.w || 5) * a + 1.5;
          ctx.beginPath();
          ctx.moveTo(t0.x, t0.y);
          ctx.lineTo(t1.x, t1.y);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.a);
    const fade = c.boostFade ?? (c.boosting ? 1 : 0);
    const ramp = c.boostRamp ?? (c.boosting ? 1 : 0);
    const burstAmt = c.boostBurst ?? 0;
    // Brief subtle energy aura & shockwave ring on boost activation.
    if (burstAmt > 0.04 && q !== "low" && !reduced) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = burstAmt * 0.65;
      ctx.lineWidth = 2.5 * burstAmt + 0.8;
      ctx.beginPath();
      ctx.arc(0, 0, CR + 4 + (1 - burstAmt) * 20, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }
    // Dynamic multi-tongue exhaust flames with smooth fade-out.
    if (fade > 0.04) {
      const spd = Math.hypot(c.vx || 0, c.vy || 0);
      const lenBoost = 18 + 26 * ramp + Math.min(14, spd / 36);
      const flick = reduced ? 0 : Math.random() * 10 * fade;
      const halfW = (6.5 + 3.5 * ramp) * fade;
      ctx.save();
      ctx.globalAlpha = fade * 0.32;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(-20 - lenBoost * 0.35, 0, lenBoost * 0.55, halfW * 1.4, 0, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = fade * 0.88;
      ctx.beginPath();
      ctx.moveTo(-19, -halfW);
      ctx.lineTo(-20 - lenBoost - flick, 0);
      ctx.lineTo(-19, halfW);
      ctx.closePath();
      ctx.fill();
      // Hot bright inner flame core.
      ctx.globalAlpha = fade * 0.96;
      ctx.fillStyle = "#f2fbff";
      ctx.beginPath();
      ctx.moveTo(-19, -halfW * 0.52);
      ctx.lineTo(-20 - lenBoost * 0.58 - flick * 0.5, 0);
      ctx.lineTo(-19, halfW * 0.52);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    drawCarBody(ctx, c.slot, color, useGlow);
    ctx.restore();
    drawPlayerMarker(c, label, currentSlot);
    if (c.cool > 0) {
      ctx.fillStyle = "#ffffff33";
      ctx.fillRect(c.x - 15, c.y + 23, 30, 2);
      ctx.fillStyle = color;
      ctx.fillRect(c.x - 15, c.y + 23, 30 * (1 - c.cool / DASH_COOLDOWN), 2);
    }
  }
  const home = { blue: "LEFT", blue2: "RIGHT", orange: "BOTTOM" };
  const reach = 350, halfWidth = 86, mouth = 54;
  const arms = ["blue2", "orange", "blue"].map((slot, i) => {
    const angle = -Math.PI / 6 + i * TAU / 3;
    return { slot, angle, x: Math.cos(angle), y: Math.sin(angle) };
  });
  // Clockwise outline shared by the pitch, goal mouths and collision segments.
  const outline = arms.flatMap(({x, y, slot}) => [
    [74, -halfWidth], [reach-18, -halfWidth], [reach, -halfWidth+18],
    [reach, -mouth, slot], [reach, mouth], [reach, halfWidth-18],
    [reach-18, halfWidth], [74, halfWidth]
  ].map(([u,v,goal]) => ({ x: u*x-v*y, y: u*y+v*x, goal })));
  const walls = outline.map((p,i) => {
    const q = outline[(i+1)%outline.length];
    const dx = q.x-p.x, dy = q.y-p.y;
    return { ...p, dx, dy, length2: dx*dx+dy*dy };
  });

  function containTrio(e, radius) {
    // Nearest points on finite segments also cover the re-entrant corners.
    for (let pass=0; pass<3; pass++) {
      let contact = false;
      for (const w of walls) {
        const x = e.x-CX-w.x, y = e.y-CY-w.y;
        const t = clamp((x*w.dx+y*w.dy)/w.length2,0,1);
        const dx = x-t*w.dx, dy = y-t*w.dy;
        const d2 = dx*dx+dy*dy;
        if (d2 >= radius*radius) continue;
        if (w.goal && e === ball && Math.min(t,1-t)*2*mouth >= radius)
          return scoreGoal(w.goal);
        const d = Math.sqrt(d2);
        const inside = t === 0 || t === 1 || w.dx*y-w.dy*x >= 0;
        const nx = inside && d ? dx/d : -w.dy/Math.sqrt(w.length2);
        const ny = inside && d ? dy/d : w.dx/Math.sqrt(w.length2);
        const push = radius - (dx*nx+dy*ny) + .001;
        e.x += nx*push;
        e.y += ny*push;
        contact = true;
        const speed = -(e.vx*nx+e.vy*ny);
        if (speed <= 0) continue;
        wallImpact(e,speed);
        const impulse = speed*(e===ball ? 1.86 : 1.45);
        e.vx += nx*impulse;
        e.vy += ny*impulse;
      }
      if (!contact) break;
    }
  }

  function drawTrio() {
    ctx.save();
    ctx.fillStyle = "#030b18";
    ctx.fillRect(-20,-20,W+40,H+40);
    ctx.translate(CX,CY);
    const path = new Path2D();
    for (const p of outline) path.lineTo(p.x,p.y);
    path.closePath();
    for (const width of [148,132,104,86,60,36,16]) {
      ctx.lineWidth = width;
      ctx.lineJoin = "round";
      ctx.strokeStyle = width % 4 ? "#081529" : "#112641";
      ctx.stroke(path);
      ctx.lineWidth = width-4;
      ctx.strokeStyle = "#071324";
      ctx.stroke(path);
    }
    ctx.save();
    ctx.clip(path);
    const floor = ctx.createRadialGradient(0,0,10,0,0,365);
    floor.addColorStop(0,"#14545a");
    floor.addColorStop(1,"#062638");
    ctx.fillStyle = floor;
    ctx.fill(path);
    for (const arm of arms) {
      ctx.save();
      ctx.rotate(arm.angle);
      ctx.fillStyle = "#bbffff09";
      for (let x=74;x<reach;x+=64) ctx.fillRect(x,-halfWidth,32,halfWidth*2);
      line(55,0,reach-73,0,"#dbffff99",1.5);
      line(reach-73,-halfWidth,reach-73,halfWidth,"#dbffffbb",2);
      ctx.restore();
    }
    circle(0,0,55,null,"#dcffffdd",2);
    ctx.restore();
    ctx.strokeStyle = "#bde3ff";
    ctx.lineWidth = 4;
    ctx.shadowColor = arenas.theme.accent;
    ctx.shadowBlur = graphics === "low" ? 0 : 9;
    ctx.stroke(path);
    for (const arm of arms) {
      const color = carColorsByFormat.boomerang[arm.slot];
      ctx.save();
      ctx.rotate(arm.angle);
      ctx.translate(reach,0);
      ctx.shadowColor = color;
      ctx.fillStyle = color+"55";
      ctx.fillRect(0,-mouth,16,2*mouth);
      for (let y=-mouth;y<=mouth;y+=9) line(0,y,16,y,color,1);
      for (let x=4;x<=16;x+=4) line(x,-mouth,x,mouth,color,1);
      line(0,-mouth,0,mouth,color,7);
      line(0,-mouth,0,mouth,"white",2);
      for (const sign of [-1,1]) circle(0,sign*mouth,4,"white");
      ctx.restore();
      const x = arm.x*502 + (arm.slot==="orange" ? 169 : 0);
      const y = arm.slot==="orange" ? 290 : -132;
      ctx.textAlign = "center";
      ctx.fillStyle = "#fff";
      ctx.font = "bold 20px system-ui";
      ctx.fillText(PLAYER_ID[arm.slot]+"   "+scoreOf(arm.slot),x,y);
      ctx.fillStyle = color;
      ctx.fillRect(x-50,y+9,carBySlot(arm.slot).boost,4);
    }
    ctx.restore();
  }

  const skins = {
    Cosmic: ["#4420ae","#f1aaff",12],
    "Black Hole": ["#02010b","#ffb458",2],
    Magma: ["#a51e09","#ffdb52",5],
    Frost: ["#187fae","#cdffff",6],
    Volt: ["#025542","#baff37",3],
    Prism: ["#792bc0","#ff99ee",8],
    Solar: ["#ff751a","#fff5ac",14],
  };
  function drawSkin(style) {
    const [base, glow, count] = skins[style];
    const t = motionQuery.matches ? 0 : performance.now() / 650;
    ctx.save();
    ctx.translate(ball.x,ball.y);
    ctx.scale(BR,BR);
    ctx.rotate(t);
    ctx.shadowColor = glow;
    ctx.shadowBlur = graphics === "low" ? 0 : 12;
    const fill = ctx.createRadialGradient(-.32,-.35,0,0,0,1);
    fill.addColorStop(0,style === "Black Hole" ? base : glow);
    fill.addColorStop(.68,base);
    fill.addColorStop(1,"#090924");
    circle(0,0,1,fill,glow,.11);
    ctx.shadowBlur = 0;
    ctx.lineWidth = .1;
    ctx.strokeStyle = ctx.fillStyle = glow;
    for (let i=0; i<count; i++) {
      ctx.rotate(TAU/count);
      const wave = Math.sin(t*3+i);
      ctx.beginPath();
      switch (style) {
        case "Black Hole":
          ctx.ellipse(0,0,1.55,.34+.09*wave,0,0,Math.PI);
          break;
        case "Cosmic":
          circle(.44+i*.082,0,.075+.03*wave,"white");
          continue;
        case "Magma":
          ctx.moveTo(.12,0); ctx.lineTo(.46,.2*wave);
          ctx.lineTo(.6,-.23); ctx.lineTo(.98,0);
          break;
        case "Volt":
          ctx.moveTo(-.1,0); ctx.lineTo(.65,.24*wave);
          ctx.lineTo(.4,-.29); ctx.lineTo(1.33,.19*wave);
          break;
        case "Frost":
          ctx.moveTo(0,0); ctx.lineTo(1.1,0);
          ctx.moveTo(.8,-.24); ctx.lineTo(.55,0); ctx.lineTo(.8,.24);
          break;
        case "Prism":
          ctx.moveTo(0,0); ctx.arc(0,0,.94,0,TAU/count);
          ctx.fillStyle = "hsl("+(i*45+t*70)+" 95% 65%)";
          ctx.fill();
          continue;
        case "Solar":
          ctx.moveTo(.84,0); ctx.lineTo(1.26+.18*wave,.1);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  function drawBall() {
    const style = $("ballStyle").value;
    if (skins[style]) return drawSkin(style);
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
    arenas.drawEffects(ctx, ARENAS[carFormat(matchMode)], lastFrame, graphics, motionQuery.matches);
    const format = carFormat(matchMode);
    const colors = carColorsByFormat[format];
    const currentSlot = currentPlayerSlot(activeSlots());
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      drawCar(car, colors[car.slot], playerId(car.slot, format), currentSlot);
    }
    drawBall();
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      ctx.globalAlpha = p.life < 0.5 ? p.life * 2 : 1;
      if (p.shape === "cyber") {
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      } else if (p.shape === "space") {
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.r * 2, p.y, p.r * 4, 1.2);
        ctx.fillRect(p.x, p.y - p.r * 2, 1.2, p.r * 4);
      } else {
        circle(p.x, p.y, p.shape === "desert" ? p.r * 1.25 : p.r, p.color);
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    if (flash > 0 && !motionQuery.matches) {
      ctx.globalAlpha = flash * 0.14;
      ctx.fillStyle = arenas.theme.accent;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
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
    const reduced = arenas.reduced;
    arenas.sample(now, perf.frameMs, phase === "playing" && !document.hidden);
    if (reduced !== arenas.reduced) invalidateCaches();
    draw();
    if (now - lastSoundTick >= 48) {
      lastSoundTick = now;
      updateStadiumAudio(now);
    }
    if (now - lastSync > 100) {
      hud();
      if (phase !== "over") sendState();
      lastSync = now;
    }
    if (liveStatsPanel.open && now - lastLiveStatsAt >= 500) {
      lastLiveStatsAt = now;
      renderLiveStats();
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
    if (!open) customizingAudio = false;
    refreshAudioScene();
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
    if (open) {
      clearInput();
      syncPadSetup(Date.now() - lastGame < 2200);
    }
    const wasOpen = !modal.hidden;
    modal.hidden = !open;
    $("padDeck").inert = open;
    $("padSettingsBackdrop").hidden = !open;
    $("padSettingsBtn").setAttribute("aria-expanded", String(open));
    if (open) $("closePadSettings").focus({ preventScroll: true });
    else if (wasOpen && !editingLayout) $("padSettingsBtn").focus({ preventScroll: true });
  }

  function syncPadFullscreen() {
    const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
    $("padFullscreen").setAttribute("aria-pressed", String(active));
    $("padFullscreen").setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
    $("padFsExpand").toggleAttribute("hidden", active);
    $("padFsCompress").toggleAttribute("hidden", !active);
  }

  let fullscreenNotice;
  async function togglePadFullscreen() {
    const root = document.documentElement;
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        await exit.call(document);
      } else {
        const enter = root.requestFullscreen || root.webkitRequestFullscreen;
        await enter.call(root);
      }
    } catch {
      const notice = $("padFullscreenNotice");
      notice.hidden = false;
      clearTimeout(fullscreenNotice);
      fullscreenNotice = setTimeout(() => { notice.hidden = true; }, 3000);
    }
    syncPadFullscreen();
  }
  const HISTORY_KEY = "turbo-arena-match-history";
  const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
  const liveStatsPanel = $("liveStats");
  const emptyCareer = () => ({
    played: 0, wins: 0, losses: 0, draws: 0, goals: 0, assists: 0, saves: 0, mvp: 0,
  });
  let historyData = isPad ? null : readMatchHistory() || { matches: [], career: emptyCareer() };
  let historyStorageFailed = false;
  let celebrationTimer;
  let scoreAnimation = 0;
  let padResultId = null;

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function resultIdentity(s) {
    const label = playerId(s, carFormat(matchMode));
    const bot = !matchHumanSlots.has(s);
    return {
      label,
      name: cleanName(slotNames[s]) || (bot ? label + " Bot" : "Player " + label.slice(1)),
      team: slotTeam(s),
      color: carColorsByFormat[carFormat(matchMode)][s],
      bot,
    };
  }

  function teamName(team) {
    return team === "blue" ? "Blue" : "Orange";
  }

  function resultOutcome(result, team) {
    return !result.winner ? "Draw" : result.winner === team ? "Victory" : "Defeat";
  }

  function playerCard(player, options = {}) {
    const { mvp = false, preview = false, compact = false } = options;
    const card = element("article", mvp ? "result-player is-mvp" : "result-player");
    card.dataset.team = player.team;
    card.style.setProperty("--car-color", player.color);
    if (preview) {
      const car = element("canvas", "result-car");
      car.width = 240;
      car.height = 110;
      car.setAttribute("aria-hidden", "true");
      const target = car.getContext("2d");
      if (target) {
        target.translate(120, 55);
        target.scale(3, 3);
        drawCarBody(target, player.slot, player.color, graphics === "high");
      }
      card.append(car);
    }
    const label = element("div", "result-player-name");
    label.append(
      element("span", "result-player-id", player.label),
      element("strong", "", player.name),
    );
    if (mvp) label.append(element("span", "result-crown", "♛ MVP"));
    card.append(label);
    if (compact && !mvp) return card;
    const points = element("div", "result-points");
    points.append(element("b", "", player.points), element("span", "", "Performance points"));
    card.append(points);
    return card;
  }

  function metrics(entries) {
    const list = element("dl", "result-metrics");
    for (const [label, value] of entries) {
      const stat = element("div");
      stat.append(element("dt", "", label), element("dd", "", value));
      list.append(stat);
    }
    return list;
  }

  function statsTable(players, compact = false) {
    const fields = compact
      ? ["goals", "assists", "saves", "shots", "onTarget", "points"]
      : ["goals", "assists", "shots", "onTarget", "accuracy", "saves", "touches",
          "ownGoals", "boost", "distance", "points"];
    const labels = {
      goals: "Goals", assists: "Assists", shots: "Shots", onTarget: "On target",
      accuracy: "Accuracy", saves: "Saves", touches: "Touches", ownGoals: "Own goals",
      boost: "Boost used", distance: "Distance (u)", points: "Points",
    };
    const wrapper = element("div", "stats-scroll");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Player statistics");
    const table = element("table", "stats-table");
    const header = table.createTHead().insertRow();
    for (const name of ["Player", ...fields.map((stat) => labels[stat])]) {
      const th = element("th", "", name);
      th.scope = "col";
      header.append(th);
    }
    const body = table.createTBody();
    for (const player of players) {
      const row = body.insertRow();
      row.dataset.team = player.team;
      const name = element("th", "stats-player", player.name);
      name.scope = "row";
      name.style.setProperty("--car-color", player.color);
      row.append(name);
      for (const stat of fields) {
        const value = player[stat];
        const cell = row.insertCell();
        cell.textContent = stat === "accuracy" || stat === "boost" ? value + "%" : value;
        if (stat === "points") cell.className = "stats-points";
      }
    }
    wrapper.append(table);
    return wrapper;
  }

  function renderTeams(result, withPreviews) {
    const teams = document.createDocumentFragment();
    for (const team of ["blue", "orange"]) {
      const players = result.players.filter((p) => p.team === team);
      const section = element("section", "result-team");
      section.dataset.team = team;
      section.append(element("h3", "", teamName(team) + " Team"));
      if (withPreviews) {
        const lineup = element("div", "team-lineup");
        lineup.append(...players.map((player) => playerCard(player, { preview: true, compact: true })));
        section.append(lineup);
      }
      section.append(statsTable(players));
      teams.append(section);
    }
    return teams;
  }

  function renderLiveStats() {
    const panel = $("liveStatsTable");
    // Keep keyboard focus and horizontal scroll while a reader is in the table.
    if (panel.contains(document.activeElement)) return;
    const players = finalResult?.players || matchStats?.snapshot(resultIdentity);
    panel.replaceChildren(players
      ? statsTable(players, true)
      : element("p", "hint", "Player stats appear after kickoff."));
  }

  function readMatchHistory() {
    try {
      const stored = JSON.parse(localStorage.getItem(HISTORY_KEY));
      if (Array.isArray(stored?.matches)) {
        return {
          matches: stored.matches.filter((result) => Array.isArray(result?.players)).slice(0, 20),
          career: { ...emptyCareer(), ...stored.career },
        };
      }
    } catch {}
    return null;
  }

  function persistMatchHistory() {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(historyData));
      historyStorageFailed = false;
    } catch {
      historyStorageFailed = true;
    }
  }

  function saveMatchHistory(result, includeCareer) {
    if (!historyStorageFailed) historyData = readMatchHistory() || historyData;
    if (historyData.matches.some((match) => match.id === result.id)) return;
    historyData.matches = [result, ...historyData.matches].slice(0, 20);
    if (includeCareer) {
      const own = result.players.find((p) => p.slot === "blue");
      const career = historyData.career;
      career.played++;
      if (!result.winner) career.draws++;
      else if (own.team === result.winner) career.wins++;
      else career.losses++;
      career.goals += own.goals;
      career.assists += own.assists;
      career.saves += own.saves;
      career.mvp += Number(result.mvp === own.slot);
    }
    persistMatchHistory();
  }

  function renderHistory() {
    if (!historyStorageFailed) historyData = readMatchHistory() || historyData;
    const { career, matches } = historyData;
    $("careerStats").replaceChildren(metrics([
      ["Matches", career.played], ["Victories", career.wins], ["Defeats", career.losses],
      ["Draws", career.draws], ["Goals", career.goals], ["Assists", career.assists],
      ["Saves", career.saves], ["MVP awards", career.mvp],
      ["Win rate", (career.played ? Math.round(career.wins / career.played * 100) : 0) + "%"],
    ]));
    const entries = matches.map((result) => {
      const item = element("details", "history-match");
      const summary = element("summary");
      summary.append(
        element("strong", "", result.blue + " – " + result.orange),
        element("span", "", (result.arena ? arenaTheme(result.arena).name + " · " : "") + MATCH_MODE_NAMES[result.mode] + " · " + fmt(result.duration)),
        element("time", "", new Date(result.date).toLocaleString()),
      );
      item.append(summary);
      item.addEventListener("toggle", () => {
        if (!item.open || item.children.length > 1) return;
        const detail = element("div", "history-detail");
        const mvp = result.players.find((p) => p.slot === result.mvp);
        detail.append(
          element("p", "hint", (result.winner ? teamName(result.winner) + " wins" : "Draw") +
            (mvp ? " · MVP " + mvp.name : "")),
          renderTeams(result, false),
        );
        item.append(detail);
      });
      return item;
    });
    $("historyMatches").replaceChildren(...(entries.length
      ? entries : [element("p", "hint", "Completed matches appear here.")]));
    $("clearHistory").disabled = matches.length === 0;
  }

  function setResultOutcome(id, outcome) {
    const el = $(id);
    el.textContent = outcome;
    el.dataset.outcome = outcome.toLowerCase();
  }

  function renderRematchRequests() {
    const names = finalResult?.players.filter((p) => rematchRequests.has(p.slot)).map((p) => p.name) ?? [];
    setText("rematchRequests", names.length ? "Rematch requested by " + names.join(", ") + "." : "");
  }

  function stopCelebration() {
    clearTimeout(celebrationTimer);
    cancelAnimationFrame(scoreAnimation);
    audioManager.reaction = 0;
  }

  function finishCelebration() {
    stopCelebration();
    if (!finalResult) return;
    setText("resultsBlue", String(finalResult.blue));
    setText("resultsOrange", String(finalResult.orange));
    $("victoryStage").hidden = true;
    refreshAudioScene();
    $("resultsReport").hidden = false;
    const focusTarget = !$("resultTourContinue").hidden
      ? $("resultTourContinue")
      : $("resultRematch");
    focusTarget.focus({ preventScroll: true });
  }

  function showResults(result) {
    const dialog = $("resultsDialog");
    const winner = result.winner;
    const mvp = result.players.find((p) => p.slot === result.mvp);
    const totals = (key) => result.players.reduce((total, p) => total + p[key], 0);
    const celebrate = !!winner && !motionQuery.matches;
    clearInput();
    setSettingsOpen(false);
    if ($("historyDialog").open) $("historyDialog").close();
    dialog.dataset.team = winner || "neutral";
    applyArenaAccent(dialog, result.arena);
    dialog.dataset.quality = graphics;
    setResultOutcome("resultsOutcome", resultOutcome(result, "blue"));
    setText("resultsTitle", winner ? teamName(winner) + " Wins" : "Match Draw");
    setText("resultsMeta", arenaTheme(result.arena).name + " · " + MATCH_MODE_NAMES[result.mode] + " · " + fmt(result.duration) +
      (result.overtime ? " · Overtime" : ""));
    const mvpPanel = $("resultsMvp");
    mvpPanel.replaceChildren(mvp
      ? playerCard(mvp, { mvp: true, preview: true })
      : element("p", "hint", "No MVP awarded. An eligible player needs positive performance points."));
    $("resultsSummary").textContent =
      totals("onTarget") + " shots on target · " + totals("saves") + " saves · " +
      totals("assists") + " assists · " + totals("touches") + " valid touches";
    $("resultsTeams").replaceChildren(renderTeams(result, true));
    $("resultsAwardsSection").hidden = !result.awards.length;
    $("resultsAwards").replaceChildren(...result.awards.map((award) => {
      const names = result.players.filter((player) => award.slots.includes(player.slot)).map((p) => p.name);
      const item = element("li");
      item.append(element("b", "", award.name), element("span", "", names.join(", ")));
      return item;
    }));
    renderRematchRequests();
    $("victoryStage").hidden = !celebrate;
    $("resultsReport").hidden = celebrate;
    $("victoryStage").classList.toggle("celebrating", celebrate);
    $("victoryMvp").textContent = mvp ? "♛ MVP · " + mvp.name + " · " + mvp.points + " points" : "";
    $("victoryCars").replaceChildren(...(winner ? result.players.filter((p) => p.team === winner)
      .map((p) => playerCard(p, { preview: true, compact: true, mvp: p.slot === result.mvp })) : []));
    const count = !celebrate ? 0 : graphics === "low" ? 8 : graphics === "high" ? 42 : 24;
    $("victoryConfetti").replaceChildren(...Array.from({ length: count }, (_, i) => {
      const confetti = element("i");
      confetti.style.setProperty("--x", Math.random() * 100 + "%");
      confetti.style.setProperty("--drift", (Math.random() - 0.5) * 16 + "rem");
      confetti.style.setProperty("--delay", Math.random() * 0.9 + "s");
      confetti.dataset.shade = i % 3;
      return confetti;
    }));
    dialog.showModal();
    dialog.scrollTop = 0;
    refreshAudioScene();
    audioManager.play("end");
    audioManager.say(winner ? (teamName(winner) + " team wins!") : "Match complete!", 7);
    if (mvp) audioManager.say("Most valuable player, " + mvp.name + "!", 7);
    if (!celebrate) {
      finishCelebration();
      return;
    }
    const start = performance.now();
    const spotlightPoints = $("victoryCars").querySelector(".is-mvp .result-points b");
    function animateScore(now) {
      const progress = Math.min(1, (now - start) / 700);
      setText("resultsBlue", String(Math.round(result.blue * progress)));
      setText("resultsOrange", String(Math.round(result.orange * progress)));
      if (spotlightPoints) spotlightPoints.textContent = Math.round(mvp.points * progress);
      if (progress < 1) scoreAnimation = requestAnimationFrame(animateScore);
    }
    animateScore(start);
    audioManager.react(1);
    $("skipCelebration").focus({ preventScroll: true });
    celebrationTimer = setTimeout(finishCelebration, 4000);
  }

  function hideResults() {
    stopCelebration();
    $("victoryStage").classList.remove("celebrating");
    if ($("resultsDialog").open) $("resultsDialog").close();
  }

  async function returnToMenu(openSettings) {
    hideResults();
    if (typeof restoreTournamentMatchOverrides === "function") {
      restoreTournamentMatchOverrides();
    }
    const banner = $("champFinalBanner");
    if (banner) banner.hidden = true;
    finalResult = matchStats = null;
    resetCallout();
    audioManager.cancelSpeech();
    rematchRequests.clear();
    phase = "ready";
    priorPhase = "playing";
    overtime = false;
    topScore = blue = orange = 0;
    reactionId = "";
    time = syncDurationSelect($("duration"), matchMode);
    if (arenas.selected !== "random") arenas.active = arenas.selected;
    updateArenaLabel();
    refreshAudioScene();
    announce("");
    clearInput();
    lockSetup(false);
    $("pause").disabled = true;
    $("pause").textContent = "Pause";
    resetPitch();
    overlay(
      "TURBO-ARENA", "TURBO-ARENA",
      "Hit the ball with your car. Boost past your rival. Score in the orange goal.",
      "Kick off →", true,
    );
    hud();
    sendState(true);
    if (isFullscreenActive()) await toggleFullscreen();
    if (openSettings) {
      setSettingsOpen(true);
      $("mode").scrollIntoView({ block: "center" });
      $("mode").focus({ preventScroll: true });
    } else {
      $("start").focus({ preventScroll: true });
    }
  }

  function syncPadResults(online) {
    const result = remoteState?.phase === "over" ? remoteState.result : null;
    const dialog = $("padResultsDialog");
    $("remoteViewResults").hidden = !result;
    if (!result) {
      padResultId = null;
      if (dialog.open) dialog.close();
      return;
    }
    const player = result.players.find((p) => p.slot === slot);
    if (result.id !== padResultId && online) {
      padResultId = result.id;
      setResultOutcome("padResultOutcome", player ? resultOutcome(result, player.team) :
        result.winner ? teamName(result.winner) + " wins" : "Draw");
      applyArenaAccent(dialog, result.arena);
      setText("padResultScore", arenaTheme(result.arena).name + " · Blue " + result.blue + " – " + result.orange +
        " Orange · " + MATCH_MODE_NAMES[result.mode]);
      const personal = $("padResultPlayer");
      if (player) {
        const card = playerCard(player, { mvp: result.mvp === slot, preview: true });
        card.append(metrics([["Goals", player.goals], ["Assists", player.assists], ["Saves", player.saves]]));
        personal.replaceChildren(card);
      } else {
        personal.replaceChildren(element("p", "hint", "Your controller slot was a spectator in this match."));
      }
      clearInput();
      if (editingLayout) setLayoutEditMode(false);
      setPadSettingsOpen(false);
      if (!dialog.open) dialog.showModal();
    }
    const requested = remoteState.rematchSlots?.includes(slot);
    const request = $("requestRematch");
    request.hidden = !player;
    request.disabled = !online || !!requested;
    setText("padResultStatus", !online ? "Connection lost. Reconnect to request a rematch."
      : requested ? "Rematch requested. Waiting for the host." : "");
  }

  function setupPadResults() {
    $("remoteViewResults").onclick = () => $("padResultsDialog").showModal();
    $("closePadResults").onclick = () => $("padResultsDialog").close();
    $("requestRematch").onclick = () => {
      const result = remoteState?.result;
      if (result && result.id === padResultId && result.players.some((p) => p.slot === slot)) {
        post("action", { action: "rematch-request", resultId: result.id });
      }
    };
  }

  function setupHostResults() {
    const openHistory = () => {
      renderHistory();
      $("historyDialog").showModal();
    };
    $("historyDialog").addEventListener("close", () => {
      $("historyMatches").replaceChildren();
    });
    $("settingsHistory").onclick = $("resultHistory").onclick = openHistory;
    $("closeHistory").onclick = () => $("historyDialog").close();
    $("clearHistory").onclick = () => {
      if (!confirm("Clear saved matches and career statistics on this device?")) return;
      historyData = { matches: [], career: emptyCareer() };
      persistMatchHistory();
      renderHistory();
    };
    $("resultsDialog").addEventListener("cancel", (event) => {
      event.preventDefault();
      if (!$("victoryStage").hidden) finishCelebration();
    });
    $("skipCelebration").onclick = finishCelebration;
    $("resultRematch").onclick = startMatch;
    $("resultSettings").onclick = () => returnToMenu(true);
    $("resultMenu").onclick = () => returnToMenu(false);
    liveStatsPanel.ontoggle = () => {
      if (liveStatsPanel.open) renderLiveStats();
    };
  }

  // Competitive Tournament Mode — Host UI & Match Integration (keeps gameplay engine reused 100%).
  let tourStore = isPad ? { active: null, history: [] } : loadTournamentStore();
  let tourView = "hub";
  let tourRoundFilter = "all";
  let tourViewing = null; // Read-only completed tournament opened from History
  let tourSetupTeams = [];
  let tourSetupPlayerId = "team-player";
  let lastFinishedTourSummary = null;

  function loadTournamentStore() {
    try {
      const raw = JSON.parse(localStorage.getItem(TOUR_STORAGE_KEY));
      if (!raw || typeof raw !== "object") return { active: null, history: [] };
      const active = validateSavedTournament(raw.active);
      const history = Array.isArray(raw.history)
        ? raw.history.map(validateSavedTournament).filter((t) => t && t.status === "completed").slice(0, 20)
        : [];
      return {
        active: active && active.status === "active" ? active : null,
        history,
      };
    } catch {
      return { active: null, history: [] };
    }
  }
  function saveTournamentStore() {
    if (isPad) return;
    try {
      localStorage.setItem(TOUR_STORAGE_KEY, JSON.stringify(tourStore));
    } catch {}
  }
  function currentTour() {
    return tourViewing || tourStore.active;
  }
  function restoreTournamentMatchOverrides() {
    if (!activeTournamentMatch) return;
    const saved = activeTournamentMatch.savedColors;
    const fmtKey = activeTournamentMatch.savedFormat;
    if (saved && fmtKey) carColorsByFormat[fmtKey] = saved;
    activeTournamentMatch = null;
    updateModeLabels();
    refreshCarEditor();
  }
  function syncTournamentResultButtons(summary) {
    const isTour = !!summary;
    const banner = $("tournamentResultBanner");
    const cBtn = $("resultTourContinue");
    const bBtn = $("resultTourBracket");
    const hBtn = $("resultTourHub");
    if (banner) banner.hidden = !isTour;
    if (cBtn) cBtn.hidden = !isTour;
    if (bBtn) bBtn.hidden = !isTour;
    if (hBtn) hBtn.hidden = !isTour;
    $("resultRematch").hidden = isTour;
    $("resultSettings").hidden = isTour;
    $("resultArena").hidden = isTour;
    if (!isTour) return;
    banner.classList.toggle("is-eliminated", !!summary.eliminated);
    banner.classList.toggle("is-champion", !!summary.champion);
    setText("tourResultTag", summary.roundLabel.toUpperCase());
    setText("tourResultHeadline", summary.headline);
    setText("tourResultNext", summary.detail);
    setText(
      "resultTourContinue",
      summary.completed
        ? summary.champion
          ? "Claim Trophy →"
          : "View Final Results →"
        : summary.eliminated
          ? "Return to Bracket"
          : "Continue Tournament →",
    );
  }
  function onTournamentMatchFinished(hook, result) {
    restoreTournamentMatchOverrides();
    const t = tourStore.active;
    if (!t || t.id !== hook.tournamentId) {
      lastFinishedTourSummary = null;
      syncTournamentResultButtons(null);
      return;
    }
    const res = recordTournamentMatchResult(t, hook.matchId, result.blue, result.orange, {
      liveResult: result,
      blueTeamId: hook.blueTeamId,
      orangeTeamId: hook.orangeTeamId,
    });
    if (!res.ok) {
      lastFinishedTourSummary = null;
      syncTournamentResultButtons(null);
      return;
    }
    t.lastPlayedMatchId = hook.matchId;
    const playerTeam = t.teams.find((x) => x.isPlayer);
    const match = t.matches.find((m) => m.id === hook.matchId);
    const won = res.winnerId && playerTeam && res.winnerId === playerTeam.id;
    const eliminated =
      t.status === "active" && !!playerTeam?.eliminated && isKnockoutFormat(t.config.format);
    const champion = t.status === "completed" && playerTeam && t.championId === playerTeam.id;
    const completed = t.status === "completed";
    if (completed) {
      tourStore.history = [t, ...tourStore.history.filter((h) => h.id !== t.id)].slice(0, 20);
      tourStore.active = null;
      tourViewing = t;
    }
    saveTournamentStore();
    const nextPlayerMatch = findNextPlayerMatch(t);
    let headline = "Match Recorded";
    let detail = "";
    if (champion) {
      headline = playerTeam.name + " are Tournament Champions!";
      detail = "Final score " + result.blue + "–" + result.orange + ". Hoist the Turbo Cup!";
    } else if (completed) {
      const champTeam = t.teams.find((x) => x.id === t.championId);
      headline = "Tournament Complete · Finished " + formatPlacement(t.playerPlacement);
      detail = (champTeam ? champTeam.name + " won the title. " : "") + "Open standings or trophy screen.";
    } else if (eliminated) {
      headline = "Eliminated in " + (match?.label || "Knockout Round");
      detail = "Final placement: " + formatPlacement(t.playerPlacement) + ". View bracket or start a new cup.";
    } else if (won) {
      headline = playerTeam.name + " advance!";
      detail = nextPlayerMatch
        ? "Next: " + nextPlayerMatch.label + " vs " + getOpponentName(t, nextPlayerMatch, playerTeam.id)
        : "Waiting for remaining bracket matches to conclude.";
    } else if (!res.winnerId) {
      headline = "Match Drawn · +1 Point Each";
      detail = "Standing updated in Round Robin table.";
    } else {
      headline = match?.bracket === "winners" && t.config.format === "double"
        ? "Dropped to Losers Bracket"
        : "Match Lost · Round Updated";
      detail = nextPlayerMatch
        ? "Next chance: " + nextPlayerMatch.label
        : "Check bracket for remaining matches.";
    }
    lastFinishedTourSummary = {
      roundLabel: match?.label || "Tournament Match",
      headline,
      detail,
      eliminated,
      champion,
      completed,
      tournamentId: t.id,
    };
    syncTournamentResultButtons(lastFinishedTourSummary);
    renderTourHub();
  }
  function getOpponentName(t, m, teamId) {
    const oppId = m.teamAId === teamId ? m.teamBId : m.teamAId;
    return t.teams.find((x) => x.id === oppId)?.name || "TBD";
  }
  function formatPlacement(place) {
    if (!place) return "—";
    const s = ["th", "st", "nd", "rd"];
    const v = place % 100;
    return place + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function findNextPlayerMatch(t) {
    if (!t || t.status !== "active") return null;
    const p = t.teams.find((x) => x.isPlayer);
    if (!p) return null;
    return t.matches.find(
      (m) => m.status === "ready" && (m.teamAId === p.id || m.teamBId === p.id),
    ) || null;
  }
  function findNextAiMatch(t) {
    if (!t || t.status !== "active") return null;
    const p = t.teams.find((x) => x.isPlayer);
    return t.matches.find(
      (m) => m.status === "ready" && (!p || (m.teamAId !== p.id && m.teamBId !== p.id)),
    ) || null;
  }
  function setTourView(view) {
    tourView = view;
    const dlg = $("tournamentDialog");
    if (dlg) dlg.dataset.view = view;
    for (const sec of document.querySelectorAll("[data-tview]")) {
      sec.hidden = sec.dataset.tview !== view;
    }
    for (const btn of document.querySelectorAll("[data-tview-btn]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.tviewBtn === view));
    }
    const t = currentTour();
    $("tourTabBracket").disabled = !t;
    $("tourTabStats").disabled = !t;
    const badge = $("tourActiveBadge");
    if (badge) {
      if (t) {
        badge.hidden = false;
        badge.textContent =
          t.status === "completed" ? t.name + " · COMPLETE" : t.name + " · LIVE";
      } else {
        badge.hidden = true;
      }
    }
    if (view === "hub") renderTourHub();
    else if (view === "setup") renderTourSetup();
    else if (view === "bracket") renderTourBracket();
    else if (view === "stats") renderTourStats();
    else if (view === "history") renderTourHistory();
    else if (view === "final") renderTourFinalIntro();
    else if (view === "trophy") renderTourTrophy();
    refreshAudioScene();
  }
  function openTournamentDialog(view = "hub") {
    if (isPad) return;
    hideResults();
    setSettingsOpen(false);
    const dlg = $("tournamentDialog");
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
    setTourView(view);
  }
  function renderTourHub() {
    const resumeBtn = $("tourResumeBtn");
    const active = tourStore.active;
    resumeBtn.hidden = !active;
    if (active) resumeBtn.textContent = "Resume: " + active.name;
    const wins = tourStore.history.filter((t) => {
      const p = t.teams.find((x) => x.isPlayer);
      return p && t.championId === p.id;
    }).length;
    const finals = tourStore.history.filter((t) => {
      const p = t.teams.find((x) => x.isPlayer);
      return p && (t.championId === p.id || t.runnerUpId === p.id);
    }).length;
    setText("tourHubTrophies", wins + (wins === 1 ? " Championship" : " Championships"));
    const latest = tourStore.history[0];
    setText(
      "tourHubLatest",
      latest
        ? "Latest: " + latest.name + " · " + (latest.teams.find((x) => x.id === latest.championId)?.name || "Champion")
        : "Win a tournament to hoist the cup",
    );
    setText(
      "tourHubHistoryHint",
      tourStore.history.length + " saved tournament" + (tourStore.history.length === 1 ? "" : "s") + " in archive.",
    );
    setText(
      "tourHubRecordHint",
      finals + " final" + (finals === 1 ? "" : "s") + " reached · " + wins + " title" + (wins === 1 ? "" : "s") + " won.",
    );
    $("tourTabBracket").disabled = !currentTour();
    $("tourTabStats").disabled = !currentTour();
  }
  function buildSetupTeams(count, keepPlayer) {
    const pTeam = keepPlayer && tourSetupTeams.find((t) => t.isPlayer);
    const playerName = cleanName($("tourPlayerTeamName").value) || pTeam?.name || "Apex Velocity";
    const playerColor = /^#[0-9a-f]{6}$/i.test($("tourPlayerColor").value) ? $("tourPlayerColor").value : "#49e4ff";
    const playerEmblem = $("tourPlayerEmblem").value || "shield";
    const p1 = cleanName($("tourPlayerP1").value) || cleanName(slotNames.blue) || "Captain";
    const p2 = cleanName($("tourPlayerP2").value) || cleanName(slotNames.blue2) || "Wingman";
    const two = $("tourCfgTeamSize").value === "2v2";
    const player = {
      id: tourSetupPlayerId,
      name: playerName,
      emblem: playerEmblem,
      color: playerColor,
      seed: 1,
      isPlayer: true,
      roster: two ? [p1, p2] : [p1],
    };
    const pool = TOUR_AI_PRESETS.filter(
      (p) => p.name.toLowerCase() !== player.name.toLowerCase(),
    );
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const aiTeams = pool.slice(0, count - 1).map((preset, i) => ({
      id: "team-ai-" + (i + 1),
      name: preset.name,
      emblem: preset.emblem,
      color: preset.color,
      seed: i + 2,
      isPlayer: false,
      roster: two ? [preset.roster[0], preset.roster[1]] : [preset.roster[0]],
    }));
    tourSetupTeams = [player, ...aiTeams];
  }
  function updateTourConfigInfo() {
    const format = $("tourCfgFormat").value;
    const size = Number($("tourCfgSize").value) || 8;
    const two = $("tourCfgTeamSize").value === "2v2";
    $("tourPlayerP2Wrap").hidden = !two;
    syncDurationSelect($("tourCfgDuration"), two ? "bot2v2" : "bot", Number($("tourCfgDuration").value) || 180);
    const k = Math.log2(size);
    const roundsLabel =
      format === "single"
        ? k + " rounds (" + (size - 1) + " matches)"
        : format === "double"
          ? k + "W + " + 2 * (k - 1) + "L + GF (" + (2 * size - 2) + " matches)"
          : size - 1 + " matchdays (" + (size * (size - 1)) / 2 + " matches)";
    $("tourCfgRounds").value = roundsLabel;
    const tie = $("tourCfgTiebreak");
    if (format !== "roundrobin") {
      tie.value = "overtime";
      tie.options[1].disabled = true;
    } else {
      tie.options[1].disabled = false;
    }
    setText("tourRegCount", size + " Seeded Teams");
  }
  function renderTourSetup() {
    const size = Number($("tourCfgSize").value) || 8;
    if (tourSetupTeams.length !== size) buildSetupTeams(size, true);
    updateTourConfigInfo();
    const pColor = $("tourPlayerColor").value || "#49e4ff";
    const pEmb = $("tourPlayerEmblem").value || "shield";
    $("tourPlayerEmblemPreview").innerHTML = tourEmblemSvg(pEmb, pColor, 68);
    const sw = $("tourPlayerSwatches");
    if (!sw.childElementCount) {
      for (const hex of TOUR_SWATCHES) {
        const b = element("button", "tour-swatch");
        b.type = "button";
        b.style.background = hex;
        b.setAttribute("aria-label", "Team color " + hex);
        b.onclick = () => {
          $("tourPlayerColor").value = hex;
          renderTourSetup();
        };
        sw.append(b);
      }
    }
    // Sync player team edits into tourSetupTeams[0]
    const pTeam = tourSetupTeams.find((t) => t.isPlayer);
    const two = $("tourCfgTeamSize").value === "2v2";
    if (pTeam) {
      pTeam.name = cleanName($("tourPlayerTeamName").value) || pTeam.name;
      pTeam.color = pColor;
      pTeam.emblem = pEmb;
      const p1 = cleanName($("tourPlayerP1").value) || "Captain";
      const p2 = cleanName($("tourPlayerP2").value) || "Wingman";
      pTeam.roster = two ? [p1, p2] : [p1];
    }
    const grid = $("tourTeamList");
    grid.replaceChildren();
    for (const team of tourSetupTeams) {
      const card = element("div", "tour-team-card" + (team.isPlayer ? " is-player" : ""));
      card.style.setProperty("--team-color", team.color);
      const emb = element("div", "tour-emblem-sm");
      emb.innerHTML = tourEmblemSvg(team.emblem, team.color, 28);
      const body = element("div", "tour-team-card-body");
      const nameInput = element("input");
      nameInput.type = "text";
      nameInput.maxLength = 18;
      nameInput.value = team.name;
      nameInput.setAttribute("aria-label", "Team " + team.seed + " name");
      nameInput.oninput = () => {
        team.name = nameInput.value.slice(0, 18);
        if (team.isPlayer) $("tourPlayerTeamName").value = team.name;
      };
      const meta = element(
        "small",
        "",
        (team.isPlayer ? "YOU · " : "AI · ") + team.roster.slice(0, two ? 2 : 1).join(" & "),
      );
      body.append(nameInput, meta);
      const seed = element("span", "tour-seed-badge", "#" + team.seed);
      card.append(emb, body, seed);
      grid.append(card);
    }
    $("tourSetupError").hidden = true;
  }
  function startQuickTournament() {
    const size = Number($("tourQuickSize").value) || 8;
    const teamSize = $("tourQuickMode").value === "2v2" ? "2v2" : "1v1";
    const diff = normalizeDifficulty($("tourQuickDiff").value);
    $("tourCfgSize").value = String(size);
    $("tourCfgFormat").value = "single";
    $("tourCfgTeamSize").value = teamSize;
    $("tourCfgDiff").value = diff;
    $("tourCfgDuration").value = "180";
    $("tourCfgArena").value = "neon";
    $("tourCfgName").value = "Quick " + size + "-Team Cup";
    buildSetupTeams(size, true);
    const cfg = {
      name: $("tourCfgName").value,
      format: "single",
      size,
      teamSize,
      duration: 180,
      arena: "neon",
      difficulty: diff,
      tiebreak: "overtime",
    };
    const state = createTournamentState(cfg, tourSetupTeams, tourSetupPlayerId);
    tourStore.active = state;
    tourViewing = null;
    tourRoundFilter = "all";
    saveTournamentStore();
    setTourView("bracket");
  }
  function launchTournamentMatch(matchId) {
    const t = tourStore.active;
    if (!t || t.status !== "active") return;
    const m = t.matches.find((x) => x.id === matchId);
    if (!m || m.status !== "ready") return;
    const teamA = t.teams.find((x) => x.id === m.teamAId);
    const teamB = t.teams.find((x) => x.id === m.teamBId);
    if (!teamA || !teamB) return;
    // Keep player's team on Blue side so keyboard / P1 phone controller always controls it.
    const swap = teamB.isPlayer && !teamA.isPlayer;
    const blueTeam = swap ? teamB : teamA;
    const orangeTeam = swap ? teamA : teamB;
    const two = t.config.teamSize === "2v2";
    const hasLocalOrange = live("orange") || (two && live("orange2"));
    const mode = two
      ? hasLocalOrange ? "local2v2" : "bot2v2"
      : hasLocalOrange ? "local" : "bot";
    const fmtKey = carFormat(mode);
    const savedColors = { ...carColorsByFormat[fmtKey] };
    // Apply distinct readable club colors temporarily (restored automatically on finish/menu).
    const nextColors = { ...savedColors };
    nextColors.blue = blueTeam.color;
    nextColors.orange = orangeTeam.color;
    if (two) {
      nextColors.blue2 = tintHex(blueTeam.color, -18);
      nextColors.orange2 = tintHex(orangeTeam.color, 18);
    }
    carColorsByFormat[fmtKey] = nextColors;
    activeTournamentMatch = {
      tournamentId: t.id,
      tournamentName: t.name,
      matchId: m.id,
      matchLabel: m.label.toUpperCase(),
      isFinal: !!m.isFinal,
      isKnockout: isKnockoutFormat(t.config.format),
      tiebreak: t.config.tiebreak,
      mode,
      difficulty: t.config.difficulty,
      duration: t.config.duration,
      arena: t.config.arena,
      blueTeamId: blueTeam.id,
      orangeTeamId: orangeTeam.id,
      blueName: blueTeam.name,
      orangeName: orangeTeam.name,
      savedColors,
      savedFormat: fmtKey,
    };
    const dlg = $("tournamentDialog");
    if (dlg.open) dlg.close();
    phase = "ready";
    startMatch();
  }
  function renderMatchCard(t, m, nextMatchId, readOnly) {
    const teamA = t.teams.find((x) => x.id === m.teamAId);
    const teamB = t.teams.find((x) => x.id === m.teamBId);
    const isPlayerMatch = !!(teamA?.isPlayer || teamB?.isPlayer);
    const isReadyNext = !readOnly && m.id === nextMatchId;
    const card = element(
      "article",
      "tour-match-card" +
        (isPlayerMatch ? " is-player-match" : "") +
        (m.isFinal ? " is-final-match" : "") +
        (isReadyNext ? " is-ready-next" : ""),
    );
    const meta = element("div", "tour-match-meta");
    const statusText =
      m.status === "done"
        ? "FINAL"
        : m.status === "ready"
          ? isPlayerMatch ? "NEXT" : "READY"
          : "PENDING";
    const statusClass =
      m.status === "done"
        ? "status-done"
        : m.isFinal
          ? "status-final"
          : m.status === "ready"
            ? "status-ready"
            : "";
    meta.append(
      element("span", "", m.label),
      element("span", statusClass, statusText),
    );
    card.append(meta);
    for (const [team, score, id] of [
      [teamA, m.scoreA, m.teamAId],
      [teamB, m.scoreB, m.teamBId],
    ]) {
      const won = m.status === "done" && m.winnerId && m.winnerId === id;
      const lost = m.status === "done" && m.winnerId && m.winnerId !== id;
      const slotEl = element(
        "div",
        "tour-slot" +
          (won ? " is-winner" : "") +
          (lost ? " is-loser" : "") +
          (team?.isPlayer ? " is-player" : ""),
      );
      slotEl.style.setProperty("--team-color", team?.color || "#2a3f5e");
      const info = element("div", "tour-slot-info");
      if (team) {
        const emb = element("span", "tour-emblem-sm");
        emb.innerHTML = tourEmblemSvg(team.emblem, team.color, 20);
        info.append(emb);
      }
      info.append(element("span", "tour-slot-name", team ? team.name : "TBD"));
      const sc = element("span", "tour-slot-score", score !== null ? String(score) : "–");
      slotEl.append(info, sc);
      card.append(slotEl);
    }
    if (!readOnly && m.status === "ready" && t.status === "active") {
      const btn = element("button", "tour-match-action");
      btn.type = "button";
      if (isPlayerMatch) {
        btn.textContent = m.isFinal ? "♛ Play Final →" : "Play Match →";
        btn.onclick = () => {
          if (m.isFinal) setTourView("final");
          else launchTournamentMatch(m.id);
        };
      } else {
        btn.textContent = "Simulate AI Match";
        btn.onclick = () => {
          simulateTournamentMatch(t, m.id);
          saveTournamentStore();
          renderTourBracket();
        };
      }
      card.append(btn);
    }
    return card;
  }
  function renderTourBracket() {
    const t = currentTour();
    if (!t) {
      setTourView("hub");
      return;
    }
    const readOnly = t.status === "completed" || !!tourViewing;
    const total = t.matches.length;
    const done = t.matches.filter((m) => m.status === "done").length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const pBar = $("tourProgressBar");
    pBar.replaceChildren(
      element("strong", "", t.name),
      element(
        "span",
        "hint",
        t.config.format === "single"
          ? "Single Elim"
          : t.config.format === "double"
            ? "Double Elim"
            : "Round Robin",
      ),
      (() => {
        const track = element("div", "tour-progress-track");
        const fill = element("i");
        fill.style.width = pct + "%";
        track.append(fill);
        return track;
      })(),
      element("span", "", done + " / " + total + " matches"),
    );

    const nextCard = $("tourNextMatchCard");
    nextCard.className = "tour-next-card";
    nextCard.replaceChildren();
    const nextPlayer = findNextPlayerMatch(t);
    const nextAi = findNextAiMatch(t);
    if (t.status === "completed") {
      const champ = t.teams.find((x) => x.id === t.championId);
      nextCard.classList.add("is-final");
      const left = element("div");
      left.append(
        element("span", "tour-tag", "TOURNAMENT COMPLETE"),
        element("div", "tour-versus-team", (champ ? champ.name : "Champion") + " won the championship!"),
      );
      const actions = element("div", "tour-next-actions");
      const trBtn = element("button", "primary", "View Trophy");
      trBtn.type = "button";
      trBtn.onclick = () => setTourView("trophy");
      const stBtn = element("button", "", "Standings");
      stBtn.type = "button";
      stBtn.onclick = () => setTourView("stats");
      actions.append(trBtn, stBtn);
      nextCard.append(left, actions);
    } else if (nextPlayer) {
      if (nextPlayer.isFinal) nextCard.classList.add("is-final");
      const tA = t.teams.find((x) => x.id === nextPlayer.teamAId);
      const tB = t.teams.find((x) => x.id === nextPlayer.teamBId);
      const left = element("div");
      left.append(element("span", "tour-tag", nextPlayer.isFinal ? "♛ CHAMPIONSHIP FINAL" : "UP NEXT · " + nextPlayer.label));
      const row = element("div", "tour-next-teams");
      const mk = (team) => {
        const w = element("span", "tour-versus-team");
        const e = element("span", "tour-emblem-sm");
        e.innerHTML = tourEmblemSvg(team.emblem, team.color, 26);
        w.append(e, element("span", "", team.name));
        return w;
      };
      row.append(mk(tA), element("span", "tour-vs-pill", "VS"), mk(tB));
      left.append(row);
      const actions = element("div", "tour-next-actions");
      const playBtn = element("button", "primary", nextPlayer.isFinal ? "Final Match Intro →" : "Play Match →");
      playBtn.type = "button";
      playBtn.onclick = () => {
        if (nextPlayer.isFinal) setTourView("final");
        else launchTournamentMatch(nextPlayer.id);
      };
      actions.append(playBtn);
      nextCard.append(left, actions);
    } else if (nextAi) {
      const left = element("div");
      left.append(
        element("span", "tour-tag", "WAITING FOR OTHER MATCHES"),
        element("div", "hint", "Simulate AI matches to advance the bracket to your next round."),
      );
      const actions = element("div", "tour-next-actions");
      const simAll = element("button", "primary", "Auto-Sim AI Matches →");
      simAll.type = "button";
      simAll.onclick = () => autoSimUntilPlayer(t);
      actions.append(simAll);
      nextCard.append(left, actions);
    }

    // Round filter pills
    const filters = $("tourRoundFilters");
    filters.replaceChildren();
    const groups = [...new Set(t.matches.map((m) => m.roundKey))];
    if (tourRoundFilter !== "all" && !groups.includes(tourRoundFilter)) tourRoundFilter = "all";
    const mkFilter = (key, label) => {
      const b = element("button", "", label);
      b.type = "button";
      b.setAttribute("aria-pressed", String(tourRoundFilter === key));
      b.onclick = () => {
        tourRoundFilter = key;
        renderTourBracket();
      };
      return b;
    };
    filters.append(mkFilter("all", "All Rounds"));
    for (const rk of groups) {
      const sample = t.matches.find((m) => m.roundKey === rk);
      filters.append(mkFilter(rk, sample?.roundLabel || rk));
    }

    // Render bracket container
    const wrap = $("tourBracketWrap");
    wrap.replaceChildren();
    const highlightId = nextPlayer?.id || nextAi?.id || null;

    if (t.config.format === "roundrobin") {
      const rounds = groups.filter((rk) => tourRoundFilter === "all" || rk === tourRoundFilter);
      for (const rk of rounds) {
        const ms = t.matches.filter((m) => m.roundKey === rk);
        wrap.append(element("h4", "tour-bracket-section-title", ms[0]?.roundLabel || rk));
        const grid = element("div", "tour-rr-fixtures");
        for (const m of ms) grid.append(renderMatchCard(t, m, highlightId, readOnly));
        wrap.append(grid);
      }
    } else {
      const sections =
        t.config.format === "double"
          ? [
              ["winners", "Winners Bracket", ""],
              ["losers", "Losers Bracket", "losers"],
              ["grand", "Grand Final", "grand"],
            ]
          : [["main", "Knockout Bracket", ""]];
      for (const [bKey, title, cls] of sections) {
        const bMatches = t.matches.filter(
          (m) => m.bracket === bKey && (tourRoundFilter === "all" || m.roundKey === tourRoundFilter),
        );
        if (!bMatches.length) continue;
        wrap.append(element("h4", "tour-bracket-section-title " + cls, title));
        const grid = element("div", "tour-bracket-grid");
        const rKeys = [...new Set(bMatches.map((m) => m.roundKey))];
        for (const rk of rKeys) {
          const ms = bMatches.filter((m) => m.roundKey === rk);
          const col = element("div", "tour-round-col");
          col.append(element("div", "tour-round-head", ms[0]?.roundLabel || rk));
          const list = element("div", "tour-round-matches");
          for (const m of ms) list.append(renderMatchCard(t, m, highlightId, readOnly));
          col.append(list);
          grid.append(col);
        }
        wrap.append(grid);
      }
    }

    const showSim = !readOnly && !!nextAi;
    $("tourSimNextAi").hidden = !showSim;
    $("tourSimAllAi").hidden = !showSim;
    $("tourAbandonBtn").hidden = readOnly;
  }
  function autoSimUntilPlayer(t) {
    let safety = 128;
    while (safety-- > 0 && t.status === "active") {
      const ai = findNextAiMatch(t);
      if (!ai) break;
      simulateTournamentMatch(t, ai.id);
      if (findNextPlayerMatch(t)) break;
    }
    if (t.status === "completed") {
      tourStore.history = [t, ...tourStore.history.filter((h) => h.id !== t.id)].slice(0, 20);
      tourStore.active = null;
      tourViewing = t;
      saveTournamentStore();
      setTourView("trophy");
      return;
    }
    saveTournamentStore();
    renderTourBracket();
  }
  function renderTourFinalIntro() {
    const t = currentTour();
    const m = t?.matches.find((x) => x.isFinal);
    if (!t || !m) {
      setTourView("bracket");
      return;
    }
    const tA = t.teams.find((x) => x.id === m.teamAId);
    const tB = t.teams.find((x) => x.id === m.teamBId);
    if (!tA || !tB) {
      setTourView("bracket");
      return;
    }
    setText("tourFinalHeading", t.name + " · Final");
    setText(
      "tourFinalMeta",
      arenaTheme(t.config.arena).name +
        " · " +
        t.config.teamSize.toUpperCase() +
        " · " +
        fmt(t.config.duration) +
        " · Golden Goal Overtime",
    );
    const stage = $("tourFinalStage");
    stage.replaceChildren();
    const mk = (team) => {
      const card = element("article", "tour-finalist-card");
      card.style.setProperty("--team-color", team.color);
      const emb = element("div", "tour-emblem-lg");
      emb.innerHTML = tourEmblemSvg(team.emblem, team.color, 68);
      card.append(
        emb,
        element("h4", "", team.name),
        element("div", "tour-finalist-record", team.stats.won + "W – " + team.stats.lost + "L · GD " + (team.stats.gd >= 0 ? "+" : "") + team.stats.gd),
        element("div", "tour-finalist-roster", team.roster.join(" · ")),
      );
      return card;
    };
    stage.append(mk(tA), element("div", "tour-final-vs", "VS"), mk(tB));
    $("tourFinalStartBtn").onclick = () => launchTournamentMatch(m.id);
    $("tourFinalStartBtn").disabled = m.status !== "ready" || t.status !== "active";
  }
  function renderTourStats() {
    const t = currentTour();
    if (!t) return;
    const ranked = computeTournamentStandings(t);
    setText("tourStatsSummary", t.teams.length + " teams · " + t.matches.filter((m) => m.status === "done").length + " played");
    const teamTable = element("table", "tour-table");
    const th = element("thead");
    const hr = element("tr");
    for (const h of ["#", "Team", "P", "W", "L", "GF", "GA", "GD", "Pts", "Status"]) {
      hr.append(element("th", "", h));
    }
    th.append(hr);
    const tb = element("tbody");
    ranked.forEach((team, idx) => {
      const tr = element(
        "tr",
        (team.isPlayer ? "is-player-row " : "") + (team.eliminated ? "is-eliminated-row" : ""),
      );
      const tdTeam = element("td");
      const wrap = element("div", "tour-table-team");
      const e = element("span", "tour-emblem-sm");
      e.innerHTML = tourEmblemSvg(team.emblem, team.color, 22);
      wrap.append(e, element("span", "", team.name));
      tdTeam.append(wrap);
      const status =
        t.championId === team.id
          ? "Champion"
          : t.runnerUpId === team.id
            ? "Finalist"
            : team.eliminated
              ? "Eliminated"
              : "Active";
      tr.append(
        element("td", "", String(idx + 1)),
        tdTeam,
        element("td", "", String(team.stats.played)),
        element("td", "", String(team.stats.won)),
        element("td", "", String(team.stats.lost)),
        element("td", "", String(team.stats.gf)),
        element("td", "", String(team.stats.ga)),
        element("td", "", (team.stats.gd >= 0 ? "+" : "") + team.stats.gd),
        element("td", "", String(team.stats.pts)),
        element("td", "", status),
      );
      tb.append(tr);
    });
    teamTable.append(th, tb);
    $("tourTeamStatsTable").replaceChildren(teamTable);

    const pRows = Object.values(t.playerStats || {}).sort(
      (a, b) => b.goals - a.goals || b.mvps - a.mvps || b.assists - a.assists || b.saves - a.saves,
    );
    if (!pRows.length) {
      $("tourPlayerStatsTable").replaceChildren(
        element("p", "hint", "Play a tournament match to populate individual player leaders."),
      );
      return;
    }
    const pTable = element("table", "tour-table");
    const pHead = element("thead");
    const pHr = element("tr");
    for (const h of ["Player", "Team", "W", "Goals", "Assists", "Saves", "Shots", "MVP"]) {
      pHr.append(element("th", "", h));
    }
    pHead.append(pHr);
    const pBody = element("tbody");
    for (const p of pRows) {
      const tr = element("tr");
      tr.append(
        element("td", "", p.name),
        element("td", "", p.teamName),
        element("td", "", String(p.wins)),
        element("td", "", String(p.goals)),
        element("td", "", String(p.assists)),
        element("td", "", String(p.saves)),
        element("td", "", String(p.shots)),
        element("td", "", String(p.mvps)),
      );
      pBody.append(tr);
    }
    pTable.append(pHead, pBody);
    $("tourPlayerStatsTable").replaceChildren(pTable);
  }
  function renderTourHistory() {
    const list = $("tourHistoryList");
    list.replaceChildren();
    if (!tourStore.history.length) {
      list.append(element("p", "hint", "No completed tournaments yet. Win a cup to record it here!"));
      return;
    }
    for (const h of tourStore.history) {
      const champ = h.teams.find((x) => x.id === h.championId);
      const runner = h.teams.find((x) => x.id === h.runnerUpId);
      const card = element("div", "tour-history-card");
      const info = element("div", "tour-history-info");
      info.append(
        element("strong", "", h.name),
        element(
          "small",
          "",
          new Date(h.completedAt || h.createdAt).toLocaleDateString() +
            " · " +
            h.config.size +
            " Teams · " +
            h.config.teamSize.toUpperCase() +
            " · " +
            h.config.format.toUpperCase(),
        ),
        element(
          "small",
          "",
          "Champion: " +
            (champ?.name || "—") +
            (runner ? " · Finalist: " + runner.name : "") +
            " · You: " +
            formatPlacement(h.playerPlacement),
        ),
      );
      const meta = element("div", "tour-history-meta");
      const openBtn = element("button", "", "View Bracket");
      openBtn.type = "button";
      openBtn.onclick = () => {
        tourViewing = h;
        tourRoundFilter = "all";
        setTourView("bracket");
      };
      const trBtn = element("button", "", "Trophy");
      trBtn.type = "button";
      trBtn.onclick = () => {
        tourViewing = h;
        setTourView("trophy");
      };
      meta.append(openBtn, trBtn);
      card.append(info, meta);
      list.append(card);
    }
  }
  function renderTourTrophy() {
    const t = currentTour();
    if (!t || t.status !== "completed") {
      setTourView("hub");
      return;
    }
    const champ = t.teams.find((x) => x.id === t.championId);
    const pTeam = t.teams.find((x) => x.isPlayer);
    const playerWon = champ && pTeam && champ.id === pTeam.id;
    const finalMatch = t.matches.find((m) => m.isFinal);
    setText(
      "tourChampSubtitle",
      playerWon
        ? "♛ TOURNAMENT CHAMPION ♛"
        : "TOURNAMENT COMPLETE · FINISHED " + formatPlacement(t.playerPlacement).toUpperCase(),
    );
    const row = $("tourChampTeamRow");
    row.replaceChildren();
    if (champ) {
      const emb = element("span", "tour-emblem-md");
      emb.innerHTML = tourEmblemSvg(champ.emblem, champ.color, 44);
      row.append(emb, element("span", "", champ.name));
    }
    setText(
      "tourChampFinalScore",
      finalMatch && finalMatch.scoreA !== null
        ? "Championship Final: " + finalMatch.scoreA + " – " + finalMatch.scoreB
        : t.name + " Champion",
    );
    const stats = $("tourChampStats");
    stats.replaceChildren();
    if (champ) {
      for (const [lbl, val] of [
        ["Wins", champ.stats.won],
        ["Goals For", champ.stats.gf],
        ["Goal Diff", (champ.stats.gd >= 0 ? "+" : "") + champ.stats.gd],
        ["Roster", champ.roster.join(" & ")],
      ]) {
        const chip = element("div", "tour-stat-chip");
        chip.append(element("small", "", lbl), element("b", "", String(val)));
        stats.append(chip);
      }
    }
    const topPlayer = Object.values(t.playerStats || {}).sort(
      (a, b) => b.mvps - a.mvps || b.goals - a.goals,
    )[0];
    setText(
      "tourChampMvp",
      topPlayer ? "♛ Tournament MVP: " + topPlayer.name + " (" + topPlayer.goals + "G · " + topPlayer.mvps + " MVP)" : "",
    );
    const confetti = $("tourConfetti");
    confetti.replaceChildren();
    if (!motionQuery.matches) {
      const count = graphics === "low" ? 12 : graphics === "high" ? 42 : 26;
      for (let i = 0; i < count; i++) {
        const p = element("i");
        p.style.setProperty("--x", Math.random() * 100 + "%");
        p.style.setProperty("--drift", (Math.random() - 0.5) * 140 + "px");
        p.style.setProperty("--delay", Math.random() * 2 + "s");
        p.style.setProperty("--dur", 2.6 + Math.random() * 1.8 + "s");
        p.dataset.c = String(i % 3);
        confetti.append(p);
      }
    }
    audioManager.play("end");
    audioManager.react(1);
  }
  function setupTournamentMode() {
    if (isPad) return;
    $("tournamentEntryBtn").onclick = () => openTournamentDialog("hub");
    $("settingsTournament").onclick = () => openTournamentDialog("hub");
    $("tourBackMenu").onclick = () => {
      tourViewing = null;
      if ($("tournamentDialog").open) $("tournamentDialog").close();
      refreshAudioScene();
    };
    $("tournamentDialog").addEventListener("close", () => {
      refreshAudioScene();
    });
    for (const btn of document.querySelectorAll("[data-tview-btn]")) {
      btn.onclick = () => {
        if (btn.dataset.tviewBtn === "hub") tourViewing = null;
        setTourView(btn.dataset.tviewBtn);
      };
    }
    $("tourQuickBtn").onclick = startQuickTournament;
    $("tourCreateBtn").onclick = () => {
      tourViewing = null;
      setTourView("setup");
    };
    $("tourResumeBtn").onclick = () => {
      tourViewing = null;
      tourRoundFilter = "all";
      setTourView("bracket");
    };
    $("tourCardRules").onclick = () => setTourView("rules");
    $("tourCardHistory").onclick = () => setTourView("history");
    $("tourCardTrophy").onclick = () => {
      const target = tourStore.history[0];
      if (target) {
        tourViewing = target;
        setTourView("trophy");
      } else {
        setTourView("history");
      }
    };
    for (const id of ["tourCfgFormat", "tourCfgSize", "tourCfgTeamSize", "tourPlayerTeamName", "tourPlayerEmblem", "tourPlayerColor", "tourPlayerP1", "tourPlayerP2"]) {
      const el = $(id);
      if (el) {
        el.onchange = el.oninput = () => {
          if (id === "tourCfgSize" || id === "tourCfgTeamSize") {
            buildSetupTeams(Number($("tourCfgSize").value) || 8, true);
          }
          renderTourSetup();
        };
      }
    }
    $("tourRandomTeams").onclick = () => {
      buildSetupTeams(Number($("tourCfgSize").value) || 8, true);
      renderTourSetup();
    };
    $("tourSetupCancel").onclick = () => setTourView("hub");
    $("tourStartBtn").onclick = () => {
      const cfg = {
        name: $("tourCfgName").value.trim(),
        format: $("tourCfgFormat").value,
        size: Number($("tourCfgSize").value) || 8,
        teamSize: $("tourCfgTeamSize").value === "2v2" ? "2v2" : "1v1",
        duration: Number($("tourCfgDuration").value) || 180,
        arena: $("tourCfgArena").value,
        difficulty: normalizeDifficulty($("tourCfgDiff").value),
        tiebreak: $("tourCfgTiebreak").value === "draw" && $("tourCfgFormat").value === "roundrobin" ? "draw" : "overtime",
      };
      const check = validateTournamentConfig(cfg, tourSetupTeams);
      const errEl = $("tourSetupError");
      if (!check.ok) {
        errEl.textContent = check.error;
        errEl.hidden = false;
        return;
      }
      errEl.hidden = true;
      tourStore.active = createTournamentState(cfg, tourSetupTeams, tourSetupPlayerId);
      tourViewing = null;
      tourRoundFilter = "all";
      saveTournamentStore();
      setTourView("bracket");
    };
    $("tourSimNextAi").onclick = () => {
      const t = tourStore.active;
      const ai = findNextAiMatch(t);
      if (!ai) return;
      simulateTournamentMatch(t, ai.id);
      if (t.status === "completed") {
        tourStore.history = [t, ...tourStore.history.filter((h) => h.id !== t.id)].slice(0, 20);
        tourStore.active = null;
        tourViewing = t;
        saveTournamentStore();
        setTourView("trophy");
        return;
      }
      saveTournamentStore();
      renderTourBracket();
    };
    $("tourSimAllAi").onclick = () => {
      if (tourStore.active) autoSimUntilPlayer(tourStore.active);
    };
    $("tourAbandonBtn").onclick = () => {
      if (!confirm("Abandon the active tournament? Progress will be lost.")) return;
      tourStore.active = null;
      tourViewing = null;
      saveTournamentStore();
      setTourView("hub");
    };
    $("tourFinalBack").onclick = () => setTourView("bracket");
    $("tourClearHistory").onclick = () => {
      if (!confirm("Clear all saved tournament history on this device?")) return;
      tourStore.history = [];
      tourViewing = null;
      saveTournamentStore();
      renderTourHistory();
    };
    $("tourTrophyBracket").onclick = () => setTourView("bracket");
    $("tourTrophyStats").onclick = () => setTourView("stats");
    $("tourTrophyNew").onclick = () => {
      tourViewing = null;
      setTourView("setup");
    };
    $("tourTrophyMenu").onclick = () => {
      tourViewing = null;
      if ($("tournamentDialog").open) $("tournamentDialog").close();
      returnToMenu(false);
    };
    // Tournament Result Dialog actions
    $("resultTourContinue").onclick = () => {
      const sum = lastFinishedTourSummary;
      lastFinishedTourSummary = null;
      syncTournamentResultButtons(null);
      if (!sum) {
        openTournamentDialog("bracket");
        return;
      }
      if (sum.completed) openTournamentDialog("trophy");
      else openTournamentDialog("bracket");
    };
    $("resultTourBracket").onclick = () => {
      syncTournamentResultButtons(null);
      openTournamentDialog("bracket");
    };
    $("resultTourHub").onclick = () => {
      syncTournamentResultButtons(null);
      tourViewing = null;
      openTournamentDialog("hub");
    };
  }

  let customizingAudio = false;
  let arenaDraft = null;
  let arenaPreviewAudio = false;
  let padArenaSeen = null;
  let padFeedbackState = null;
  const audioInputs = new Map();

  function syncAudioControls() {
    for (const [key, { input, output }] of audioInputs) {
      const value = audioManager.prefs[key];
      if (input.type === "checkbox") input.checked = value;
      else {
        input.value = value;
        output.textContent = value + "%";
      }
    }
    if (!isPad) {
      const muted = audioManager.prefs.muted;
      setText("sound", muted ? "Sound: muted" : "Sound: on");
      $("sound").setAttribute("aria-pressed", String(!muted));
    }
  }

  function setupAudioSettings() {
    const panel = $(isPad ? "padAudioSettings" : "hostAudioSettings");
    const levels = isPad ? ["master", "ui"] : Object.keys(AUDIO_LEVELS);
    for (const key of levels) {
      const label = element("label", "audio-level");
      const title = element("span", "audio-label", AUDIO_LEVELS[key][0]);
      const input = element("input");
      const output = element("output");
      input.type = "range";
      input.min = 0;
      input.max = 100;
      input.step = 1;
      input.setAttribute("aria-label", AUDIO_LEVELS[key][0]);
      output.htmlFor = input.id = panel.id + "-" + key;
      input.oninput = () => {
        output.textContent = input.value + "%";
        audioManager.prefs[key] = Number(input.value);
        audioManager.applyPreferences();
      };
      input.onchange = () => {
        audioManager.setPreferences({ [key]: Number(input.value) });
        audioManager.unlock().then(() => audioManager.play("ui"));
      };
      label.append(title, output, input);
      panel.append(label);
      audioInputs.set(key, { input, output });
    }
    const switches = isPad
      ? [["muted", "Mute this controller"], ["feedback", "Button feedback sounds"], ["vibration", "Vibration feedback"]]
      : [["muted", "Master mute"], ["speech", "English announcer"], ["spatial", "Stereo positioning"], ["musicEnabled", "Dynamic music"]];
    for (const [key, text] of switches) {
      const label = element("label", "audio-switch");
      const input = element("input");
      input.type = "checkbox";
      if (key === "vibration" && typeof navigator.vibrate !== "function") {
        input.disabled = true;
        label.title = "Vibration is unavailable in this browser.";
      }
      if (key === "speech" && (!window.speechSynthesis || !window.SpeechSynthesisUtterance)) {
        input.disabled = true;
        label.title = "Speech synthesis is unavailable in this browser.";
      }
      input.onchange = () => {
        audioManager.setPreferences({ [key]: input.checked });
        if (key !== "vibration") audioManager.unlock().then(() => audioManager.play("ui"));
        else if (input.checked) vibratePad(24);
        syncAudioControls();
      };
      label.append(input, document.createTextNode(text));
      panel.append(label);
      audioInputs.set(key, { input });
    }
    const reset = element("button", "audio-reset", "Reset Audio Settings");
    reset.type = "button";
    reset.onclick = () => {
      audioManager.setPreferences(audioManager.defaults());
      syncAudioControls();
      audioManager.unlock().then(() => audioManager.play("ui"));
    };
    panel.append(reset);
    syncAudioControls();

    if (!isPad) {
      const customize = () => {
        customizingAudio = true;
        refreshAudioScene();
      };
      $("gameCarCustomization").addEventListener("focusin", customize);
      $("gameCarCustomization").addEventListener("pointerdown", customize);
      $("settingsDrawer").addEventListener("focusin", (event) => {
        if ($("gameCarCustomization").contains(event.target)) return;
        customizingAudio = false;
        refreshAudioScene();
      });
    }
    const unlock = (event) => {
      if (!event.isTrusted || event.repeat) return;
      if (audioManager.context?.state === "running") return;
      audioManager.unlock();
    };
    document.addEventListener("pointerdown", unlock, { passive: true });
    document.addEventListener("pointerup", unlock, { passive: true });
    document.addEventListener("keydown", unlock);
    document.addEventListener("click", (event) => {
      if (audioManager.audible && event.target.closest?.('button:not(:disabled):not([data-control])'))
        audioManager.play("ui");
    });
  }

  function applyArenaAccent(element, id) {
    const theme = arenaTheme(id);
    element.dataset.arena = theme.id;
    element.style.setProperty("--arena-accent", theme.accent);
    element.style.setProperty("--arena-light", theme.light);
    element.style.setProperty("--arena-sky", theme.sky[1]);
  }

  function updateArenaLabel() {
    const selected = arenas.selected === "random" ? "Random Arena" : arenaTheme(arenas.selected).name;
    setText("arenaPreference", selected);
    setText("activeArenaName", phase === "ready" && arenas.selected === "random" ? "Random at kickoff" : arenas.theme.name);
    applyArenaAccent($("activeArenaName"), arenas.active);
  }

  function draftTheme() {
    return arenaTheme(arenaDraft === "random" ? arenas.active : arenaDraft);
  }

  function refreshAudioScene() {
    if (isPad) return;
    let scene = "menu";
    let theme = arenas.theme;
    if ($("arenaDialog").open && arenaPreviewAudio) {
      scene = "selection";
      theme = draftTheme();
    } else if ($("resultsDialog").open) {
      scene = $("victoryStage").hidden ? "results" : finalResult?.winner === "blue" ? "victory" : "defeat";
    } else if ($("tournamentDialog")?.open && $("tournamentDialog").dataset.view === "trophy") {
      scene = "victory";
    } else if (["playing", "goal", "countdown"].includes(phase)) {
      scene = overtime ? "overtime" : time <= 30 ? "final" : "match";
    } else if (customizingAudio && phase === "ready") {
      scene = "customization";
    }
    audioManager.setScene(scene, theme);
  }

  function updateStadiumAudio(now) {
    refreshAudioScene();
    const inPlay = phase === "playing";
    const field = inPlay || phase === "countdown" || phase === "goal";
    const stadium = field || ($("resultsDialog").open && !$("victoryStage").hidden) ||
      ($("arenaDialog").open && arenaPreviewAudio);
    const towardGoal = (ball.x - CX) * ball.vx > 0 && Math.abs(ball.vx) > 145 &&
      Math.abs(ball.y - CY) < (G2 - G1) * 0.8;
    const attack = inPlay && towardGoal ? Math.min(0.7, Math.abs(ball.x - CX) / (R - CX)) : 0;
    const tension = inPlay ? Math.min(1, attack + (time <= 10 ? 0.55 : time <= 30 ? 0.20 : 0)) : 0;
    audioManager.update(now, cars, inPlay || phase === "countdown", stadium, tension, pitchPan);
  }

  function vibratePad(pattern) {
    if (!isPad || !audioManager.prefs.vibration || document.hidden || typeof navigator.vibrate !== "function") return;
    try { navigator.vibrate(pattern); } catch {}
  }

  function padButtonFeedback(control) {
    if (audioManager.prefs.feedback && !audioManager.prefs.muted) {
      if (audioManager.audible) audioManager.play("ui");
      else audioManager.unlock().then(() => audioManager.play("ui"));
    }
    if (control === "boost") vibratePad(26);
  }

  function syncPadArena(online) {
    const label = $("padArenaBadge");
    const choosing = remoteState?.phase === "ready" || remoteState?.phase === "over";
    const current = online && ((choosing && remoteState.arenaChoice) || remoteState?.arena);
    if (label.hidden === !!current) label.hidden = !current;
    if (!current) {
      padFeedbackState = null;
      return;
    }
    if (padArenaSeen !== current) {
      padArenaSeen = current;
      const pendingRandom = current === "random";
      const theme = arenaTheme(current);
      const icon = pendingRandom ? "random" : theme.id;
      setText("padArenaName", pendingRandom ? "Random Arena" : theme.name);
      $("padArenaIcon").setAttribute("href", "#pad-icon-" + icon);
    }
    const { sequence, blue, orange, impacts } = remoteState;
    const hit = impacts?.[slot] ?? 0;
    if (padFeedbackState?.sequence === sequence) {
      if (blue > padFeedbackState.blue || orange > padFeedbackState.orange) vibratePad([45, 35, 65]);
      else if (hit > padFeedbackState.hit && remoteState.phase === "playing") vibratePad(23);
    }
    padFeedbackState = { sequence, blue, orange, hit };
  }

  function setupArenaSelection() {
    const dialog = $("arenaDialog");
    const cards = new Map();

    function renderDraft() {
      for (const [id, card] of cards) {
        const active = id === arenaDraft;
        card.setAttribute("aria-pressed", String(active));
        card.querySelector(".arena-card-status").textContent = active ? "Selected" : "Select";
      }
      $("arenaRandom").setAttribute("aria-pressed", String(arenaDraft === "random"));
      setText("arenaSelectionStatus", arenaDraft === "random"
        ? "A different arena is drawn at each new kickoff."
        : draftTheme().name + " selected.");
      if (!$("arenaPreviewSection").hidden) {
        arenas.preview($("arenaPreview"), ARENAS[carFormat(matchMode)], draftTheme().id);
        setText("arenaPreviewName", arenaDraft === "random" ? draftTheme().name + " · example arena" : draftTheme().name);
      }
      refreshAudioScene();
    }

    for (const theme of Object.values(ARENA_THEMES)) {
      const card = element("button", "arena-card");
      card.type = "button";
      applyArenaAccent(card, theme.id);
      const preview = element("canvas");
      preview.width = 300;
      preview.height = 168;
      preview.setAttribute("aria-hidden", "true");
      const title = element("strong", "", theme.name);
      const details = element("span", "arena-card-description", theme.description);
      const badge = element("span", "arena-card-status", "Select");
      const palette = element("span", "arena-card-palette");
      palette.setAttribute("aria-hidden", "true");
      for (const color of [theme.accent, theme.light]) {
        const chip = element("i");
        chip.style.background = color;
        palette.append(chip);
      }
      const footer = element("span", "arena-card-footer");
      footer.append(palette, badge);
      card.append(preview, title, details, footer);
      card.onclick = () => {
        arenaDraft = theme.id;
        renderDraft();
      };
      cards.set(theme.id, card);
      $("arenaCards").append(card);
    }

    function openArena() {
      if (!["ready", "over"].includes(phase) || dialog.open) return;
      arenaDraft = arenas.selected;
      arenaPreviewAudio = false;
      $("arenaPreviewAudio").setAttribute("aria-pressed", "false");
      $("arenaPreviewAudio").textContent = "Preview Audio";
      $("arenaPreviewSection").hidden = true;
      $("arenaShowPreview").setAttribute("aria-expanded", "false");
      $("arenaBack").textContent = phase === "over" ? "Back to Results" : "Back to Settings";
      for (const [id, card] of cards) {
        if (card.dataset.format === carFormat(matchMode)) continue;
        arenas.preview(card.querySelector("canvas"), ARENAS[carFormat(matchMode)], id);
        card.dataset.format = carFormat(matchMode);
      }
      dialog.showModal();
      renderDraft();
    }

    function closeArena() {
      arenaPreviewAudio = false;
      dialog.close();
      refreshAudioScene();
    }

    $("chooseArena").onclick = $("resultArena").onclick = openArena;
    $("arenaBack").onclick = closeArena;
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeArena();
    });
    $("arenaRandom").onclick = () => {
      arenaDraft = "random";
      renderDraft();
    };
    $("arenaShowPreview").onclick = () => {
      const preview = $("arenaPreviewSection");
      preview.hidden = !preview.hidden;
      $("arenaShowPreview").setAttribute("aria-expanded", String(!preview.hidden));
      renderDraft();
    };
    $("arenaPreviewAudio").onclick = async () => {
      if (arenaPreviewAudio) {
        arenaPreviewAudio = false;
        $("arenaPreviewAudio").setAttribute("aria-pressed", "false");
        $("arenaPreviewAudio").textContent = "Preview Audio";
        refreshAudioScene();
        return;
      }
      if (audioManager.prefs.muted || !audioManager.prefs.master) {
        setText("arenaSelectionStatus", "Unmute audio to hear the preview.");
        return;
      }
      if (!await audioManager.unlock() || !dialog.open) {
        if (dialog.open) setText("arenaSelectionStatus", "Audio is unavailable in this browser.");
        return;
      }
      arenaPreviewAudio = true;
      $("arenaPreviewAudio").setAttribute("aria-pressed", "true");
      $("arenaPreviewAudio").textContent = "Stop Preview Audio";
      refreshAudioScene();
      audioManager.play("go", 0, 0.55);
      audioManager.react(0.2);
      setText("arenaSelectionStatus", "Previewing " + draftTheme().name + " audio.");
    };
    $("arenaConfirm").onclick = () => {
      if (!["ready", "over"].includes(phase)) return;
      arenas.select(arenaDraft, phase === "ready");
      updateArenaLabel();
      invalidateCaches();
      closeArena();
      sendState(true);
    };
    const adaptive = $("adaptiveArena");
    adaptive.checked = arenas.adaptive;
    adaptive.onchange = () => {
      arenas.adaptive = adaptive.checked;
      arenas.reduced = false;
      arenas.slowSamples = arenas.fastSamples = 0;
      try { localStorage.setItem("turbo-arena-adaptive", adaptive.checked ? "on" : "off"); } catch {}
      invalidateCaches();
    };
    refreshAudioScene();
    updateArenaLabel();
  }

  setupAudioSettings();
  setupCarEditor();
  if (isPad) {
    $("controller").hidden = false;
    setupThumbstick();
    $("padProfile").dataset.team = slotTeam(slot);
    for (const id of ["remoteBlue", "remoteOrange"]) {
      $(id).onanimationend = () => $(id).classList.remove("score-pop");
    }
    new ResizeObserver(applyPadLayout).observe($("padDeck"));
    syncPadPrefInputs();
    applyPadLayout();
    for (const [key, control] of Object.entries(padControls)) setupLayoutDrag(control, key);
    $("padFullscreen").onclick = togglePadFullscreen;
    for (const ev of ["fullscreenchange", "webkitfullscreenchange"])
      document.addEventListener(ev, syncPadFullscreen);
    syncPadFullscreen();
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
    padButtons.forEach((b) => {
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        if (editingLayout || e.button !== 0 || b.getAttribute("aria-disabled") === "true") return;
        b.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, b.dataset.control);
        inputChanged();
        padButtonFeedback(b.dataset.control);
      });
      const release = (e) => {
        if (pointers.delete(e.pointerId)) inputChanged();
      };
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
        b.addEventListener(type, release);
    });
    setupPadResults();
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
        if (phase === "over" && trio()) {
          phase = "ready";
          overlay("TURBO ARENA", "Ready?", "Choose your match settings.", "Kick off");
        }
        if (phase === "ready") {
          topScore = blue = orange = 0;
          $("overlayText").textContent = nextMode === "boomerang"
            ? "Defend your own goal. P1 left, P2 right, P3 bottom. Score in either rival goal."
            : "Hit the ball with your car. Boost past your rival. Score in the orange goal.";
        }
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
      audioManager.setPreferences({ muted: !audioManager.prefs.muted });
      syncAudioControls();
      if (!audioManager.prefs.muted && await audioManager.unlock()) audioManager.play("ui");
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
        difficulty = normalizeDifficulty($("difficulty").value);
        $("difficulty").value = difficulty;
        updateModeLabels();
        sendState(true);
      }
    };
    const aiBtn = $("aiTagsToggle");
    if (aiBtn) {
      const syncAiBtn = () => {
        aiBtn.setAttribute("aria-pressed", String(showAiTags));
        aiBtn.textContent = showAiTags ? "Hide AI indicators" : "Show AI indicators";
      };
      syncAiBtn();
      aiBtn.onclick = () => {
        showAiTags = !showAiTags;
        try {
          localStorage.setItem("turbo-arena-ai-tags", showAiTags ? "1" : "0");
        } catch {}
        syncAiBtn();
      };
    }
    $("perfToggle").onclick = togglePerfHud;
    setupHostResults();
    setupArenaSelection();
    setupTournamentMode();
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
        if (!opt[s] || (trio() && !trioSlots.includes(s))) continue;
        const card = document.createElement("div");
        card.className = "qr-card qr-" + s;
        const head = document.createElement("div");
        head.className = "qr-card-head";
        const dot = document.createElement("i");
        dot.id = "qrDot-" + s;
        dot.classList.toggle("online", live(s));
        const txt = document.createElement("span");
        txt.textContent = trio() ? PLAYER_ID[s] + " · " + home[s] : PLAYER_ID[s] + " · " + slotTeam(s).toUpperCase();
        if (trio()) head.style.color = carColorsByFormat.boomerang[s];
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
      team.querySelector('[value="orange2"]').disabled = trio();
      if (trio() && team.value === "orange2") team.value = "blue";
      team.querySelector('[value="blue2"]').textContent = trio() ? "Right / Player 2" : "Blue / Player 2 (2v2)";
      updateQr();
      if (typeof forceAll === "boolean") showAll = forceAll;
      else if (is2v2Mode($("mode").value)) showAll = true;
      $("singleQrWrap").hidden = showAll;
      grid.hidden = !showAll;
      toggleBtn.setAttribute("aria-pressed", String(showAll));
      toggleBtn.textContent = showAll
        ? "Show single large QR"
        : trio() ? "Show all 3 QR codes" : "Show all 4 QR codes (2v2)";
    };
    toggleBtn.onclick = () => syncQrLayout(!showAll);
    if (options.length) {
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

// ─── Competitive Tournament Engine (pure data & logic, zero physics duplication) ───
const TOUR_STORAGE_KEY = "turbo-arena-tournament-v1";
const TOUR_SWATCHES = [
  "#49e4ff", "#ff9a51", "#5c7cff", "#ff4f6e",
  "#5bffb0", "#ffd84d", "#c184ff", "#ff74d4",
];
const TOUR_AI_PRESETS = [
  { name: "Neon Vipers", emblem: "wing", color: "#ff9a51", roster: ["Kairo", "Vex"] },
  { name: "Solar Pulse", emblem: "bolt", color: "#ffd84d", roster: ["Blaze", "Nova"] },
  { name: "Cobalt Drift", emblem: "hex", color: "#5c7cff", roster: ["Zero", "Rift"] },
  { name: "Crimson Apex", emblem: "flame", color: "#ff4f6e", roster: ["Fury", "Ignis"] },
  { name: "Volt Phantom", emblem: "diamond", color: "#c184ff", roster: ["Echo", "Shade"] },
  { name: "Emerald Turbo", emblem: "shield", color: "#5bffb0", roster: ["Jade", "Dash"] },
  { name: "Cyber Titans", emblem: "crown", color: "#ff74d4", roster: ["Hex", "Byte"] },
  { name: "Astro Knights", emblem: "star", color: "#7ad7ff", roster: ["Orion", "Lyra"] },
  { name: "Plasma Wolves", emblem: "wing", color: "#ff7b54", roster: ["Fang", "Storm"] },
  { name: "Obsidian Core", emblem: "hex", color: "#9db0ff", roster: ["Onyx", "Ash"] },
  { name: "Magma Strike", emblem: "flame", color: "#ff5c33", roster: ["Lava", "Cinder"] },
  { name: "Hyper Surge", emblem: "bolt", color: "#39f5d8", roster: ["Spark", "Flux"] },
  { name: "Quantum Jets", emblem: "diamond", color: "#e18aff", roster: ["Qubit", "Warp"] },
  { name: "Iron Falcons", emblem: "shield", color: "#b6c7dc", roster: ["Hawk", "Steel"] },
  { name: "Comet Royals", emblem: "crown", color: "#ffe072", roster: ["Rex", "Sol"] },
  { name: "Prism Raiders", emblem: "star", color: "#ff85c0", roster: ["Beam", "Glint"] },
];

function isKnockoutFormat(format) {
  return format === "single" || format === "double";
}

function tintHex(hex, delta) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
  if (!m) return "#49e4ff";
  const c = (v) => Math.max(24, Math.min(248, parseInt(v, 16) + delta)).toString(16).padStart(2, "0");
  return "#" + c(m[1]) + c(m[2]) + c(m[3]);
}

function tourEmblemSvg(type, color, size = 32) {
  const c = /^#[0-9a-f]{6}$/i.test(String(color || "")) ? color : "#49e4ff";
  let shape;
  switch (type) {
    case "hex":
      shape = '<polygon points="20,3 35,11 35,29 20,37 5,29 5,11" fill="#0d1b32" stroke="' + c + '" stroke-width="2.6"/><circle cx="20" cy="20" r="6" fill="' + c + '"/>';
      break;
    case "wing":
      shape = '<path d="M5 10l15 5 15-5-6 18-9 7-9-7L5 10Z" fill="#0d1b32" stroke="' + c + '" stroke-width="2.4"/><path d="M12 16l8 5 8-5" stroke="' + c + '" stroke-width="2.4" fill="none"/>';
      break;
    case "bolt":
      shape = '<circle cx="20" cy="20" r="16" fill="#0d1b32" stroke="' + c + '" stroke-width="2.4"/><path d="M22 8l-9 13h7l-2 11 9-13h-7l2-11Z" fill="' + c + '"/>';
      break;
    case "crown":
      shape = '<rect x="5" y="6" width="30" height="28" rx="6" fill="#0d1b32" stroke="' + c + '" stroke-width="2.4"/><path d="M10 26l3-11 7 5 7-5 3 11H10Z" fill="' + c + '"/>';
      break;
    case "star":
      shape = '<circle cx="20" cy="20" r="16" fill="#0d1b32" stroke="' + c + '" stroke-width="2.4"/><path d="M20 9l3.3 6.7 7.4 1.1-5.4 5.2 1.3 7.4L20 26l-6.6 3.4 1.3-7.4-5.4-5.2 7.4-1.1L20 9Z" fill="' + c + '"/>';
      break;
    case "diamond":
      shape = '<polygon points="20,3 36,20 20,37 4,20" fill="#0d1b32" stroke="' + c + '" stroke-width="2.5"/><polygon points="20,12 28,20 20,28 12,20" fill="' + c + '"/>';
      break;
    case "flame":
      shape = '<path d="M20 4l13 8v12c0 7-6 11-13 13-7-2-13-6-13-13V12l13-8Z" fill="#0d1b32" stroke="' + c + '" stroke-width="2.4"/><path d="M20 10c4 5 7 8 7 13a7 7 0 0 1-14 0c0-3 1.5-5 3-7 0 2 1 3 2 3 0-3 1-6 2-9Z" fill="' + c + '"/>';
      break;
    default:
      shape = '<path d="M20 4l14 5v11c0 8-6 13-14 16C12 33 6 28 6 20V9l14-5Z" fill="#0d1b32" stroke="' + c + '" stroke-width="2.6"/><path d="M13 20l5 5 9-10" stroke="' + c + '" stroke-width="2.8" fill="none" stroke-linecap="round"/>';
  }
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' + shape + "</svg>";
}

function tourSeedOrder(size) {
  let order = [1, 2];
  while (order.length < size) {
    const next = [];
    const sum = order.length * 2 + 1;
    for (const s of order) next.push(s, sum - s);
    order = next;
  }
  return order;
}

function tourKnockoutRoundLabel(size, roundIdx, totalRounds) {
  const remaining = totalRounds - roundIdx;
  if (remaining === 1) return "Championship Final";
  if (remaining === 2) return "Semifinals";
  if (remaining === 3) return "Quarterfinals";
  if (remaining === 4) return "Round of 16";
  return "Round " + (roundIdx + 1);
}

function buildSingleElimBracket(teams) {
  const size = teams.length;
  const totalRounds = Math.log2(size);
  const bySeed = new Map(teams.map((t) => [t.seed, t]));
  const seeds = tourSeedOrder(size);
  const rounds = [];
  for (let r = 0; r < totalRounds; r++) {
    const count = size / 2 ** (r + 1);
    const label = tourKnockoutRoundLabel(size, r, totalRounds);
    const round = [];
    for (let i = 0; i < count; i++) {
      round.push({
        id: "M-R" + (r + 1) + "-" + (i + 1),
        bracket: "main",
        round: r,
        roundKey: "main-" + r,
        roundLabel: label,
        label: count === 1 ? label : label + " · M" + (i + 1),
        teamAId: null,
        teamBId: null,
        scoreA: null,
        scoreB: null,
        winnerId: null,
        status: "pending",
        nextMatchId: null,
        nextSlot: null,
        loserNextMatchId: null,
        loserNextSlot: null,
        isFinal: count === 1,
      });
    }
    rounds.push(round);
  }
  // Link winners forward
  for (let r = 0; r < totalRounds - 1; r++) {
    for (let i = 0; i < rounds[r].length; i++) {
      rounds[r][i].nextMatchId = rounds[r + 1][Math.floor(i / 2)].id;
      rounds[r][i].nextSlot = i % 2 === 0 ? "A" : "B";
    }
  }
  // Seed round 0
  for (let i = 0; i < rounds[0].length; i++) {
    rounds[0][i].teamAId = bySeed.get(seeds[i * 2])?.id || null;
    rounds[0][i].teamBId = bySeed.get(seeds[i * 2 + 1])?.id || null;
    if (rounds[0][i].teamAId && rounds[0][i].teamBId) rounds[0][i].status = "ready";
  }
  return rounds.flat();
}

function buildDoubleElimBracket(teams) {
  const size = teams.length;
  const k = Math.log2(size);
  const bySeed = new Map(teams.map((t) => [t.seed, t]));
  const seeds = tourSeedOrder(size);
  const wRounds = [];
  for (let r = 0; r < k; r++) {
    const count = size / 2 ** (r + 1);
    const label = r === k - 1 ? "Winners Final" : "Winners R" + (r + 1);
    const round = [];
    for (let i = 0; i < count; i++) {
      round.push({
        id: "W-R" + (r + 1) + "-" + (i + 1),
        bracket: "winners",
        round: r,
        roundKey: "w-" + r,
        roundLabel: label,
        label: count === 1 ? label : label + " · M" + (i + 1),
        teamAId: null,
        teamBId: null,
        scoreA: null,
        scoreB: null,
        winnerId: null,
        status: "pending",
        nextMatchId: null,
        nextSlot: null,
        loserNextMatchId: null,
        loserNextSlot: null,
        isFinal: false,
      });
    }
    wRounds.push(round);
  }
  for (let r = 0; r < k - 1; r++) {
    for (let i = 0; i < wRounds[r].length; i++) {
      wRounds[r][i].nextMatchId = wRounds[r + 1][Math.floor(i / 2)].id;
      wRounds[r][i].nextSlot = i % 2 === 0 ? "A" : "B";
    }
  }
  for (let i = 0; i < wRounds[0].length; i++) {
    wRounds[0][i].teamAId = bySeed.get(seeds[i * 2])?.id || null;
    wRounds[0][i].teamBId = bySeed.get(seeds[i * 2 + 1])?.id || null;
    if (wRounds[0][i].teamAId && wRounds[0][i].teamBId) wRounds[0][i].status = "ready";
  }

  const lRoundCount = 2 * (k - 1);
  const lRounds = [];
  for (let lr = 0; lr < lRoundCount; lr++) {
    const count = size / 2 ** (Math.floor(lr / 2) + 2);
    const label = lr === lRoundCount - 1 ? "Losers Final" : "Losers R" + (lr + 1);
    const round = [];
    for (let i = 0; i < count; i++) {
      round.push({
        id: "L-R" + (lr + 1) + "-" + (i + 1),
        bracket: "losers",
        round: lr,
        roundKey: "l-" + lr,
        roundLabel: label,
        label: count === 1 ? label : label + " · M" + (i + 1),
        teamAId: null,
        teamBId: null,
        scoreA: null,
        scoreB: null,
        winnerId: null,
        status: "pending",
        nextMatchId: null,
        nextSlot: null,
        loserNextMatchId: null,
        loserNextSlot: null,
        isFinal: false,
      });
    }
    lRounds.push(round);
  }
  // Link Losers round winners forward
  for (let lr = 0; lr < lRoundCount - 1; lr++) {
    if (lr % 2 === 0) {
      // Next is odd dropdown round (same count -> slot A)
      for (let i = 0; i < lRounds[lr].length; i++) {
        lRounds[lr][i].nextMatchId = lRounds[lr + 1][i].id;
        lRounds[lr][i].nextSlot = "A";
      }
    } else {
      // Next is even consolidation round (half count)
      for (let i = 0; i < lRounds[lr].length; i++) {
        lRounds[lr][i].nextMatchId = lRounds[lr + 1][Math.floor(i / 2)].id;
        lRounds[lr][i].nextSlot = i % 2 === 0 ? "A" : "B";
      }
    }
  }
  // Drop losers from Winners round 0 into Losers round 0
  for (let i = 0; i < wRounds[0].length; i++) {
    wRounds[0][i].loserNextMatchId = lRounds[0][Math.floor(i / 2)].id;
    wRounds[0][i].loserNextSlot = i % 2 === 0 ? "A" : "B";
  }
  // Drop losers from Winners rounds 1..k-1 into odd Losers rounds (reversed to avoid immediate rematch)
  for (let wr = 1; wr < k; wr++) {
    const lr = 2 * wr - 1;
    const target = lRounds[lr];
    for (let i = 0; i < wRounds[wr].length; i++) {
      wRounds[wr][i].loserNextMatchId = target[target.length - 1 - i].id;
      wRounds[wr][i].loserNextSlot = "B";
    }
  }
  const grandFinal = {
    id: "GF-1",
    bracket: "grand",
    round: 0,
    roundKey: "gf",
    roundLabel: "Grand Final",
    label: "Championship Final",
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    winnerId: null,
    status: "pending",
    nextMatchId: null,
    nextSlot: null,
    loserNextMatchId: null,
    loserNextSlot: null,
    isFinal: true,
  };
  wRounds[k - 1][0].nextMatchId = grandFinal.id;
  wRounds[k - 1][0].nextSlot = "A";
  lRounds[lRoundCount - 1][0].nextMatchId = grandFinal.id;
  lRounds[lRoundCount - 1][0].nextSlot = "B";
  return [...wRounds.flat(), ...lRounds.flat(), grandFinal];
}

function buildRoundRobinSchedule(teams) {
  const arr = teams.map((t) => t.id);
  const n = arr.length;
  const matches = [];
  const rounds = n - 1;
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i];
      const b = arr[n - 1 - i];
      matches.push({
        id: "RR-R" + (r + 1) + "-" + (i + 1),
        bracket: "league",
        round: r,
        roundKey: "rr-" + r,
        roundLabel: "Matchday " + (r + 1),
        label: "MD " + (r + 1) + " · M" + (i + 1),
        teamAId: r % 2 === 0 ? a : b,
        teamBId: r % 2 === 0 ? b : a,
        scoreA: null,
        scoreB: null,
        winnerId: null,
        status: "ready",
        nextMatchId: null,
        nextSlot: null,
        loserNextMatchId: null,
        loserNextSlot: null,
        isFinal: false,
      });
    }
    const fixed = arr[0];
    const rest = arr.slice(1);
    rest.unshift(rest.pop());
    arr.splice(0, arr.length, fixed, ...rest);
  }
  return matches;
}

function validateTournamentConfig(cfg, teams) {
  if (!cfg || !String(cfg.name || "").trim()) {
    return { ok: false, error: "Please enter a tournament name." };
  }
  if (!["single", "double", "roundrobin"].includes(cfg.format)) {
    return { ok: false, error: "Invalid tournament format." };
  }
  if (![4, 8, 16].includes(Number(cfg.size))) {
    return { ok: false, error: "Team count must be 4, 8, or 16." };
  }
  if (!["1v1", "2v2"].includes(cfg.teamSize)) {
    return { ok: false, error: "Team size must be 1v1 or 2v2." };
  }
  if (!Array.isArray(teams) || teams.length !== Number(cfg.size)) {
    return { ok: false, error: "Registered team count must match tournament size." };
  }
  const seen = new Set();
  for (const t of teams) {
    const clean = String(t.name || "").trim();
    if (!clean) return { ok: false, error: "Every team must have a non-empty name." };
    const key = clean.toLowerCase();
    if (seen.has(key)) return { ok: false, error: 'Duplicate team name: "' + clean + '".' };
    seen.add(key);
  }
  if (!teams.some((t) => t.isPlayer)) {
    return { ok: false, error: "At least one team must be assigned to the player." };
  }
  return { ok: true };
}

function createTournamentState(cfg, rawTeams, playerTeamId) {
  const teams = rawTeams.map((t, idx) => ({
    id: t.id || "team-" + (idx + 1),
    name: String(t.name || "Team " + (idx + 1)).trim().slice(0, 18),
    emblem: t.emblem || "shield",
    color: /^#[0-9a-f]{6}$/i.test(String(t.color || "")) ? t.color : "#49e4ff",
    seed: Number(t.seed) || idx + 1,
    isPlayer: t.id === playerTeamId || !!t.isPlayer,
    roster: Array.isArray(t.roster) && t.roster.length ? t.roster.slice(0, 2) : ["Pilot"],
    eliminated: false,
    stats: { played: 0, won: 0, lost: 0, drawn: 0, gf: 0, ga: 0, gd: 0, pts: 0 },
  }));
  const matches =
    cfg.format === "double"
      ? buildDoubleElimBracket(teams)
      : cfg.format === "roundrobin"
        ? buildRoundRobinSchedule(teams)
        : buildSingleElimBracket(teams);
  return {
    id: "tour-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
    name: String(cfg.name || "Turbo Cup").trim().slice(0, 32),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: null,
    config: {
      format: cfg.format,
      size: Number(cfg.size),
      teamSize: cfg.teamSize,
      duration: Number(cfg.duration) || 180,
      arena: cfg.arena || "neon",
      difficulty: cfg.difficulty || "normal",
      tiebreak: cfg.tiebreak === "draw" && cfg.format === "roundrobin" ? "draw" : "overtime",
    },
    teams,
    matches,
    playerStats: {},
    status: "active",
    championId: null,
    runnerUpId: null,
    playerPlacement: null,
    lastPlayedMatchId: null,
  };
}

function computeTournamentStandings(state) {
  return [...state.teams].sort((a, b) => {
    if (state.championId === a.id) return -1;
    if (state.championId === b.id) return 1;
    if (state.runnerUpId === a.id) return -1;
    if (state.runnerUpId === b.id) return 1;
    if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
    return (
      b.stats.pts - a.stats.pts ||
      b.stats.gd - a.stats.gd ||
      b.stats.gf - a.stats.gf ||
      b.stats.won - a.stats.won ||
      a.seed - b.seed
    );
  });
}

function recordTournamentMatchResult(state, matchId, blueScore, orangeScore, opts = {}) {
  if (!state || state.status !== "active") return { ok: false, error: "Tournament not active." };
  const m = state.matches.find((x) => x.id === matchId);
  if (!m || m.status !== "ready") return { ok: false, error: "Match is not ready." };
  const teamA = state.teams.find((x) => x.id === m.teamAId);
  const teamB = state.teams.find((x) => x.id === m.teamBId);
  if (!teamA || !teamB) return { ok: false, error: "Match teams missing." };

  let scoreA = Number(blueScore);
  let scoreB = Number(orangeScore);
  if (opts.blueTeamId && opts.orangeTeamId && opts.blueTeamId === m.teamBId && opts.orangeTeamId === m.teamAId) {
    scoreA = Number(orangeScore);
    scoreB = Number(blueScore);
  }
  if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB) || scoreA < 0 || scoreB < 0) {
    return { ok: false, error: "Invalid score." };
  }
  const knockout = isKnockoutFormat(state.config.format);
  if (knockout && scoreA === scoreB) {
    return { ok: false, error: "Knockout matches cannot end in a draw." };
  }

  m.scoreA = Math.floor(scoreA);
  m.scoreB = Math.floor(scoreB);
  m.status = "done";
  const winnerId = scoreA > scoreB ? teamA.id : scoreB > scoreA ? teamB.id : null;
  const loserId = winnerId ? (winnerId === teamA.id ? teamB.id : teamA.id) : null;
  m.winnerId = winnerId;

  // Update team statistics
  teamA.stats.played++;
  teamB.stats.played++;
  teamA.stats.gf += m.scoreA;
  teamA.stats.ga += m.scoreB;
  teamB.stats.gf += m.scoreB;
  teamB.stats.ga += m.scoreA;
  teamA.stats.gd = teamA.stats.gf - teamA.stats.ga;
  teamB.stats.gd = teamB.stats.gf - teamB.stats.ga;
  if (winnerId === teamA.id) {
    teamA.stats.won++;
    teamA.stats.pts += 3;
    teamB.stats.lost++;
  } else if (winnerId === teamB.id) {
    teamB.stats.won++;
    teamB.stats.pts += 3;
    teamA.stats.lost++;
  } else {
    teamA.stats.drawn++;
    teamB.stats.drawn++;
    teamA.stats.pts += 1;
    teamB.stats.pts += 1;
  }

  // Record REAL player stats only from live played matches (never fabricate sim player stats).
  if (opts.liveResult && Array.isArray(opts.liveResult.players)) {
    const live = opts.liveResult;
    const blueTeam = state.teams.find((x) => x.id === opts.blueTeamId) || teamA;
    const orangeTeam = state.teams.find((x) => x.id === opts.orangeTeamId) || teamB;
    for (const p of live.players) {
      const teamObj = p.team === "blue" ? blueTeam : orangeTeam;
      const key = teamObj.id + ":" + p.slot;
      if (!state.playerStats[key]) {
        state.playerStats[key] = {
          key,
          name: p.name,
          teamId: teamObj.id,
          teamName: teamObj.name,
          goals: 0,
          assists: 0,
          saves: 0,
          shots: 0,
          mvps: 0,
          wins: 0,
        };
      }
      const entry = state.playerStats[key];
      entry.name = p.name;
      entry.goals += p.goals || 0;
      entry.assists += p.assists || 0;
      entry.saves += p.saves || 0;
      entry.shots += p.shots || 0;
      if (live.mvp === p.slot) entry.mvps++;
      if (live.winner && live.winner === p.team) entry.wins++;
    }
  }

  // Propagate winners & losers
  const placeInMatch = (targetId, slotKey, tId) => {
    if (!targetId || !tId) return;
    const next = state.matches.find((x) => x.id === targetId);
    if (!next) return;
    if (slotKey === "A") next.teamAId = tId;
    else next.teamBId = tId;
    if (next.teamAId && next.teamBId && next.status === "pending") next.status = "ready";
  };
  if (knockout && winnerId && loserId) {
    placeInMatch(m.nextMatchId, m.nextSlot, winnerId);
    if (m.loserNextMatchId) {
      placeInMatch(m.loserNextMatchId, m.loserNextSlot, loserId);
    } else if (!m.isFinal) {
      const loser = state.teams.find((x) => x.id === loserId);
      if (loser) loser.eliminated = true;
    } else {
      const loser = state.teams.find((x) => x.id === loserId);
      if (loser) loser.eliminated = true;
    }
  }

  // Check completion
  if (knockout && m.isFinal && winnerId) {
    state.status = "completed";
    state.championId = winnerId;
    state.runnerUpId = loserId;
    state.completedAt = Date.now();
  } else if (!knockout && state.matches.every((x) => x.status === "done")) {
    const ranked = computeTournamentStandings(state);
    state.status = "completed";
    state.championId = ranked[0]?.id || null;
    state.runnerUpId = ranked[1]?.id || null;
    state.completedAt = Date.now();
  }

  const pTeam = state.teams.find((x) => x.isPlayer);
  if (pTeam) {
    const ranked = computeTournamentStandings(state);
    const pos = ranked.findIndex((x) => x.id === pTeam.id);
    if (pos >= 0) state.playerPlacement = pos + 1;
  }
  state.updatedAt = Date.now();
  return { ok: true, winnerId, loserId };
}

function simulateTournamentMatch(state, matchId, rng = Math.random) {
  const m = state.matches.find((x) => x.id === matchId);
  if (!m || m.status !== "ready") return { ok: false, error: "Match not ready." };
  const teamA = state.teams.find((x) => x.id === m.teamAId);
  const teamB = state.teams.find((x) => x.id === m.teamBId);
  if (!teamA || !teamB) return { ok: false, error: "Missing teams." };
  const maxBase = state.config.teamSize === "2v2" ? 5 : 4;
  // Subtle seed advantage for realism without locking upsets out.
  const edgeA = (teamB.seed - teamA.seed) * 0.06;
  let scoreA = Math.max(0, Math.round(rng() * maxBase + edgeA));
  let scoreB = Math.max(0, Math.round(rng() * maxBase - edgeA));
  if (isKnockoutFormat(state.config.format) && scoreA === scoreB) {
    if (rng() < 0.5 + Math.max(-0.15, Math.min(0.15, edgeA))) scoreA++;
    else scoreB++;
  }
  return recordTournamentMatchResult(state, matchId, scoreA, scoreB);
}

function validateSavedTournament(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  if (!raw.config || !Array.isArray(raw.teams) || !Array.isArray(raw.matches)) return null;
  if (!["single", "double", "roundrobin"].includes(raw.config.format)) return null;
  if (![4, 8, 16].includes(Number(raw.config.size))) return null;
  if (raw.teams.length !== Number(raw.config.size)) return null;
  if (!raw.matches.length) return null;
  if (!["active", "completed"].includes(raw.status)) return null;
  if (raw.status === "completed" && !raw.championId) return null;
  return raw;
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
    if (message.type === "action" && message.action === "reaction") {
      const fields = readReaction(message);
      if (fields) deliver("game", { ...from, type: "action", action: "reaction", ...fields });
    } else if (message.type === "action" && message.action === "rematch-request") {
      const resultId = readRematchId(message);
      if (resultId) deliver("game", { ...from, type: "action", action: "rematch-request", resultId });
    } else if (message.type === "action" && message.action === "car-color") {
      const edit = readCarColorEdit(message);
      if (edit) deliver("game", { ...from, type: "action", action: "car-color", ...edit });
    } else if (message.type === "action" && message.action === "settings" &&
               typeof message.name === "string") {
      deliver("game", { ...from, type: "action", action: "settings", name: message.name.slice(0, 80) });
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
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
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
