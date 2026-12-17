// PicaVolt · Joc de la pantalla "No arriben les dades": la vaca salta el pastor elèctric.
// Es carrega només quan surt aquesta pantalla (i queda a la memòria cau del service worker per quan no hi ha cobertura).
// Només consumeix mentre s'hi juga: quan perds, canvies de pestanya o surt de la pantalla, s'atura.
(function () {
  "use strict";
  var BEST_KEY = "koni-joc-best";
  var H = 130, GROUND = H - 18, COW_X = 34;
  var GRAVITY = 0.6, JUMP = -9.5, SPEED0 = 4, ACCEL = 0.0018;

  window.koniJoc = function (host) {
    if (!host || host.querySelector("canvas")) return;
    var canvas = document.createElement("canvas");
    var W = Math.min(340, host.clientWidth || 300);
    var dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.cssText = "display:block;width:" + W + "px;height:" + H + "px;margin:16px auto 0;touch-action:manipulation;cursor:pointer";
    canvas.setAttribute("aria-label", "Joc: toca per fer saltar la vaca per sobre del pastor elèctric");
    host.appendChild(canvas);
    var ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    var best = Number(localStorage.getItem(BEST_KEY)) || 0;
    var g, raf = 0, last = 0;

    function reset() {
      g = { state: "idle", y: 0, vy: 0, speed: SPEED0, dist: 0, fences: [], next: 60, t: 0 };
    }

    function jump() {
      if (g.state === "idle" || g.state === "over") { reset(); g.state = "run"; start(); }
      if (g.y === 0) g.vy = JUMP;
    }

    function start() { if (!raf) { last = 0; raf = requestAnimationFrame(loop); } }
    function stop() { cancelAnimationFrame(raf); raf = 0; }

    function loop(now) {
      raf = 0;
      if (!canvas.isConnected || canvas.offsetParent === null) return; // pantalla tancada: no continuem
      var dt = last ? Math.min(3, (now - last) / 16.7) : 1;
      last = now;
      update(dt);
      draw();
      if (g.state === "run") raf = requestAnimationFrame(loop);
    }

    function update(dt) {
      g.t += dt;
      g.speed += ACCEL * dt;
      g.dist += g.speed * dt;
      g.vy += GRAVITY * dt;
      g.y = Math.min(0, g.y + g.vy * dt);
      if (g.y === 0) g.vy = 0;

      g.next -= g.speed * dt;
      if (g.next <= 0) {
        var w = 14 + Math.random() * 34;
        g.fences.push({ x: W + 10, w: w });
        g.next = 150 + Math.random() * 160 + g.speed * 12;
      }
      for (var i = g.fences.length - 1; i >= 0; i--) {
        var f = g.fences[i];
        f.x -= g.speed * dt;
        if (f.x + f.w < -10) g.fences.splice(i, 1);
        // Toca el fil: la caixa de la vaca contra el tram de tanca (amb una mica de marge)
        var cowBottom = GROUND + g.y;
        if (COW_X + 36 > f.x + 3 && COW_X + 4 < f.x + f.w - 2 && cowBottom > GROUND - 26) {
          g.state = "over";
          var score = Math.floor(g.dist / 20);
          if (score > best) { best = score; localStorage.setItem(BEST_KEY, String(best)); }
        }
      }
    }

    function rect(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); }

    function drawCow(y, legs) {
      var x = COW_X, b = GROUND + y;
      var step = g.state === "run" && y === 0 ? Math.floor(g.t / 5) % 2 : 0;
      // potes
      for (var i = 0; i < 4; i++) {
        var lx = x + 4 + i * 7, up = (i % 2 === step) ? 2 : 0;
        rect(lx, b - 7 + up, 3, 7 - up, "#ffffff");
      }
      rect(x, b - 21, 30, 15, "#ffffff");                 // cos
      rect(x + 5, b - 19, 8, 6, "#0f1f0c");               // taques
      rect(x + 18, b - 14, 7, 5, "#0f1f0c");
      rect(x - 3, b - 20, 3, 9, "#ffffff");               // cua
      rect(x + 27, b - 26, 11, 12, "#ffffff");            // cap
      rect(x + 35, b - 19, 6, 6, "#f4a6a0");              // morro
      rect(x + 31, b - 23, 2, 2, "#0f1f0c");              // ull
      rect(x + 28, b - 29, 2, 3, "#f5c518");              // banyes
      rect(x + 35, b - 29, 2, 3, "#f5c518");
      if (legs === "zap") {                               // espurnes
        ctx.strokeStyle = "#f5c518"; ctx.lineWidth = 2; ctx.beginPath();
        ctx.moveTo(x + 10, b - 30); ctx.lineTo(x + 6, b - 36);
        ctx.moveTo(x + 20, b - 31); ctx.lineTo(x + 22, b - 38);
        ctx.moveTo(x + 40, b - 26); ctx.lineTo(x + 46, b - 30);
        ctx.stroke();
      }
    }

    function drawFence(f) {
      var flick = (Math.floor(g.t / 4) % 3) ? "#f5c518" : "#fff3a8";
      rect(f.x, GROUND - 28, 4, 28, "#8a6a3b");
      rect(f.x + f.w - 4, GROUND - 28, 4, 28, "#8a6a3b");
      rect(f.x, GROUND - 25, f.w, 2, flick);
      rect(f.x, GROUND - 14, f.w, 2, flick);
    }

    function text(s, x, y, size, color, align) {
      ctx.fillStyle = color; ctx.font = "800 " + size + "px system-ui, sans-serif"; ctx.textAlign = align || "center";
      ctx.fillText(s, x, y);
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      rect(0, GROUND, W, 1, "rgba(255,255,255,0.3)");
      for (var i = 0; i < g.fences.length; i++) drawFence(g.fences[i]);
      drawCow(g.y, g.state === "over" ? "zap" : "");
      var score = Math.floor(g.dist / 20);
      text(score + " m", W - 6, 16, 12, "#d2e6cb", "right");
      if (best) text("rècord " + best + " m", 6, 16, 12, "#d2e6cb", "left");
      if (g.state === "idle") text("Toca per saltar el pastor", W / 2, 52, 14, "#ffffff");
      if (g.state === "over") {
        text("Bzzz! Has tocat el fil", W / 2, 46, 15, "#f5c518");
        text("Toca per tornar-hi", W / 2, 66, 12, "#ffffff");
      }
    }

    canvas.addEventListener("pointerdown", function (e) { e.preventDefault(); jump(); });
    document.addEventListener("keydown", function (e) {
      if ((e.code === "Space" || e.code === "ArrowUp") && canvas.offsetParent !== null) { e.preventDefault(); jump(); }
    });
    document.addEventListener("visibilitychange", function () { if (document.hidden) stop(); else if (g.state === "run") start(); });

    reset();
    draw();
  };
})();
