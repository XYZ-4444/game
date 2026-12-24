'use strict';
const $=id=>document.getElementById(id), params=new URLSearchParams(location.search), isPad=params.get('mode')==='controller', slot=params.get('team')==='orange'?'orange':'blue', role=isPad?'controller':'game', id=Math.random().toString(36).slice(2);
const phoneTicket = isPad && new URLSearchParams(location.hash.slice(1)).get('pair');
const channel = !phoneTicket && typeof BroadcastChannel === 'function'
  ? new BroadcastChannel('dualplay-turbo-arena-v2') : null;
const keys=['up','down','left','right','boost','dash'], blank=()=>Object.fromEntries(keys.map(k=>[k,false]));
const held=new Set(), pointers=new Map(), peers=new Map();
const stick = { pointer: null, x: 0, y: 0, frame: null };
const inputTimeout = 900;
const networkPeers = new Set();
let lastGame=0, remoteState=null, socket=null, leaving=false;

function post(type, extra = {}) {
  channel?.postMessage({ type, id, role, slot, ...extra });
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type, ...extra }));
  }
}
const keyMap={w:'up',s:'down',a:'left',d:'right',' ':'boost',Shift:'dash'}, orangeMap={ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right',Enter:'boost','/':'dash'};
const keyboard=(team)=>Object.fromEntries(keys.map(k=>[k,held.has(team+':'+k)]));
function padInput() {
  const input = keyboard('blue');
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
  post('input', { input: padInput() });
}

function inputChanged() {
  if (!isPad) return;
  const input = padInput();
  document.querySelectorAll('[data-control]').forEach(button => {
    button.classList.toggle('pressed', input[button.dataset.control]);
  });
  sendPadInput();
}

function paintStick(x, y) {
  $('stickKnob').style.transform = 'translate(' + x + 'px, ' + y + 'px)';
  $('thumbstick').classList.toggle('active', stick.pointer !== null);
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
  document.documentElement.classList.add('phone-pad');
  if (slot === 'orange') document.documentElement.style.setProperty('--stick-accent', 'var(--orange)');
  $('digitalSteering').hidden = true;
  $('analogSteering').hidden = false;
  $('keyboardControlHint').hidden = true;
  $('phoneControlHint').hidden = false;

  const control = $('thumbstick');
  $('analogSteering').closest('.pad-inputs').addEventListener('contextmenu', event => event.preventDefault());
  function move(event) {
    const rect = control.getBoundingClientRect();
    const radius = rect.width * 0.32;
    if (!radius) return;
    const x = (event.clientX - rect.left - rect.width / 2) / radius;
    const y = (event.clientY - rect.top - rect.height / 2) / radius;
    const magnitude = Math.hypot(x, y);
    const deadZone = 0.12;
    const visualScale = radius / Math.max(1, magnitude);
    const gain = magnitude > deadZone
      ? Math.min(1, (magnitude - deadZone) / (1 - deadZone)) / magnitude : 0;
    paintStick(x * visualScale, y * visualScale);
    stick.x = Math.round(x * gain * 100) / 100;
    stick.y = Math.round(y * gain * 100) / 100;
  }

  control.addEventListener('pointerdown', event => {
    if (stick.pointer !== null || event.button !== 0) return;
    event.preventDefault();
    control.setPointerCapture(event.pointerId);
    stick.pointer = event.pointerId;
    move(event);
    sendPadInput();
  });

  control.addEventListener('pointermove', event => {
    if (stick.pointer !== event.pointerId) return;
    move(event);
    // Send only the latest position each frame, even if touch events arrive faster.
    if (stick.frame === null) stick.frame = requestAnimationFrame(sendPadInput);
  });

  const release = event => {
    if (stick.pointer !== event.pointerId) return;
    resetStick();
    sendPadInput();
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    control.addEventListener(type, release);
  }
}

function routeKey(e){const k=e.key.length===1?e.key.toLowerCase():e.key;if(isPad)return keyMap[k]||orangeMap[k]?['blue',keyMap[k]||orangeMap[k]]:null;if(keyMap[k])return ['blue',keyMap[k]];if(orangeMap[k])return [matchMode==='local'?'orange':'blue',orangeMap[k]];return null;}
window.addEventListener('keydown',e=>{if(e.target.matches('select,input,textarea'))return;if(e.target.matches('button')&&e.key==='Enter')return;const a=routeKey(e);if(a){e.preventDefault();held.add(a.join(':'));inputChanged();}else if(!e.repeat&&e.key.toLowerCase()==='p'){if(isPad)post('action',{action:'pause'});else togglePause();}});
window.addEventListener('keyup',e=>{const a=routeKey(e);if(a){held.delete(a.join(':'));inputChanged();}});
window.addEventListener('blur', clearInput);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearInput();
});
window.addEventListener('pagehide', () => {
  leaving = true;
  clearInput();
  post('bye');
  socket?.close();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

function live(team) {
  return [...peers.values()].some(peer => peer.slot === team && Date.now() - peer.time < 2200);
}

function connection() {
  if (isPad) {
    const online = Date.now() - lastGame < 2200;
    $('dot').classList.toggle('online', online);
    $('connection').textContent = online ? 'Arena connected' : 'Waiting for arena';
    $('remotePhase').textContent = online ? (remoteState?.phase || 'READY').toUpperCase() : 'OFFLINE';
    $('remoteStart').disabled = $('remotePause').disabled = !online;
    if (!remoteState) return;
    $('remoteBlue').textContent = remoteState.blue;
    $('remoteOrange').textContent = remoteState.orange;
    $('remoteTime').textContent = fmt(remoteState.time);
    const boost = Math.round(remoteState[slot + 'Boost']) + '%';
    $('remoteBoost').textContent = boost;
    $('remoteBar').style.width = boost;
    return;
  }

  let connected = 0;
  for (const team of ['blue', 'orange']) {
    const online = live(team);
    if (online) connected++;
    $(team + 'Dot').classList.toggle('online', online);
    $(team + 'Conn').textContent = online ? 'Online' : 'Offline';
  }
  $('dot').classList.toggle('online', connected > 0);
  $('connection').textContent = ['Waiting for controller', '1 controller connected', '2 controllers connected'][connected];
}

function receive(message, network = false) {
  if (!message || message.role === role || message.id === id) return;
  if (isPad) {
    if (message.type === 'state') {
      lastGame = Date.now();
      remoteState = message.state;
    }
    if (message.type === 'hello') {
      lastGame = Date.now();
      post('input', { input: padInput() });
    }
    if (message.type === 'bye') lastGame = 0;
  } else if (message.type === 'bye') {
    peers.delete(message.id);
    networkPeers.delete(message.id);
  } else {
    const peer = peers.get(message.id) || { slot: message.slot, input: blank(), inputAt: 0 };
    peer.time = Date.now();
    if (message.type === 'input') {
      if (network && message.input.dash && !peer.input.dash && phase === 'playing') {
        peer.dashTapAt = peer.time;
      }
      peer.input = message.input;
      peer.inputAt = peer.time;
    }
    peers.set(message.id, peer);
    if (network) networkPeers.add(message.id);
    if (message.type === 'hello') sendState();
    if (message.type === 'action') {
      if (message.action === 'start') startMatch();
      if (message.action === 'pause') togglePause();
    }
  }
  connection();
}

if (channel) channel.onmessage = event => receive(event.data);

function connectNetwork(ticket, onStatus = () => {}) {
  if (leaving) return;
  const url = new URL('/connect', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('ticket', ticket);
  socket = new WebSocket(url);
  socket.onopen = () => {
    onStatus('open');
    if (isPad) post('input', { input: padInput() });
    else sendState();
  };
  socket.onmessage = event => receive(JSON.parse(event.data), true);
  socket.onclose = event => {
    if (isPad) {
      lastGame = 0;
      clearInput();
    } else {
      for (const id of networkPeers) peers.delete(id);
      networkPeers.clear();
    }
    connection();
    if (leaving) return;
    if (event.code === 4009) {
      onStatus('duplicate');
      return;
    }
    onStatus('closed');
    setTimeout(() => connectNetwork(ticket, onStatus), 1000);
  };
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
    if ((peer.input.stickX || peer.input.stickY) && peer.inputAt >= newestStick) {
      input.stickX = peer.input.stickX;
      input.stickY = peer.input.stickY;
      newestStick = peer.inputAt;
    }
  }
  return input;
}
const W=960,H=540,L=82,R=878,T=48,B=492,G1=190,G2=350,CR=19,BR=13,TAU=Math.PI*2,clamp=(n,a,b)=>Math.max(a,Math.min(b,n)),angleDiff=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
const canvas=$('pitch'),ctx=canvas.getContext('2d');
let phase='ready', priorPhase='playing', matchMode='bot', difficulty='pro', time=90, blue=0,orange=0, countdown=0, goalWait=0, overtime=false, goalTeam='', lastFrame=0,lastSync=0, shake=0, flash=0, particles=[], audio=null,sound=false;
const makeCar=(team)=>({team,x:team==='blue'?265:695,y:270,vx:0,vy:0,a:team==='blue'?0:Math.PI,boost:100,cool:0,dashHeld:false,boosting:false,trail:[]});
let p1=makeCar('blue'),p2=makeCar('orange'),ball={x:480,y:270,vx:0,vy:0};
const pads=[[210,125],[480,125],[750,125],[210,415],[480,415],[750,415]].map(([x,y])=>({x,y,cd:0}));
let record={played:0,wins:0,goals:0};try{const r=JSON.parse(localStorage.getItem('dualplay-turbo-record')||'null');if(r&&['played','wins','goals'].every(k=>Number.isFinite(r[k])&&r[k]>=0))record=r;}catch{}
function renderRecord(){for(const k of ['played','wins','goals'])$(k).textContent=record[k];}
function fmt(t){t=Math.max(0,Math.ceil(t));return Math.floor(t/60)+':'+String(t%60).padStart(2,'0');}
function sendState(){if(!isPad)post('state',{state:{phase,blue,orange,time,blueBoost:p1.boost,orangeBoost:p2.boost}});}
function hud(){ $('blueScore').textContent=blue;$('orangeScore').textContent=orange;$('clock').textContent=overtime?'OT '+fmt(time):fmt(time);$('phaseLabel').textContent=phase==='playing'?(overtime?'GOLDEN GOAL':'LIVE'):phase.toUpperCase();for(const [team,p] of [['blue',p1],['orange',p2]]){$(team+'Boost').textContent=Math.round(p.boost)+'%';$(team+'Bar').style.width=p.boost+'%';}}
function announce(text,color='#49e4ff'){$('announcement').textContent=text;$('announcement').style.color=color;$('announcement').hidden=!text;}
function overlay(tag,title,text,button){$('overlayTag').textContent=tag;$('overlayTitle').textContent=title;$('overlayText').textContent=text;$('start').textContent=button;$('overlay').hidden=false;}
function lockSetup(on){for(const k of ['mode','difficulty','duration'])$(k).disabled=on;$('setupHint').textContent=on?'Match in progress. Settings unlock when it ends.':'Change settings before kickoff or after a match.';}
function resetPitch(){p1=makeCar('blue');p2=makeCar('orange');ball={x:480,y:270,vx:0,vy:0};pads.forEach(p=>p.cd=0);particles=[];shake=0;flash=0;}
function kickoff(){resetPitch();countdown=3;phase='countdown';announce('3');}
function startMatch(){if(isPad)return;if(phase==='paused'){togglePause();return;}if(!['ready','over'].includes(phase))return;matchMode=$('mode').value;difficulty=$('difficulty').value;time=Number($('duration').value)||90;blue=orange=0;overtime=false;$('orangeName').textContent=matchMode==='bot'?'ORANGE / BOT':'ORANGE / P2';$('matchLabel').textContent=matchMode==='bot'?'1V1 • '+difficulty.toUpperCase()+' BOT':'1V1 • LOCAL';$('overlay').hidden=true;$('pause').disabled=false;$('pause').textContent='Pause';lockSetup(true);kickoff();hud();sendState();}
function togglePause(){if(isPad)return;if(phase==='paused'){phase=priorPhase;$('overlay').hidden=true;$('pause').textContent='Pause';}else if(['playing','countdown','goal'].includes(phase)){priorPhase=phase;phase='paused';overlay('TIME OUT','PAUSED','Take your time. The match will resume from here.','Resume →');$('pause').textContent='Resume';}hud();sendState();}
function finish(){phase='over';announce('');record.played++;record.goals+=blue;if(blue>orange)record.wins++;try{localStorage.setItem('dualplay-turbo-record',JSON.stringify(record));}catch{}renderRecord();lockSetup(false);$('pause').disabled=true;overlay('FULL TIME',blue>orange?'BLUE WINS!':orange>blue?'ORANGE WINS!':'DRAW!',`${blue} – ${orange} • ${blue===orange?'The match ends level.':'Ready for the rematch?'}`,'Rematch →');sfx('end');hud();sendState();}
function scoreGoal(team){if(phase!=='playing')return;team==='blue'?blue++:orange++;goalTeam=team;phase='goal';goalWait=2;shake=12;flash=.65;burst(ball.x,ball.y,team==='blue'?'#49e4ff':'#ff9a51',75,280);announce(team.toUpperCase()+' GOAL!',team==='blue'?'#49e4ff':'#ff9a51');sfx('goal');hud();sendState();}
function sfx(type){if(!sound||!audio)return;try{const t=audio.currentTime;const seq=type==='goal'?[330,440,550,660]:type==='end'?[440,330,220]:type==='dash'?[160,280]:type==='hit'?[95]:type==='pad'?[660,880]:[440];seq.forEach((f,i)=>{const o=audio.createOscillator(),g=audio.createGain(),start=t+i*.09;o.type=type==='hit'?'triangle':'sine';o.frequency.setValueAtTime(f,start);g.gain.setValueAtTime(.0001,start);g.gain.exponentialRampToValueAtTime(type==='hit'?.035:.075,start+.01);g.gain.exponentialRampToValueAtTime(.0001,start+.12);o.connect(g).connect(audio.destination);o.start(start);o.stop(start+.13);});}catch{}}
function burst(x,y,color,n,speed){for(let i=0;i<n;i++){let a=Math.random()*TAU,v=Math.random()*speed;particles.push({x,y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,life:.25+Math.random()*.65,color,r:1+Math.random()*3});}if(particles.length>300)particles.splice(0,particles.length-300);}
function botInput(){const c=p2,s=blank(),dx=ball.x-c.x,dy=ball.y-c.y,dist=Math.hypot(dx,dy);const behind=dist>55?45:0;let tx=clamp(ball.x+behind,L+22,R-22),ty=clamp(ball.y,T+22,B-22);if(dist<75){tx=ball.x;ty=ball.y;}if(ball.x>720&&ball.vx>110){tx=clamp(ball.x+ball.vx*.12,L+22,R-22);ty=clamp(ball.y+ball.vy*.12,T+22,B-22);}const err=angleDiff(Math.atan2(ty-c.y,tx-c.x),c.a);s.left=err<-.09;s.right=err>.09;s.up=Math.abs(err)<1.8;s.down=!s.up&&Math.abs(err)>2.6&&dist<55;s.boost=difficulty!=='rookie'&&Math.abs(err)<.3&&dist>115&&c.boost>20;s.dash=difficulty==='elite'&&dist<70&&Math.abs(err)<.23;return s;}
function moveCar(c, input, dt, isBot) {
  const difficultyScale = isBot ? { rookie: .70, pro: .88, elite: 1 }[difficulty] : 1;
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
    throttle = strength * Math.max(.14, Math.cos(error));
    driveLimit = 80 + strength * 225;
  } else {
    const turn = Number(input.right) - Number(input.left);
    c.a += turn * (2.9 + Math.min(speed / 270, 1) * 1.05) * dt * difficultyScale;
  }

  const fx = Math.cos(c.a), fy = Math.sin(c.a), sx = -fy, sy = fx;
  let forward = c.vx * fx + c.vy * fy;
  const side = (c.vx * sx + c.vy * sy) * Math.exp(-8 * dt);
  const boost = input.boost && c.boost > 1;
  c.boosting = boost;
  c.boost = clamp(c.boost + (boost ? -35 : 7) * dt, 0, 100);
  forward += (throttle * 460 * difficultyScale + (boost ? 510 * difficultyScale : 0)) * dt;
  forward *= Math.exp(-((throttle || boost) ? .65 : 1.8) * dt);
  let maxSpeed = (boost ? 470 : driveLimit) * difficultyScale;
  if (c.cool > 1) maxSpeed = Math.max(maxSpeed, 600 * difficultyScale * c.cool / 1.35);
  forward = clamp(forward, -170 * difficultyScale, maxSpeed);

  if ((input.dashTap || (input.dash && !c.dashHeld)) && c.cool <= 0) {
    forward = Math.min(600, Math.max(forward, 150) + 260 * difficultyScale);
    c.cool = 1.35;
    burst(c.x, c.y, c.team === 'blue' ? '#49e4ff' : '#ff9a51', 12, 120);
    if (!isBot) sfx('dash');
  }
  c.dashHeld = input.dash;
  c.vx = fx * forward + sx * side;
  c.vy = fy * forward + sy * side;
  c.x += c.vx * dt;
  c.y += c.vy * dt;

  if (c.x < L + CR || c.x > R - CR) {
    c.x = clamp(c.x, L + CR, R - CR);
    c.vx *= -.45;
  }
  if (c.y < T + CR || c.y > B - CR) {
    c.y = clamp(c.y, T + CR, B - CR);
    c.vy *= -.45;
  }
  if (boost || speed > 340) {
    c.trail.push({ x: c.x - fx * 19, y: c.y - fy * 19, life: .25 });
    if (c.trail.length > 24) c.trail.shift();
  }
  for (const p of pads) {
    if (p.cd <= 0 && c.boost < 98 && Math.hypot(c.x - p.x, c.y - p.y) < 29) {
      p.cd = 4;
      c.boost = Math.min(100, c.boost + 35);
      burst(p.x, p.y, '#f8db68', 12, 90);
      if (!isBot) sfx('pad');
    }
  }
}
function collide(a,b,ra,rb,restitution,massA,massB,ballHit=false){let dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy),sum=ra+rb;if(d>=sum)return;if(d<.001){dx=1;dy=0;d=1;}const nx=dx/d,ny=dy/d,invA=1/massA,invB=1/massB,inv=invA+invB,over=sum-d;a.x-=nx*over*invA/inv;b.x+=nx*over*invB/inv;a.y-=ny*over*invA/inv;b.y+=ny*over*invB/inv;const vn=(b.vx-a.vx)*nx+(b.vy-a.vy)*ny;if(vn<0){const j=-(1+restitution)*vn/inv;a.vx-=j*nx*invA;a.vy-=j*ny*invA;b.vx+=j*nx*invB;b.vy+=j*ny*invB;if(ballHit&&j>45){burst(b.x,b.y,'#eafaff',9,100);shake=Math.min(5,j/90);sfx('hit');}}}
function ballWalls(){if(ball.y<T+BR||ball.y>B-BR){ball.y=clamp(ball.y,T+BR,B-BR);ball.vy*=-.86;}const inMouth=ball.y>G1+BR&&ball.y<G2-BR;if(ball.x<L+BR&&!inMouth){ball.x=L+BR;ball.vx=Math.abs(ball.vx)*.86;}if(ball.x>R-BR&&!inMouth){ball.x=R-BR;ball.vx=-Math.abs(ball.vx)*.86;}if(inMouth&&ball.x<L-BR)scoreGoal('orange');if(inMouth&&ball.x>R+BR)scoreGoal('blue');}
function step(dt){for(const p of particles){p.x+=p.vx*dt;p.y+=p.vy*dt;p.life-=dt;}particles=particles.filter(p=>p.life>0);shake*=Math.exp(-8*dt);flash=Math.max(0,flash-dt);for(const c of [p1,p2]){for(const tr of c.trail)tr.life-=dt;c.trail=c.trail.filter(t=>t.life>0);}if(phase==='countdown'){const old=Math.ceil(countdown);countdown-=dt;if(countdown<=0){phase='playing';announce('');sfx('kick');}else if(Math.ceil(countdown)!==old){announce(String(Math.ceil(countdown)));sfx('kick');}return;}if(phase==='goal'){goalWait-=dt;if(goalWait<=0){if(overtime||time<=0&&blue!==orange)finish();else kickoff();}return;}if(phase!=='playing')return;time=Math.max(0,time-dt);for(const p of pads)p.cd=Math.max(0,p.cd-dt);moveCar(p1,getInput('blue'),dt,false);moveCar(p2,matchMode==='bot'?botInput():getInput('orange'),dt,matchMode==='bot');collide(p1,p2,CR,CR,.4,2.6,2.6);ball.x+=ball.vx*dt;ball.y+=ball.vy*dt;ball.vx*=Math.exp(-.40*dt);ball.vy*=Math.exp(-.40*dt);for(const c of [p1,p2])collide(c,ball,CR,BR,.88,3.4,1,true);const bs=Math.hypot(ball.vx,ball.vy);if(bs>720){ball.vx*=720/bs;ball.vy*=720/bs;}ballWalls();if(phase==='playing'&&time<=0){if(blue!==orange||overtime)finish();else{overtime=true;time=60;kickoff();}}}
function circle(x,y,r,fill,stroke,line=1){ctx.beginPath();ctx.arc(x,y,r,0,TAU);if(fill){ctx.fillStyle=fill;ctx.fill();}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=line;ctx.stroke();}}
function rect(x,y,w,h,r,fill){ctx.fillStyle=fill;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();}
function line(x,y,X,Y,color,width=1){ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(X,Y);ctx.stroke();}
function drawField(){ctx.fillStyle='#07101d';ctx.fillRect(0,0,W,H);for(let x=15;x<W;x+=24){const color=(x<480?'#49e4ff':'#ff9a51');ctx.fillStyle=color;ctx.globalAlpha=.11+(.08*Math.sin(x*2.1));ctx.fillRect(x,12,13,14);ctx.fillRect(x,H-26,13,14);}ctx.globalAlpha=1;ctx.fillStyle='#0e323a';ctx.fillRect(L,T,R-L,B-T);for(let i=0;i<10;i++){ctx.fillStyle=i%2?'#123840':'#10313a';ctx.fillRect(L+i*(R-L)/10,T,(R-L)/10,B-T);}ctx.strokeStyle='#3f757d';ctx.lineWidth=2;ctx.strokeRect(L,T,R-L,B-T);line(480,T,480,B,'#52848a',2);circle(480,270,81,null,'#52848a',2);circle(480,270,4,'#52848a');for(const [x,c,sign] of [[L,'#49e4ff',1],[R,'#ff9a51',-1]]){ctx.fillStyle=sign===1?'#163c50':'#4a302a';ctx.fillRect(sign===1?x-45:x,G1,45,G2-G1);ctx.strokeStyle=c;ctx.lineWidth=3;ctx.strokeRect(sign===1?x-45:x,G1,45,G2-G1);ctx.globalAlpha=.32;for(let y=G1+10;y<G2;y+=10)line(x,y,x-sign*45,y,c);for(let dx=8;dx<45;dx+=8)line(x-sign*dx,G1,x-sign*dx,G2,c);ctx.globalAlpha=1;ctx.strokeStyle='#49727d';ctx.lineWidth=2;ctx.strokeRect(sign===1?x:x-100,150,100,240);ctx.shadowColor=c;ctx.shadowBlur=10;line(x,T,x,G1,c,3);line(x,G2,x,B,c,3);ctx.shadowBlur=0;circle(x,G1,5,c);circle(x,G2,5,c);}ctx.font='900 27px system-ui';ctx.textAlign='center';ctx.fillStyle='#d5ffff0e';ctx.fillText('DUALPLAY',480,279);ctx.font='700 12px system-ui';ctx.fillText('TURBO ARENA',480,298);for(const p of pads){ctx.save();ctx.shadowColor='#f8db68';ctx.shadowBlur=p.cd>0?0:12;circle(p.x,p.y,11,p.cd>0?'#233e41':'#655e30',p.cd>0?'#4a6465':'#f8db68',2);if(!p.cd){ctx.fillStyle='#f8db68';ctx.beginPath();ctx.moveTo(p.x+2,p.y-7);ctx.lineTo(p.x-5,p.y+1);ctx.lineTo(p.x,p.y+1);ctx.lineTo(p.x-2,p.y+7);ctx.lineTo(p.x+6,p.y-2);ctx.lineTo(p.x+1,p.y-2);ctx.fill();}ctx.restore();}}
function drawCar(c){const color=c.team==='blue'?'#49e4ff':'#ff9a51';for(const t of c.trail){ctx.globalAlpha=t.life*2;circle(t.x,t.y,5,color);}ctx.globalAlpha=1;ctx.save();ctx.translate(c.x,c.y);ctx.rotate(c.a);if(c.boosting){const grad=ctx.createLinearGradient(-50,0,-18,0);grad.addColorStop(0,'#ffffff00');grad.addColorStop(.5,color);grad.addColorStop(1,'#fff');ctx.fillStyle=grad;ctx.beginPath();ctx.moveTo(-19,-8);ctx.lineTo(-49-Math.random()*12,0);ctx.lineTo(-19,8);ctx.fill();}ctx.fillStyle='#02050b';ctx.fillRect(-17,-17,11,7);ctx.fillRect(7,-17,11,7);ctx.fillRect(-17,10,11,7);ctx.fillRect(7,10,11,7);ctx.shadowColor=color;ctx.shadowBlur=12;rect(-22,-12,44,24,6,color);ctx.shadowBlur=0;rect(-7,-9,14,18,4,'#112538');rect(-19,-8,8,16,3,'#294559');rect(14,-9,5,6,2,'#f4ffff');rect(14,3,5,6,2,'#f4ffff');rect(-22,-10,4,5,1,'#fb4566');rect(-22,5,4,5,1,'#fb4566');ctx.restore();ctx.font='bold 10px system-ui';ctx.textAlign='center';ctx.fillStyle=color;ctx.fillText(c.team==='blue'?'YOU':matchMode==='bot'?'BOT':'P2',c.x,c.y-26);if(c.cool>0){ctx.fillStyle='#ffffff33';ctx.fillRect(c.x-15,c.y+23,30,2);ctx.fillStyle=color;ctx.fillRect(c.x-15,c.y+23,30*(1-c.cool/1.35),2);}}
function drawBall(){circle(ball.x+3,ball.y+5,BR,'#05101999');ctx.save();ctx.shadowColor='#e1f7ff';ctx.shadowBlur=12;const g=ctx.createRadialGradient(ball.x-4,ball.y-5,1,ball.x,ball.y,BR);g.addColorStop(0,'#fff');g.addColorStop(1,'#91aab8');circle(ball.x,ball.y,BR,g,'#f4ffff',1.5);ctx.shadowBlur=0;ctx.translate(ball.x,ball.y);ctx.rotate((ball.x+ball.y)*.025);ctx.beginPath();for(let i=0;i<5;i++){const a=i*TAU/5-Math.PI/2;i?ctx.lineTo(Math.cos(a)*5,Math.sin(a)*5):ctx.moveTo(Math.cos(a)*5,Math.sin(a)*5);}ctx.closePath();ctx.fillStyle='#24394b';ctx.fill();for(let i=0;i<5;i++){const a=i*TAU/5-Math.PI/2;line(Math.cos(a)*5,Math.sin(a)*5,Math.cos(a)*12,Math.sin(a)*12,'#506779');}ctx.restore();}
function draw(){ctx.save();ctx.translate((Math.random()-.5)*shake,(Math.random()-.5)*shake);drawField();drawCar(p1);drawCar(p2);drawBall();for(const p of particles){ctx.globalAlpha=Math.min(1,p.life*2);circle(p.x,p.y,p.r,p.color);}ctx.globalAlpha=1;ctx.restore();if(flash>0){ctx.fillStyle=goalTeam==='blue'?`rgba(73,228,255,${flash*.15})`:`rgba(255,154,81,${flash*.15})`;ctx.fillRect(0,0,W,H);}}
function frame(now){const dt=Math.min(.05,(now-(lastFrame||now))/1000);lastFrame=now;if(phase!=='paused'){let rem=dt;while(rem>0){const part=Math.min(rem,1/120);step(part);rem-=part;}}draw();if(now-lastSync>100){hud();sendState();lastSync=now;}requestAnimationFrame(frame);}
function controllerUrl(team){const u=new URL(location.href);u.search='?mode=controller&team='+team;u.hash='';return u.href;}
function openController(team){const win=window.open(controllerUrl(team),'DualPlayTurbo'+team,'popup,width=490,height=760');if(!win)$('copyNotice').textContent='Popup blocked. Open this URL in a new window: '+controllerUrl(team);}
if(isPad){$('controller').hidden=false;if(phoneTicket)setupThumbstick();$('padTeam').textContent=slot.toUpperCase()+' TEAM';if(slot==='orange')$('padTeam').style.color='#ff9a51';document.querySelectorAll('[data-control]').forEach(b=>{b.addEventListener('pointerdown',e=>{e.preventDefault();b.setPointerCapture(e.pointerId);pointers.set(e.pointerId,b.dataset.control);inputChanged();});const release=e=>{pointers.delete(e.pointerId);inputChanged();};for(const type of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(type,release);});$('remoteStart').onclick=()=>post('action',{action:'start'});$('remotePause').onclick=()=>post('action',{action:'pause'});}else{$('game').hidden=false;renderRecord();$('start').onclick=startMatch;$('pause').onclick=togglePause;$('open1').onclick=()=>openController('blue');$('open2').onclick=()=>openController('orange');$('copy1').onclick=async()=>{try{await navigator.clipboard.writeText(controllerUrl('blue'));$('copyNotice').textContent='Link copied.';}catch{$('copyNotice').textContent=controllerUrl('blue');}};$('sound').onclick=async()=>{try{if(!audio)audio=new (window.AudioContext||window.webkitAudioContext)();if(audio.state==='suspended')await audio.resume();sound=!sound;$('sound').textContent='Sound: '+(sound?'on':'off');$('sound').setAttribute('aria-pressed',String(sound));if(sound)sfx('kick');}catch{$('sound').textContent='Sound unavailable';}};$('duration').onchange=()=>{if(phase==='ready'){time=Number($('duration').value);hud();}};requestAnimationFrame(frame);}
async function setupPhonePairing() {
  if (location.hostname !== '127.0.0.1' || location.protocol !== 'http:') return;
  try {
    const response = await fetch('/pairing');
    if (!response.ok) return;
    const { host, options } = await response.json();
    const network = $('pairNetwork');
    const team = $('pairTeam');
    for (const option of options) {
      network.add(new Option(option.ip + ' (' + option.name + ')', option.ip));
    }
    $('networkChoices').hidden = options.length < 2;
    const selected = () => options[network.selectedIndex][team.value];
    function updateQr() {
      $('phoneQr').src = selected().qr;
      $('copyNotice').textContent = '';
    }
    if (options.length) updateQr();
    network.onchange = team.onchange = updateQr;
    $('copyPhone').onclick = async () => {
      const { url } = selected();
      try {
        await navigator.clipboard.writeText(url);
        $('copyNotice').textContent = 'Phone link copied.';
      } catch {
        $('copyNotice').textContent = url;
      }
    };
    connectNetwork(host, status => {
      $('phonePairing').hidden = status !== 'open' || !options.length;
      $('pairHint').textContent = status === 'duplicate'
        ? 'Phone play is active in another arena tab. Close that tab and reload here.'
        : status === 'closed'
          ? 'Phone connection lost. If you restarted the server, reload the arena for a new code.'
          : options.length
            ? 'Connect both devices to the same Wi-Fi. Scan with your phone camera, then open the link.'
            : 'Connect this Mac to Wi-Fi and reload to generate a QR code.';
    });
  } catch {
    // The arena can also run on ordinary static hosting for same-browser play.
  }
}

if (phoneTicket) connectNetwork(phoneTicket);
if (!isPad) setupPhonePairing();
post('hello');
connection();
setInterval(() => {
  if (isPad) post('input', { input: padInput() });
  else sendState();
  connection();
}, 300);
