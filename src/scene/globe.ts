import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { areaGrid, GRID, type Target } from '../core/imaging';
import { footprint, WGS84_A, WGS84_B } from '../core/footprint';
import {
  DEG,
  ecefState,
  gmst,
  periodMinutes,
  stationFrame,
  sunDirection,
  temeState,
  type SatRec,
  type Station,
  type Vec3,
} from '../core/orbit';
import type { Frame } from '../worker/propagator';
import { createEarth, createStars, UNIT } from './earth';

const toScene = (v: Vec3, out = new THREE.Vector3()) => out.set(v.x / UNIT, v.z / UNIT, -v.y / UNIT);
const MU = 398600.4418 / UNIT ** 3;
const SEG = 128;
const ORBIT_N = 256;

export interface Layers {
  orbit: boolean;
  track: boolean;
  footprint: boolean;
}

export class Globe {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(42, 1, 0.05, 2000);
  readonly controls: OrbitControls;
  layers: Layers = { orbit: true, track: true, footprint: true };
  follow = false;
  /** Hangi panel açık: gece listesinde ve planda görüş alanı, GNSS'te seçili uydunun hiçbir çizimi gösterilmez. */
  view: 'sat' | 'night' | 'plan' | 'gnss' = 'sat';

  private scene = new THREE.Scene();
  /** TEME'de sabit nesneler; GMST kadar döndürülür. */
  private inertial = new THREE.Group();
  private earth: ReturnType<typeof createEarth>;
  private points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private frame: Frame | null = null;
  private marker: THREE.Points;
  private orbit = line(ORBIT_N + 1, '#ffffff', 0.75, true);
  /** Seçili uyduya yaklaşan ikinci uydu */
  private other: { rec: SatRec; label: HTMLElement } | null = null;
  private otherDot: THREE.Points;
  private otherOrbit = line(ORBIT_N + 1, '#e76624', 0.8);
  private otherT = NaN;
  private track = line(ORBIT_N + 1, '#e8c468', 0.75, true);
  private rim = line(SEG + 1, '#9dc8f7', 0.9);
  private link = line(2, '#ffffff', 0.9);
  private cone: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private stationDots: THREE.Points;
  private plan = new THREE.Group();
  private gnss = new THREE.Group();
  private gnssRays = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.6, depthWrite: false }));
  private gnssDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, vertexColors: true, depthWrite: false }));
  private gnssOrigin = dots('#ffffff', 11, false);
  private area = line(4 * (GRID - 1) + 1, '#ffffff', 1);
  private target = dots('#ffffff', 9, false);
  private swath: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private edges = [line(0, '#e76624', 1), line(0, '#e76624', 1)];
  private labels: HTMLElement;
  private satLabel: HTMLElement;
  private stations: { s: Station; p: THREE.Vector3; el: HTMLElement }[] = [];
  private stationId = '';
  private rec: SatRec | null = null;
  private orbitT = NaN;
  private lastDir: THREE.Vector3 | null = null;

  constructor(private canvas: HTMLCanvasElement, overlay: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor('#05070b');
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enablePan: false, enableDamping: true, dampingFactor: 0.08, minDistance: 7.2, maxDistance: 160, rotateSpeed: 0.5 });

    this.earth = createEarth(this.renderer.capabilities.getMaxAnisotropy());
    this.points = createSatPoints(this.renderer.getPixelRatio());
    this.marker = dots('#ffffff', 11 * this.renderer.getPixelRatio(), true);
    this.otherDot = dots('#e76624', 11 * this.renderer.getPixelRatio(), true);
    this.stationDots = dots('#ffffff', 8 * this.renderer.getPixelRatio(), false);
    this.cone = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ color: '#6aabf1', transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.cone.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array((SEG + 1) * 3), 3));
    this.cone.geometry.setIndex(Array.from({ length: SEG }, (_, i) => [0, i + 1, ((i + 1) % SEG) + 1]).flat());
    this.cone.frustumCulled = false;

    this.swath = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ color: '#e76624', transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.swath.frustumCulled = false;
    this.plan.add(this.swath, ...this.edges, this.area, this.target);
    this.plan.visible = false;
    this.gnssRays.frustumCulled = this.gnssDots.frustumCulled = false;
    this.gnssDots.material.size *= this.renderer.getPixelRatio();
    // Kare yerine yuvarlak nokta
    this.gnssDots.material.onBeforeCompile = (m) => {
      m.fragmentShader = m.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n  if (length(gl_PointCoord - 0.5) > 0.5) discard;');
    };
    this.gnss.add(this.gnssRays, this.gnssDots, this.gnssOrigin);
    this.scene.add(this.plan, this.gnss);

    this.inertial.add(createStars(), this.points, this.orbit, this.otherOrbit);
    this.scene.add(this.earth.earth, this.earth.air, this.inertial, this.track, this.rim, this.cone, this.link, this.stationDots, this.otherDot, this.marker);

    this.labels = overlay;
    this.satLabel = document.createElement('div');
    this.satLabel.className = 'label sat';
    overlay.append(this.satLabel);
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
    this.lookAtPoint(30, 32, 26);
  }

  lookAtPoint(lat: number, lon: number, dist = this.camera.position.length()) {
    const f = stationFrame({ lat, lon, alt: 0 });
    this.camera.position.copy(toScene(f.up)).setLength(dist);
    this.controls.update();
    this.camera.updateMatrixWorld();
    this.lastDir = null;
  }

  /** Kameranın altındaki nokta ve Dünya'nın merkezine uzaklığı; lookAtPoint ile geri kurulur. */
  get viewpoint(): { lat: number; lon: number; dist: number } {
    const { x, y, z } = this.camera.position;
    const dist = Math.hypot(x, y, z);
    return { lat: Math.asin(y / dist) / DEG, lon: Math.atan2(-z, x) / DEG, dist };
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement!;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Yan panellerin kapattığı alanı hesaba katıp Dünya'yı boş alanda ortalar. */
  setInsets(left: number, right: number, bottom: number) {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement!;
    this.camera.setViewOffset(w, h, (right - left) / 2, bottom / 2, w, h);
  }

  setColors(colors: Float32Array, sizes: Float32Array) {
    const g = this.points.geometry;
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
    g.setDrawRange(0, 0); // yeni sıraya ait konumlar gelene kadar çizme
    this.frame = null;
  }

  setFrame(f: Frame) {
    const g = this.points.geometry;
    const old = g.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (old && old.array.length === f.pos.length) {
      old.array.set(f.pos);
      old.needsUpdate = true;
      const v = g.getAttribute('vel') as THREE.BufferAttribute;
      v.array.set(f.vel);
      v.needsUpdate = true;
    } else {
      g.setAttribute('position', new THREE.BufferAttribute(f.pos, 3).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('vel', new THREE.BufferAttribute(f.vel, 3).setUsage(THREE.DynamicDrawUsage));
    }
    g.setDrawRange(0, f.pos.length / 3);
    this.frame = f;
  }

  setStations(list: Station[], current: string) {
    for (const s of this.stations) s.el.remove();
    this.stationId = current;
    this.stations = list.map((s) => {
      const el = document.createElement('div');
      el.className = `label station${s.id === current ? ' current' : ''}`;
      el.textContent = s.name;
      this.labels.append(el);
      return { s, p: toScene(stationFrame(s).p).multiplyScalar(1.0015), el };
    });
    this.stationDots.geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.stations.flatMap((s) => s.p.toArray()), 3));
  }

  setArea(a: Target) {
    this.area.visible = a.sizeKm > 0;
    this.target.visible = !a.sizeKm;
    const at = (p: { lat: number; lon: number }) => toScene(stationFrame({ ...p, alt: 0 }).p).multiplyScalar(1.004);
    setPoint(this.target, at(a));
    if (!a.sizeKm) return;
    const g = areaGrid(a);
    const m = GRID - 1;
    const ring: number[] = [];
    for (let i = 0; i < m; i++) ring.push(i);
    for (let i = 0; i < m; i++) ring.push(i * GRID + m);
    for (let i = m; i > 0; i--) ring.push(m * GRID + i);
    for (let i = m; i >= 0; i--) ring.push(i * GRID);
    const pos = this.area.geometry.getAttribute('position') as THREE.BufferAttribute;
    ring.forEach((k, i) => pos.setXYZ(i, ...at(g[k]!).toArray()));
    pos.needsUpdate = true;
  }

  /** Alıcı ve GNSS uyduları (ECEF, km); görünenlere ışın çizilir. */
  setGnss(origin: { lat: number; lon: number }, sats: { p: Vec3; color: string; visible: boolean }[]) {
    const o = toScene(stationFrame({ ...origin, alt: 0 }).p).multiplyScalar(1.003);
    setPoint(this.gnssOrigin, o);
    const [rays, rayColors, pos, colors]: number[][] = [[], [], [], []];
    const c = new THREE.Color();
    for (const s of sats) {
      const p = toScene(s.p).toArray();
      c.set(s.visible ? s.color : '#5b616d');
      pos!.push(...p);
      colors!.push(c.r, c.g, c.b);
      if (!s.visible) continue;
      rays!.push(...o.toArray(), ...p);
      rayColors!.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    const put = (g: THREE.BufferGeometry, k: string, v: number[]) => {
      const old = g.getAttribute(k) as THREE.BufferAttribute | undefined;
      if (old?.array.length === v.length) {
        (old.array as Float32Array).set(v);
        old.needsUpdate = true;
      } else {
        // Boyutu değişen tampon GPU'da yeniden kurulmalı
        g.dispose();
        g.setAttribute(k, new THREE.Float32BufferAttribute(v, 3));
      }
    };
    put(this.gnssRays.geometry, 'position', rays!);
    put(this.gnssRays.geometry, 'color', rayColors!);
    put(this.gnssDots.geometry, 'position', pos!);
    put(this.gnssDots.geometry, 'color', colors!);
  }

  /** Görüntülenen şeridin sol ve sağ kenarı (ECEF, km); null şeridi kaldırır. */
  setSwath(edges: [Vec3, Vec3][] | null) {
    const show = !!edges && edges.length > 1;
    this.swath.visible = this.edges[0]!.visible = this.edges[1]!.visible = show;
    if (!show) return;
    const p = edges!.map((e) => e.map((v) => toScene(v).multiplyScalar(1.003).toArray()));
    this.swath.geometry.setAttribute('position', new THREE.Float32BufferAttribute(p.flat(2), 3));
    this.swath.geometry.setIndex(p.slice(1).flatMap((_, i) => [2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2]));
    this.edges.forEach((l, k) => l.geometry.setAttribute('position', new THREE.Float32BufferAttribute(p.flatMap((e) => e[k]!), 3)));
  }

  /** Ayrıntılı Dünya görsellerini indirir; açılışta uydu verisiyle yarışmasın diye ayrı. */
  loadDetail() {
    return this.earth.detail();
  }

  /** Yaklaşan ikinci uydu; yörüngesiyle birlikte turuncu çizilir. null kaldırır. */
  setOther(rec: SatRec | null, name = '') {
    this.other?.label.remove();
    this.other = null;
    this.otherT = NaN;
    if (!rec) return;
    const label = document.createElement('div');
    label.className = 'label sat other';
    label.textContent = name;
    this.labels.append(label);
    this.other = { rec, label };
  }

  select(rec: SatRec | null, name: string) {
    this.rec = rec;
    this.orbitT = NaN;
    this.lastDir = null;
    this.satLabel.textContent = name;
  }

  render(t: number, minEl: number) {
    this.inertial.rotation.y = -gmst(t);
    toScene(sunDirection(t), this.earth.uniforms.uSun.value).normalize();
    if (this.frame) this.points.material.uniforms.uDt!.value = clampDt((t - this.frame.t) / 1000);

    const sat = this.rec ? ecefState(this.rec, t) : null;
    const on = !!sat && this.view !== 'gnss';
    this.marker.visible = on;
    this.orbit.visible = on && this.layers.orbit;
    this.track.visible = on && this.layers.track;
    const foot = this.layers.footprint && this.view === 'sat';
    this.plan.visible = this.view === 'plan';
    this.gnss.visible = this.view === 'gnss';
    this.rim.visible = this.cone.visible = on && foot;
    this.earth.uniforms.uFoot.value = on && foot ? 1 : 0;
    this.link.visible = false;

    let satPos: THREE.Vector3 | null = null;
    if (sat && on && this.rec) {
      satPos = toScene(sat.r);
      setPoint(this.marker, satPos);
      if (foot) {
        this.earth.uniforms.uSat.value.copy(satPos);
        this.earth.uniforms.uSinMinEl.value = Math.sin(minEl * DEG);
        const ring = footprint(sat.r, minEl, SEG);
        const rp = this.rim.geometry.getAttribute('position') as THREE.BufferAttribute;
        const cp = this.cone.geometry.getAttribute('position') as THREE.BufferAttribute;
        cp.setXYZ(0, satPos.x, satPos.y, satPos.z);
        const v = new THREE.Vector3();
        for (let i = 0; i <= SEG; i++) {
          toScene(ring[i % SEG]!, v).multiplyScalar(1.0012);
          rp.setXYZ(i, v.x, v.y, v.z);
          if (i < SEG) cp.setXYZ(i + 1, v.x, v.y, v.z);
        }
        rp.needsUpdate = cp.needsUpdate = true;
      }
      this.updatePaths(t);
      const st = this.stations.find((s) => s.s.id === this.stationId);
      if (st && this.view === 'sat') {
        const f = stationFrame(st.s);
        const d = { x: sat.r.x - f.p.x, y: sat.r.y - f.p.y, z: sat.r.z - f.p.z };
        const sinEl = (d.x * f.up.x + d.y * f.up.y + d.z * f.up.z) / Math.hypot(d.x, d.y, d.z);
        if (sinEl >= Math.sin(minEl * DEG)) {
          const lp = this.link.geometry.getAttribute('position') as THREE.BufferAttribute;
          lp.setXYZ(0, st.p.x, st.p.y, st.p.z);
          lp.setXYZ(1, satPos.x, satPos.y, satPos.z);
          lp.needsUpdate = true;
          this.link.visible = true;
        }
      }
      if (this.follow) {
        const dir = satPos.clone().normalize();
        if (this.lastDir) this.camera.position.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(this.lastDir, dir));
        this.lastDir = dir;
      } else this.lastDir = null;
    }

    const otherPos = this.updateOther(t, on && this.view === 'sat');

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    // Önce seçili istasyon yerleşir; ona ya da öncekilere binen etiket gizlenir.
    this.placed.length = 0;
    this.placeLabel(this.satLabel, satPos);
    // İki uydu en yakın anda üst üste düşer; ikincinin adı bir satır aşağı yazılır
    if (this.other) this.placeLabel(this.other.label, otherPos, false, 18);
    for (const s of this.stations) if (s.s.id === this.stationId) this.placeLabel(s.el, s.p);
    for (const s of this.stations) if (s.s.id !== this.stationId) this.placeLabel(s.el, s.p, true);
  }

  private updateOther(t: number, show: boolean): THREE.Vector3 | null {
    const rec = this.other?.rec;
    const s = show && rec ? ecefState(rec, t) : null;
    this.otherDot.visible = this.otherOrbit.visible = !!s;
    if (!s || !rec) return null;
    const pos = toScene(s.r);
    setPoint(this.otherDot, pos);
    const P = periodMinutes(rec) * 60_000;
    if (!(Math.abs(t - this.otherT) < P / 100)) {
      this.otherT = t;
      const a = this.otherOrbit.geometry.getAttribute('position') as THREE.BufferAttribute;
      const v = new THREE.Vector3();
      for (let i = 0; i <= ORBIT_N; i++) {
        const o = temeState(rec, t + (i / ORBIT_N - 0.5) * P);
        if (o) toScene(o.r, v);
        a.setXYZ(i, v.x, v.y, v.z);
      }
      a.needsUpdate = true;
    }
    return pos;
  }

  private updatePaths(t: number) {
    const rec = this.rec!;
    const P = periodMinutes(rec) * 60_000;
    if (Math.abs(t - this.orbitT) < P / 100) return;
    this.orbitT = t;
    const op = this.orbit.geometry.getAttribute('position') as THREE.BufferAttribute;
    const tp = this.track.geometry.getAttribute('position') as THREE.BufferAttribute;
    const oc = this.orbit.geometry.getAttribute('color') as THREE.BufferAttribute;
    const tc = this.track.geometry.getAttribute('color') as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i <= ORBIT_N; i++) {
      const u = i / ORBIT_N - 0.5;
      const o = temeState(rec, t + u * P);
      if (o) toScene(o.r, v);
      op.setXYZ(i, v.x, v.y, v.z);
      const k = u < 0 ? 0.35 : 1; // geçmiş soluk, gelecek parlak
      oc.setXYZ(i, k, k, k);
      // Yer izi: çeyrek periyot geri, bir periyot ileri
      const w = (i / ORBIT_N) * 1.25 - 0.25;
      const g = ecefState(rec, t + w * P);
      if (g) {
        const r = Math.hypot(g.r.x, g.r.y, g.r.z);
        const c = Math.hypot(g.r.x, g.r.y) / r;
        const R = 1 / Math.sqrt((c / WGS84_A) ** 2 + (g.r.z / r / WGS84_B) ** 2);
        toScene(g.r, v).setLength((R / UNIT) * 1.002);
      }
      tp.setXYZ(i, v.x, v.y, v.z);
      const q = w < 0 ? 0.35 : 1;
      tc.setXYZ(i, q, q, q);
    }
    op.needsUpdate = tp.needsUpdate = oc.needsUpdate = tc.needsUpdate = true;
  }

  private placed: [number, number, number][] = [];

  private placeLabel(el: HTMLElement, p: THREE.Vector3 | null, yields = false, down = 0) {
    const show = !!p && !this.hidden(p);
    el.style.display = show ? '' : 'none';
    if (!show || !p) return;
    const v = p.clone().project(this.camera);
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const [x, y, len] = [((v.x + 1) / 2) * w + 10, ((1 - v.y) / 2) * h - 9 + down, el.textContent!.length * 7.5];
    if (yields && this.placed.some(([px, py, pl]) => Math.abs(py - y) < 16 && x < px + pl && px < x + len)) {
      el.style.display = 'none';
      return;
    }
    this.placed.push([x, y, len]);
    el.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** Nokta Dünya'nın arkasında mı? */
  private hidden(p: THREE.Vector3): boolean {
    const c = this.camera.position;
    const d = p.clone().sub(c);
    const len = d.length();
    d.divideScalar(len);
    const b = c.dot(d);
    const disc = b * b - (c.lengthSq() - 6.355 ** 2);
    return disc > 0 && -b - Math.sqrt(disc) < len - 0.02 && -b > 0;
  }

  /** Ekran noktasına en yakın görünür uydunun sırası; yoksa -1. */
  pick(clientX: number, clientY: number, radius = 12): number {
    if (!this.frame) return -1;
    const rect = this.canvas.getBoundingClientRect();
    const [mx, my] = [clientX - rect.left, clientY - rect.top];
    const { pos, vel } = this.frame;
    const dt = this.points.material.uniforms.uDt!.value as number;
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).multiply(this.inertial.matrixWorld);
    const e = m.elements;
    const hits: [number, number][] = [];
    for (let i = 0; i < pos.length; i += 3) {
      const [px, py, pz] = [pos[i]!, pos[i + 1]!, pos[i + 2]!];
      const r2 = px * px + py * py + pz * pz;
      if (!r2) continue;
      const k = 1 - (0.5 * MU * dt * dt) / (r2 * Math.sqrt(r2));
      const x = px * k + vel[i]! * dt;
      const y = py * k + vel[i + 1]! * dt;
      const z = pz * k + vel[i + 2]! * dt;
      const w = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
      if (w <= 0) continue;
      const sx = (((e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / w + 1) / 2) * rect.width;
      const sy = ((1 - (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / w) / 2) * rect.height;
      const d = Math.hypot(sx - mx, sy - my);
      if (d < radius) hits.push([d, i / 3]);
    }
    hits.sort((a, b) => a[0] - b[0]);
    for (const [, i] of hits) if (!this.hidden(this.satPosition(i))) return i;
    return -1;
  }

  private satPosition(i: number): THREE.Vector3 {
    const { pos, vel } = this.frame!;
    const dt = this.points.material.uniforms.uDt!.value as number;
    const p = new THREE.Vector3().fromArray(pos, i * 3);
    const a = -MU / p.length() ** 3;
    return p.multiplyScalar(1 + 0.5 * a * dt * dt).addScaledVector(new THREE.Vector3().fromArray(vel, i * 3), dt).applyMatrix4(this.inertial.matrixWorld);
  }

  /** Ekran noktasının altındaki jeodezik enlem/boylam. */
  pickGround(clientX: number, clientY: number): { lat: number; lon: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    // Elipsoidi birim küreye çevirip kesiştir
    const k = new THREE.Vector3(UNIT / WGS84_A, UNIT / WGS84_B, UNIT / WGS84_A);
    const o = ray.ray.origin.clone().multiply(k);
    const d = ray.ray.direction.clone().multiply(k);
    const [a, b, c] = [d.dot(d), o.dot(d), o.dot(o) - 1];
    const disc = b * b - a * c;
    if (disc < 0) return null;
    const p = o.addScaledVector(d, (-b - Math.sqrt(disc)) / a).divide(k);
    const lat = Math.atan2(p.y * WGS84_A ** 2, Math.hypot(p.x, p.z) * WGS84_B ** 2) / DEG;
    return { lat, lon: Math.atan2(-p.z, p.x) / DEG };
  }
}

/** Zaman atlandığında yeni kare gelene kadar uydular uzaya savrulmasın. */
const clampDt = (s: number) => Math.max(-180, Math.min(180, s));

function line(n: number, color: string, opacity: number, vertexColors = false): THREE.Line {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  if (vertexColors) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, vertexColors, depthWrite: false }));
  l.frustumCulled = false;
  return l;
}

function setPoint(p: THREE.Points, v: THREE.Vector3) {
  const a = p.geometry.getAttribute('position') as THREE.BufferAttribute;
  a.setXYZ(0, v.x, v.y, v.z);
  a.needsUpdate = true;
}

function dots(color: string, size: number, ring: boolean): THREE.Points {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
  const p = new THREE.Points(
    g,
    new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(color) }, uSize: { value: size } },
      transparent: true,
      depthWrite: false,
      vertexShader: `uniform float uSize; void main() { gl_PointSize = uSize; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uColor;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float a = 1.0 - smoothstep(0.82, 1.0, r);
          ${ring ? '' : 'float core = 1.0 - smoothstep(0.45, 0.6, r); if (r > 0.6) a *= 0.35; a = max(a, core);'}
          gl_FragColor = vec4(uColor, a);
          #include <colorspace_fragment>
        }`,
    }),
  );
  p.frustumCulled = false;
  return p;
}

function createSatPoints(pixelRatio: number) {
  const p = new THREE.Points(
    new THREE.BufferGeometry(),
    new THREE.ShaderMaterial({
      uniforms: { uDt: { value: 0 }, uPx: { value: pixelRatio } },
      transparent: true,
      depthWrite: false,
      // Worker saniyede birkaç kare üretir; aradaki konum iki cisim ivmesiyle GPU'da ilerletilir.
      vertexShader: /* glsl */ `
        attribute vec3 vel; attribute vec3 color; attribute float size;
        uniform float uDt, uPx; varying vec3 vColor;
        void main() {
          vColor = color;
          float r2 = dot(position, position);
          if (r2 == 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
          vec3 acc = -${MU.toExponential(8)} * position / (r2 * sqrt(r2));
          vec4 mv = modelViewMatrix * vec4(position + vel * uDt + 0.5 * acc * uDt * uDt, 1.0);
          gl_PointSize = uPx * size * clamp(18.0 / -mv.z, 0.6, 1.8);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(vColor, 1.0 - smoothstep(0.7, 1.0, r));
          #include <colorspace_fragment>
        }`,
    }),
  );
  p.frustumCulled = false;
  return p;
}
