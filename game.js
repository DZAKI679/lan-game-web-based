(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const canvas = $("game");
  const ctx = canvas.getContext("2d");
  const WORLD = { w: 2400, h: 1600 };
  const TILE = 48;
  const keys = new Set();
  const touch = new Set();

  const player = { id: "local", name: "Player", x: 500, y: 400, speed: 230, color: "#4e8cff" };
  let remote = null;
  let peer = null;
  let channel = null;
  let isHost = false;
  let lastSent = 0;
  let lastFrame = performance.now();

  // Deterministic scenery: every browser draws the same world.
  let seed = 91273;
  function rand() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
  const decorations = [];
  for (let i = 0; i < 260; i++) {
    const x = 30 + rand() * (WORLD.w - 60);
    const y = 30 + rand() * (WORLD.h - 60);
    const type = rand() > 0.22 ? "tree" : "rock";
    decorations.push({ x, y, type, size: 0.75 + rand() * 0.6 });
  }

  // IndexedDB stores the local profile; fallback to localStorage if unavailable.
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return reject(new Error("IndexedDB tidak tersedia"));
      const req = indexedDB.open("lan-walk-db", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("settings");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function loadName() {
    try {
      const db = await openDB();
      const value = await new Promise((resolve, reject) => {
        const req = db.transaction("settings").objectStore("settings").get("playerName");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return value || "";
    } catch { return localStorage.getItem("lanWalkName") || ""; }
  }
  async function saveName(name) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put(name, "playerName");
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch { localStorage.setItem("lanWalkName", name); }
  }

  function setStatus(text, connected = false) {
    $("status").textContent = text;
    $("dot").style.background = connected ? "#53d69a" : "#e0a43b";
  }
  function safeName() {
    const name = $("playerName").value.trim().slice(0, 16);
    return name || "Player";
  }
  $("playerName").addEventListener("input", () => player.name = safeName());
  $("saveProfile").onclick = async () => {
    player.name = safeName();
    $("playerName").value = player.name;
    await saveName(player.name);
    setStatus("Nama disimpan");
  };
  loadName().then(name => {
    if (name) { $("playerName").value = name; player.name = name; }
  });

  // WebRTC manual signaling. No STUN/TURN server: attempts direct LAN connectivity.
  function makePeer(host) {
    if (peer) peer.close();
    isHost = host;
    peer = new RTCPeerConnection({ iceServers: [] });
    peer.onconnectionstatechange = () => {
      const state = peer.connectionState;
      setStatus(state === "connected" ? "Terhubung" : `Koneksi: ${state}`, state === "connected");
    };
    peer.ondatachannel = event => attachChannel(event.channel);
    return peer;
  }
  function attachChannel(ch) {
    channel = ch;
    channel.onopen = () => {
      setStatus("Terhubung", true);
      sendState(true);
    };
    channel.onclose = () => { remote = null; setStatus("Terputus"); };
    channel.onmessage = event => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "state" && data.id !== player.id) {
          remote = { id: data.id, name: String(data.name || "Player").slice(0,16),
            x: clamp(Number(data.x), 0, WORLD.w), y: clamp(Number(data.y), 0, WORLD.h),
            color: "#f0a34a" };
        }
        if (data.type === "hello") {
          channel.send(JSON.stringify({ type: "hello", id: player.id, name: player.name }));
        }
      } catch (err) { console.warn("Pesan multiplayer tidak valid", err); }
    };
  }
  function waitIce(pc) {
    return new Promise(resolve => {
      if (pc.iceGatheringState === "complete") return resolve();
      const timeout = setTimeout(resolve, 12000);
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") { clearTimeout(timeout); resolve(); }
      });
    });
  }
  $("createRoom").onclick = async () => {
    try {
      player.name = safeName();
      const pc = makePeer(true);
      attachChannel(pc.createDataChannel("game", { ordered: true }));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      setStatus("Membuat Offer...");
      await waitIce(pc);
      $("offerInput").value = JSON.stringify(pc.localDescription);
      setStatus("Offer siap — kirim ke Client");
    } catch (e) { console.error(e); setStatus("Gagal membuat room"); alert(e.message); }
  };
  $("joinRoom").onclick = async () => {
    try {
      player.name = safeName();
      const raw = $("offerInput").value.trim();
      if (!raw) throw new Error("Tempel Offer dari Host terlebih dahulu.");
      const offer = JSON.parse(raw);
      if (offer.type !== "offer" || !offer.sdp) throw new Error("Offer tidak valid.");
      const pc = makePeer(false);
      await pc.setRemoteDescription(offer);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      setStatus("Membuat Answer...");
      await waitIce(pc);
      $("answerOutput").value = JSON.stringify(pc.localDescription);
      setStatus("Answer siap — kirim ke Host");
    } catch (e) { console.error(e); alert("Tidak bisa membuat Answer: " + e.message); }
  };
  $("applyAnswer").onclick = async () => {
    try {
      if (!peer || !isHost) throw new Error("Buat room sebagai Host terlebih dahulu.");
      const answer = JSON.parse($("hostAnswer").value.trim());
      if (answer.type !== "answer" || !answer.sdp) throw new Error("Answer tidak valid.");
      await peer.setRemoteDescription(answer);
      setStatus("Answer diterapkan, menghubungkan...");
    } catch (e) { alert(e.message); }
  };
  $("copyAnswer").onclick = async () => {
    const value = $("answerOutput").value;
    if (!value) return alert("Belum ada Answer.");
    try { await navigator.clipboard.writeText(value); setStatus("Answer disalin"); }
    catch { $("answerOutput").select(); document.execCommand("copy"); }
  };
  $("disconnect").onclick = () => {
    if (peer) peer.close();
    peer = null; channel = null; remote = null;
    setStatus("Offline");
  };

  function sendState(force = false) {
    if (!channel || channel.readyState !== "open") return;
    const now = performance.now();
    if (!force && now - lastSent < 50) return; // 20 updates/sec
    lastSent = now;
    channel.send(JSON.stringify({ type: "state", id: player.id, name: player.name,
      x: Math.round(player.x), y: Math.round(player.y) }));
  }
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

  window.addEventListener("keydown", e => {
    const k = e.key.toLowerCase();
    if (["w","a","s","d","arrowup","arrowdown","arrowleft","arrowright"," "].includes(k)) e.preventDefault();
    keys.add(k);
  });
  window.addEventListener("keyup", e => keys.delete(e.key.toLowerCase()));
  window.addEventListener("blur", () => { keys.clear(); touch.clear(); });
  document.querySelectorAll("[data-dir]").forEach(button => {
    const dir = button.dataset.dir;
    button.addEventListener("pointerdown", e => { e.preventDefault(); touch.add(dir); });
    ["pointerup","pointercancel","pointerleave"].forEach(type =>
      button.addEventListener(type, () => touch.delete(dir)));
  });

  function drawWorld(camX, camY) {
    ctx.fillStyle = "#78b85e";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Grass pattern
    for (let y = Math.floor(camY/TILE)*TILE; y < camY+canvas.height+TILE; y += TILE) {
      for (let x = Math.floor(camX/TILE)*TILE; x < camX+canvas.width+TILE; x += TILE) {
        const gx = Math.floor(x/TILE), gy = Math.floor(y/TILE);
        const n = ((gx*73856093) ^ (gy*19349663)) >>> 0;
        if (n % 5 === 0) {
          ctx.fillStyle = "#70ae57";
          ctx.fillRect(x-camX+10, y-camY+13, 3, 3);
          ctx.fillRect(x-camX+27, y-camY+31, 2, 2);
        }
      }
    }
    for (const d of decorations) {
      const sx = d.x-camX, sy = d.y-camY;
      if (sx < -70 || sy < -70 || sx > canvas.width+70 || sy > canvas.height+70) continue;
      if (d.type === "tree") {
        ctx.fillStyle = "#5a422e"; ctx.fillRect(sx-5*d.size, sy+7*d.size, 10*d.size, 20*d.size);
        ctx.fillStyle = "#286b42"; ctx.beginPath(); ctx.arc(sx, sy, 22*d.size, 0, Math.PI*2); ctx.fill();
        ctx.fillStyle = "#39834b"; ctx.beginPath(); ctx.arc(sx-7*d.size, sy-7*d.size, 13*d.size, 0, Math.PI*2); ctx.fill();
      } else {
        ctx.fillStyle = "#858d83"; ctx.beginPath(); ctx.ellipse(sx,sy,12*d.size,8*d.size,0,0,Math.PI*2); ctx.fill();
        ctx.fillStyle = "#aab2a6"; ctx.fillRect(sx-4*d.size,sy-4*d.size,7*d.size,3*d.size);
      }
    }
  }
  function drawPlayer(p, camX, camY, local = false) {
    const x = p.x-camX, y = p.y-camY;
    // shadow
    ctx.fillStyle = "rgba(0,0,0,.22)";
    ctx.beginPath(); ctx.ellipse(x,y+12,13,6,0,0,Math.PI*2); ctx.fill();
    // body
    ctx.fillStyle = p.color; ctx.fillRect(x-10,y-15,20,25);
    ctx.fillStyle = "#f2c49b"; ctx.fillRect(x-8,y-27,16,15);
    ctx.fillStyle = "#49362d"; ctx.fillRect(x-9,y-29,18,6);
    ctx.fillStyle = "#17252b"; ctx.fillRect(x-4,y-21,2,2); ctx.fillRect(x+3,y-21,2,2);
    ctx.fillStyle = "#102018"; ctx.font = "bold 14px system-ui"; ctx.textAlign = "center";
    ctx.fillText(p.name, x, y-38);
    if (local) { ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.strokeRect(x-12,y-17,24,29); }
  }

  function frame(now) {
    const dt = Math.min((now-lastFrame)/1000, 0.05); lastFrame = now;
    let dx = 0, dy = 0;
    if (keys.has("w") || keys.has("arrowup") || touch.has("up")) dy--;
    if (keys.has("s") || keys.has("arrowdown") || touch.has("down")) dy++;
    if (keys.has("a") || keys.has("arrowleft") || touch.has("left")) dx--;
    if (keys.has("d") || keys.has("arrowright") || touch.has("right")) dx++;
    if (dx && dy) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
    player.x = clamp(player.x + dx*player.speed*dt, 20, WORLD.w-20);
    player.y = clamp(player.y + dy*player.speed*dt, 40, WORLD.h-20);
    sendState();

    const camX = clamp(player.x-canvas.width/2, 0, WORLD.w-canvas.width);
    const camY = clamp(player.y-canvas.height/2, 0, WORLD.h-canvas.height);
    drawWorld(camX, camY);
    if (remote) drawPlayer(remote, camX, camY);
    drawPlayer(player, camX, camY, true);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
