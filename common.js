(() => {
  "use strict";

  // 1. Light-theme soft iridescent WebGL silk gradient shader
  function initWebGLSilk() {
    const canvas = document.getElementById("webgl-bg");
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "low-power" });
    if (!gl) return;

    const vs = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
    const fs = `
      precision mediump float;
      uniform vec2 u_res;
      uniform float u_t;
      uniform vec2 u_ptr;
      uniform float u_e;

      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p){
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      float fbm(vec2 p){
        float v = 0.0, a = 0.5;
        for(int i=0;i<3;i++){ v += a * noise(p); p *= 2.02; a *= 0.5; }
        return v;
      }

      void main(){
        vec2 uv = gl_FragCoord.xy / u_res;
        vec2 p = uv * 2.0 - 1.0;
        p.x *= u_res.x / max(u_res.y, 1.0);

        vec2 ptr = (u_ptr * 2.0 - 1.0);
        ptr.x *= u_res.x / max(u_res.y, 1.0);
        float d = length(p - ptr);
        float ripple = exp(-d * 3.0) * u_e;
        p += normalize(p - ptr + 0.0001) * ripple * 0.14;

        float t = u_t * 0.18;
        float q = fbm(p * 1.1 + vec2(t, -t * 0.6));
        float f = fbm(p * 1.4 + q * 1.6 - t * 0.35);

        vec3 paper = vec3(0.965, 0.97, 0.988);
        vec3 blue = vec3(0.84, 0.90, 1.00);
        vec3 violet = vec3(0.91, 0.86, 1.00);
        vec3 cyan = vec3(0.82, 0.96, 0.98);

        vec3 col = mix(paper, blue, smoothstep(0.25, 0.85, f) * 0.7);
        col = mix(col, violet, smoothstep(0.45, 0.95, q) * 0.48);
        col = mix(col, cyan, smoothstep(0.5, 0.98, f * q * 1.6) * 0.55);
        col = mix(col, vec3(0.80, 0.91, 1.0), ripple * 0.45);
        gl_FragColor = vec4(col, 1.0);
      }
    `;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, "u_res");
    const uT = gl.getUniformLocation(prog, "u_t");
    const uPtr = gl.getUniformLocation(prog, "u_ptr");
    const uE = gl.getUniformLocation(prog, "u_e");

    let px = 0.5, py = 0.5, energy = 0;
    const bump = (x, y) => {
      px = x / Math.max(window.innerWidth, 1);
      py = 1 - y / Math.max(window.innerHeight, 1);
      energy = 1;
    };
    window.addEventListener("pointermove", (e) => bump(e.clientX, e.clientY), { passive: true });
    window.addEventListener("touchmove", (e) => {
      if (e.touches[0]) bump(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      canvas.width = Math.max(2, Math.floor(window.innerWidth * dpr * 0.55));
      canvas.height = Math.max(2, Math.floor(window.innerHeight * dpr * 0.55));
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    window.addEventListener("resize", resize);
    resize();

    const loop = (now) => {
      requestAnimationFrame(loop);
      if (document.hidden) return;
      energy *= 0.94;
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uT, now * 0.001);
      gl.uniform2f(uPtr, px, py);
      gl.uniform1f(uE, energy);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    requestAnimationFrame(loop);
  }

  // 2. Live Visitor Counter (starts at 127 and increments on every visit)
  async function initUserCounter() {
    const targets = document.querySelectorAll("[data-user-count]");
    if (!targets.length) return;

    const START_AT = 127;
    const BASE_OFFSET = START_AT - 1;
    const repoSlug = location.pathname.split("/").filter(Boolean)[0] || "root";
    const ns = `${location.hostname || "rickexe-ascii-local"}-${repoSlug}`.replace(/[^a-zA-Z0-9.-]/g, "-");
    const localKey = "rickexe_ascii_visits_v1";
    const endpoint = `https://abacus.jasoncameron.dev/hit/${ns}/rickexe_visits`;

    const setCount = (n) => {
      const formatted = String(Math.max(START_AT, Math.floor(n))).padStart(4, "0");
      targets.forEach((el) => { el.textContent = formatted; });
    };

    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3500);
      const res = await fetch(endpoint, { signal: ctrl.signal, cache: "no-store" });
      clearTimeout(t);
      if (!res.ok) throw new Error("fetch failed");
      const data = await res.json();
      if (typeof data.value === "number") {
        const count = BASE_OFFSET + data.value;
        localStorage.setItem(localKey, String(count));
        setCount(count);
        return;
      }
    } catch {
      // Offline fallback
    }

    const prev = parseInt(localStorage.getItem(localKey) || String(BASE_OFFSET), 10);
    const next = Math.max(START_AT, prev + 1);
    localStorage.setItem(localKey, String(next));
    setCount(next);
  }

  // 3. GSAP Light Page Choreography + Copy Buttons
  function initPageAnimations() {
    if (window.gsap) {
      window.gsap.from(".page-hero, .card, .social-card", {
        y: 18,
        opacity: 0,
        duration: 0.55,
        stagger: 0.06,
        ease: "power3.out",
        clearProps: "transform",
      });
    }

    document.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const text = btn.dataset.copy || "";
        try {
          await navigator.clipboard.writeText(text);
          const old = btn.textContent;
          btn.textContent = "COPIED";
          setTimeout(() => { btn.textContent = old; }, 1400);
        } catch {
          btn.textContent = "FAILED";
        }
      });
    });
  }

  initWebGLSilk();
  initUserCounter();
  initPageAnimations();
})();
