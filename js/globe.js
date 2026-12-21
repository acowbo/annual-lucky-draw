/* ================= 3D 名字星球（Three.js 本地版） =================
   滚动阶段：名字精灵环绕发光球体旋转，当前候选随机高亮。
   揭晓阶段：由 app.js 隐藏星球、切回 2D 大卡片，保证可读性。
   任何 WebGL / 加载失败都会静默回退，不影响抽奖主流程。
*/
(function (global) {
  'use strict';

  const G = {
    available: false,
    mounted: false,
    enabled: false,
    renderer: null,
    scene: null,
    camera: null,
    root: null,
    orbit: null,       // 名字球组
    core: null,
    stars: null,
    sprites: [],       // { id, sprite, mat, tex, baseScale }
    spinning: false,
    raf: null,
    highlight: new Set(),
    t: 0,
  };

  function ok() {
    if (!global.THREE) return false;
    try {
      const c = document.createElement('canvas');
      return !!(c.getContext('webgl') || c.getContext('experimental-webgl'));
    } catch (e) { return false; }
  }

  function labelTexture(person) {
    const size = 256, h = 72;
    const cv = document.createElement('canvas');
    cv.width = size; cv.height = h;
    const ctx = cv.getContext('2d');
    // 圆角底
    ctx.clearRect(0, 0, size, h);
    const r = 18;
    ctx.beginPath();
    ctx.moveTo(r, 4); ctx.lineTo(size - r, 4); ctx.quadraticCurveTo(size - 4, 4, size - 4, r);
    ctx.lineTo(size - 4, h - r); ctx.quadraticCurveTo(size - 4, h - 4, size - r, h - 4);
    ctx.lineTo(r, h - 4); ctx.quadraticCurveTo(4, h - 4, 4, h - r);
    ctx.lineTo(4, r); ctx.quadraticCurveTo(4, 4, r, 4); ctx.closePath();
    ctx.fillStyle = 'rgba(16,10,34,0.82)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(245,184,41,0.85)';
    ctx.lineWidth = 3;
    ctx.stroke();
    // 名字
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 40px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(person.name), size / 2, h / 2 + 1, size - 24);
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    return tex;
  }

  function fibonacciPos(i, n, radius) {
    const phi = Math.PI * (3 - Math.sqrt(5));
    const y = n <= 1 ? 0 : 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const th = phi * i;
    return new THREE.Vector3(Math.cos(th) * r * radius, y * radius, Math.sin(th) * r * radius);
  }

  function clearOrbit() {
    G.sprites.forEach(s => {
      G.orbit.remove(s.sprite);
      s.mat.dispose();
      s.tex.dispose();
    });
    G.sprites = [];
  }

  function buildOrbit(people) {
    clearOrbit();
    const n = people.length;
    const radius = n > 60 ? 5.4 : 4.4;
    people.forEach((p, i) => {
      const tex = labelTexture(p);
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
      const sprite = new THREE.Sprite(mat);
      sprite.position.copy(fibonacciPos(i, n, radius));
      const base = n > 60 ? 1.9 : 2.3;
      sprite.scale.set(base, base * 0.28, 1);
      sprite.renderOrder = 3;
      G.orbit.add(sprite);
      G.sprites.push({ id: p.id, sprite, mat, base });
    });
  }

  function buildStars() {
    const geo = new THREE.BufferGeometry();
    const arr = [];
    for (let i = 0; i < 420; i++) {
      const r = 26 + Math.random() * 34;
      const a = Math.random() * Math.PI * 2;
      const b = Math.acos(2 * Math.random() - 1);
      arr.push(r * Math.sin(b) * Math.cos(a), r * Math.cos(b), r * Math.sin(b) * Math.sin(a));
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    const mat = new THREE.PointsMaterial({ color: 0xffd97a, size: 0.16, transparent: true, opacity: 0.75, depthWrite: false });
    G.stars = new THREE.Points(geo, mat);
    G.scene.add(G.stars);
  }

  function mount(container) {
    if (!ok() || G.mounted) return G.available;
    try {
      G.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      G.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      G.renderer.setClearColor(0x000000, 0);
      container.appendChild(G.renderer.domElement);
      Object.assign(G.renderer.domElement.style, {
        width: '100%', height: '100%', display: 'block',
      });

      G.scene = new THREE.Scene();
      G.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 200);
      G.camera.position.set(0, 0, 15);

      G.orbit = new THREE.Group();
      G.scene.add(G.orbit);

      // 中心星球：内核 + 线框 + 外发光
      const inner = new THREE.Mesh(
        new THREE.SphereGeometry(2.35, 40, 40),
        new THREE.MeshBasicMaterial({ color: 0x241139 })
      );
      G.orbit.add(inner);
      G.core = new THREE.Mesh(
        new THREE.IcosahedronGeometry(2.55, 2),
        new THREE.MeshBasicMaterial({ color: 0xf5b829, wireframe: true, transparent: true, opacity: 0.42 })
      );
      G.orbit.add(G.core);
      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(2.95, 32, 32),
        new THREE.MeshBasicMaterial({ color: 0xf5b829, transparent: true, opacity: 0.07, side: THREE.BackSide, depthWrite: false })
      );
      G.orbit.add(halo);

      buildStars();
      G.root = container;
      G.mounted = true;
      G.available = true;

      resize();
      window.addEventListener('resize', resize);
      animate();
    } catch (e) {
      G.available = false;
      if (G.renderer && G.renderer.domElement && G.renderer.domElement.parentNode) {
        G.renderer.domElement.parentNode.removeChild(G.renderer.domElement);
      }
    }
    return G.available;
  }

  function resize() {
    if (!G.mounted || !G.root) return;
    const w = G.root.clientWidth || 800;
    const h = G.root.clientHeight || 480;
    G.camera.aspect = w / h;
    G.camera.updateProjectionMatrix();
    G.renderer.setSize(w, h, false);
  }

  function animate() {
    G.raf = requestAnimationFrame(animate);
    if (!G.mounted) return;
    G.t += 0.016;

    if (G.spinning) {
      G.orbit.rotation.y += 0.006;
      G.orbit.rotation.x = Math.sin(G.t * 0.35) * 0.16;
    } else {
      G.orbit.rotation.y += 0.0012;
    }
    G.core.rotation.y -= 0.004;
    G.core.rotation.z += 0.002;
    if (G.stars) G.stars.rotation.y += 0.0004;

    G.sprites.forEach((s, i) => {
      const on = G.highlight.has(s.id);
      const pulse = on ? 1.35 + Math.sin(G.t * 11 + i) * 0.12 : 1;
      const target = s.base * pulse;
      const cur = s.sprite.scale.x;
      const next = cur + (target - cur) * 0.22;
      s.sprite.scale.set(next, next * 0.28, 1);
      s.mat.opacity = on ? 1 : 0.82;
    });

    G.renderer.render(G.scene, G.camera);
  }

  /* ---------- 对外 API ---------- */
  global.LuckyGlobe = {
    init(container) { return mount(container); },
    isAvailable() { return G.available; },
    setEnabled(v) { G.enabled = !!v; if (!v) this.hide(); },
    show() {
      if (!G.available || !G.enabled) return;
      G.root.style.visibility = 'visible';
      G.root.style.opacity = '1';
      resize();
    },
    hide() {
      if (!G.available || !G.root) return;
      G.root.style.opacity = '0';
      G.root.style.visibility = 'hidden';
      G.spinning = false;
    },
    setPeople(people) {
      if (!G.available) return;
      buildOrbit(people);
      G.highlight.clear();
      G.orbit.rotation.set(0, 0, 0);
    },
    highlight(ids) {
      if (!G.available) return;
      G.highlight = new Set(ids);
    },
    spin(on) {
      if (!G.available) return;
      G.spinning = !!on;
      if (!on) G.highlight.clear();
    },
  };
})(window);
