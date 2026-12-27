// 注視点の周りを回るカメラと、指・マウスの操作。

const FOV = 0.62;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class Camera {
  constructor() {
    this.yaw = 0.55;
    this.pitch = 0.62;
    this.zoom = 1;
    this.target = [0, 8, 0];
    this.update(1);
  }

  update(aspect) {
    // 縦長の画面でもジオラマの幅が収まる距離を基準にする
    const dist = clamp(400 / Math.min(aspect, 1.15), 350, 860) / this.zoom;
    this.dist = dist;
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const back = [sy * cp, sp, cy * cp];
    this.right = [cy, 0, -sy];
    this.up = [-sy * sp, cp, -cy * sp];
    this.back = back;
    this.eye = this.target.map((t, i) => t + back[i] * dist);
    this.aspect = aspect;
    const f = 1 / Math.tan(FOV / 2), near = dist * 0.05, far = dist + 700;
    const dot = (a) => -(a[0] * this.eye[0] + a[1] * this.eye[1] + a[2] * this.eye[2]);
    const { right: r, up: u } = this, a = f / aspect, c = (far + near) / (near - far), d = (2 * far * near) / (near - far);
    // 画面下の操作部に隠れないよう、全体を少し上へずらす
    const s = (this.shift = aspect < 1 ? 0.2 : 0.14);
    this.matrix = new Float32Array([
      a * r[0], f * u[0] - s * back[0], c * back[0], -back[0],
      a * r[1], f * u[1] - s * back[1], c * back[1], -back[1],
      a * r[2], f * u[2] - s * back[2], c * back[2], -back[2],
      a * dot(r), f * dot(u) - s * dot(back), c * dot(back) + d, -dot(back),
    ]);
  }

  /** ワールド座標 → 画面座標（0〜1）。カメラの後ろなら null */
  project([x, y, z]) {
    const m = this.matrix, w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w <= 0) return null;
    return [
      0.5 + (m[0] * x + m[4] * y + m[8] * z + m[12]) / w / 2,
      0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w / 2,
    ];
  }

  /** 画面座標（0〜1）を通る視線の向き */
  ray(sx, sy) {
    const t = Math.tan(FOV / 2), a = (sx * 2 - 1) * t * this.aspect, b = (1 - sy * 2 - this.shift) * t;
    const v = [0, 1, 2].map((i) => this.right[i] * a + this.up[i] * b - this.back[i]);
    const l = Math.hypot(...v);
    return v.map((c) => c / l);
  }

  orbit(dx, dy) {
    this.yaw -= dx * 0.006;
    this.pitch = clamp(this.pitch + dy * 0.005, 0.12, 1.5);
  }

  pan(dx, dy, height) {
    const k = (2 * this.dist * Math.tan(FOV / 2)) / height;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), tilt = Math.max(0.35, Math.sin(this.pitch));
    this.target[0] = clamp(this.target[0] - this.right[0] * dx * k + (fx * dy * k) / tilt, -128, 128);
    this.target[2] = clamp(this.target[2] - this.right[2] * dx * k + (fz * dy * k) / tilt, -128, 128);
  }

  zoomBy(f) {
    this.zoom = clamp(this.zoom * f, 0.7, 10);
  }
}

/** ドラッグで回転、2本指か右ドラッグで移動、ピンチかホイールで拡大。動かさずに離すと onTap */
export function attachControls(el, camera, { onChange, onTap }) {
  const points = new Map();
  let moved = 0, multi = false, start = 0;
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    if (points.size === 0) { moved = 0; multi = false; start = e.timeStamp; }
    points.set(e.pointerId, [e.clientX, e.clientY]);
    if (points.size > 1) multi = true;
  });
  el.addEventListener('pointermove', (e) => {
    const before = points.get(e.pointerId);
    if (!before) return;
    const now = [e.clientX, e.clientY], dx = now[0] - before[0], dy = now[1] - before[1];
    moved += Math.hypot(dx, dy);
    if (points.size === 1) {
      points.set(e.pointerId, now);
      if (moved < 8) return;
      if (e.buttons & 2 || e.shiftKey) camera.pan(dx, dy, el.clientHeight);
      else camera.orbit(dx, dy);
    } else {
      const other = [...points].find(([id]) => id !== e.pointerId)[1];
      const span = (p) => Math.max(20, Math.hypot(p[0] - other[0], p[1] - other[1]));
      camera.zoomBy(span(now) / span(before));
      camera.pan(dx / 2, dy / 2, el.clientHeight);
      points.set(e.pointerId, now);
    }
    onChange();
  });
  const end = (e) => {
    if (!points.delete(e.pointerId)) return;
    if (e.type === 'pointerup' && points.size === 0 && !multi && moved < 8 && e.timeStamp - start < 600 && e.button === 0) {
      onTap(e.clientX, e.clientY);
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    camera.zoomBy(Math.exp(-e.deltaY * 0.0012));
    onChange();
  }, { passive: false });
}
