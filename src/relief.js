// 高さのデータを、斜め上から見た立体として描く（WebGL2）。色は呼び出す側が頂点ごとに決める。
// ドラッグで回し、ホイールやピンチで寄る。触れた位置のマスも調べられる。

const VERTEX = `#version 300 es
layout(location=0) in vec2 cell; layout(location=1) in float height; layout(location=2) in vec3 color; layout(location=3) in vec3 normal;
uniform mat4 view; uniform vec3 scale; uniform vec3 middle;
out vec3 tint; out vec3 face;
void main() {
  tint = color; face = normal;
  gl_Position = view * vec4((vec3(cell, height) - middle) * scale, 1.0);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec3 tint; in vec3 face; out vec4 color;
void main() {
  vec3 n = normalize(face);
  float sun = max(0.0, dot(n, normalize(vec3(0.55, -0.3, 0.75)))), sky = 0.5 + 0.5 * n.z;
  color = vec4(tint * (0.42 * sky + 0.85 * sun), 1.0);
}`;

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const times = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };

export class Relief {
  /** @param {HTMLCanvasElement} canvas @param {(x:number, y:number)=>void} [touch] 触れたマスを知らせる */
  constructor(canvas, touch) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext('webgl2', { antialias: true }));
    if (!gl) return;
    const program = (this.program = gl.createProgram());
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    this.at = Object.fromEntries(['view', 'scale', 'middle'].map((k) => [k, gl.getUniformLocation(program, k)]));
    this.angle = { turn: -0.6, tilt: 0.7, zoom: 1 };
    const fingers = new Map();
    let moved = 0, gap = 0;
    canvas.style.touchAction = 'pan-y pinch-zoom';
    canvas.addEventListener('pointerdown', (e) => { fingers.set(e.pointerId, [e.clientX, e.clientY]); moved = gap = 0; if (e.pointerType === 'mouse') canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => {
      const old = fingers.get(e.pointerId);
      if (!old) { if (e.pointerType === 'mouse') this.pick(e, touch); return; }
      const dx = e.clientX - old[0], dy = e.clientY - old[1];
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      moved += Math.abs(dx) + Math.abs(dy);
      this.angle.turn += dx * 0.008;
      if (e.pointerType === 'mouse') this.angle.tilt = Math.min(1.5, Math.max(0.15, this.angle.tilt + dy * 0.006));
      this.draw();
    });
    for (const name of ['pointerup', 'pointercancel']) canvas.addEventListener(name, (e) => { fingers.delete(e.pointerId); if (name === 'pointerup' && moved < 6) this.pick(e, touch); });
    canvas.addEventListener('wheel', (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.01)); }, { passive: false });
    canvas.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[e.key];
      if (!step) return;
      e.preventDefault();
      this.angle.turn += step[0]; this.angle.tilt = Math.min(1.5, Math.max(0.15, this.angle.tilt + step[1]));
      this.draw();
    });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  zoom(by) { this.angle.zoom = Math.min(2, Math.max(0.35, this.angle.zoom * by)); this.draw(); }

  /** 頂点の並びを作る。まわりに縁の壁を付けて、切り出した土地の塊に見せる */
  shape(nx, ny) {
    const { gl } = this, cells = [], faces = [];
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) cells.push(x + 0.5, y + 0.5);
    for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) { const i = y * nx + x; faces.push(i, i + 1, i + nx, i + 1, i + nx + 1, i + nx); }
    const rim = [];
    for (let x = 0; x < nx; x++) rim.push([x, 0, 0, -1]);
    for (let y = 0; y < ny; y++) rim.push([nx - 1, y, 1, 0]);
    for (let x = nx - 1; x >= 0; x--) rim.push([x, ny - 1, 0, 1]);
    for (let y = ny - 1; y >= 0; y--) rim.push([0, y, -1, 0]);
    const from = nx * ny;
    rim.forEach(([x, y], k) => {
      cells.push(x + 0.5, y + 0.5, x + 0.5, y + 0.5);
      if (k < rim.length - 1) { const a = from + k * 2; faces.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    });
    this.rim = rim; this.nx = nx; this.ny = ny; this.count = faces.length;
    const n = cells.length / 2;
    this.high = new Float32Array(n); this.paint = new Uint8Array(n * 3); this.normal = new Float32Array(n * 3);
    this.vao ??= gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.buffers ??= Array.from({ length: 5 }, () => gl.createBuffer());
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers[4]); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(faces), gl.STATIC_DRAW);
    [[2, gl.FLOAT, false], [1, gl.FLOAT, false], [3, gl.UNSIGNED_BYTE, true], [3, gl.FLOAT, false]].forEach(([size, type, norm], k) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[k]);
      if (k === 0) gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cells), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, size, type, norm, 0, 0);
    });
  }

  /**
   * @param {{nx:number, ny:number, dx:number, height:Float32Array}} land 高さ（m）
   * @param {(i:number)=>number[]} color マスの色（0〜255）
   * @param {{tall?:number, low?:number, middle?:number, side?:number[]}} [o] tall は高さの引き伸ばし、low は塊の底の高さ、middle は視点を合わせる高さ
   */
  show({ nx, ny, dx, height }, color, { tall = 1, low = 0, middle = low, side = [92, 80, 66] } = {}) {
    const { gl } = this;
    if (!gl) return;
    if (nx !== this.nx || ny !== this.ny) this.shape(nx, ny);
    const { high, paint, normal, rim } = this, k = tall / dx;
    this.land = height;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = y * nx + x, xa = Math.max(0, x - 1), xb = Math.min(nx - 1, x + 1), ya = Math.max(0, y - 1), yb = Math.min(ny - 1, y + 1);
        high[i] = height[i];
        normal[i * 3] = (-(height[y * nx + xb] - height[y * nx + xa]) * k) / (xb - xa);
        normal[i * 3 + 1] = (-(height[yb * nx + x] - height[ya * nx + x]) * k) / (yb - ya);
        normal[i * 3 + 2] = 1;
        const c = color(i);
        paint[i * 3] = c[0]; paint[i * 3 + 1] = c[1]; paint[i * 3 + 2] = c[2];
      }
    }
    rim.forEach(([x, y, a, b], r) => {
      for (let q = 0; q < 2; q++) {
        const i = nx * ny + r * 2 + q;
        high[i] = q ? low : height[y * nx + x];
        normal[i * 3] = a; normal[i * 3 + 1] = b; normal[i * 3 + 2] = 0.6;
        for (let c = 0; c < 3; c++) paint[i * 3 + c] = side[c];
      }
    });
    gl.bindVertexArray(this.vao);
    [high, paint, normal].forEach((data, q) => { gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[q + 1]); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); });
    const wide = 2 / Math.hypot(nx, ny);
    this.scale = [wide, wide, (wide * tall) / dx]; this.middle = [nx / 2, ny / 2, middle];
    this.draw();
  }

  camera(aspect) {
    const { turn, tilt, zoom } = this.angle, far = 2.35 * zoom * Math.max(1, 1.3 / aspect);
    const eye = [Math.sin(turn) * Math.cos(tilt) * far, Math.cos(turn) * Math.cos(tilt) * far, Math.sin(tilt) * far];
    const back = unit(eye), right = unit(cross([0, 0, 1], back)), up = cross(back, right), dot = (a) => -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]);
    const look = [right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, dot(right), dot(up), dot(back), 1];
    const f = 2.6, near = 0.1, end = 20;
    // 地面の y は下向きなので、左右が裏返らないよう x を反転して映す
    return times([-f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (end + near) / (near - end), -1, 0, 0, (2 * end * near) / (near - end), 0], look);
  }

  draw() {
    const { gl, canvas } = this;
    if (!gl || !this.scale) return;
    const ratio = Math.min(2, devicePixelRatio || 1), w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
    if (w === 0 || h === 0) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.059, 0.149, 0.173, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    this.matrix = this.camera(w / h);
    gl.uniformMatrix4fv(this.at.view, false, this.matrix);
    gl.uniform3fv(this.at.scale, this.scale); gl.uniform3fv(this.at.middle, this.middle);
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
  }

  /** 画面の点にいちばん近い、手前のマスを探す */
  pick(e, touch) {
    if (!touch || !this.matrix) return;
    const { nx, ny, land, matrix: m, scale: s, middle: c } = this, box = this.canvas.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * 2 - 1, py = 1 - ((e.clientY - box.top) / box.height) * 2;
    let best = Infinity, x0 = -1, y0 = -1;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const a = (x + 0.5 - c[0]) * s[0], b = (y + 0.5 - c[1]) * s[1], h = (land[y * nx + x] - c[2]) * s[2];
        const w = m[3] * a + m[7] * b + m[11] * h + m[15], u = (m[0] * a + m[4] * b + m[8] * h + m[12]) / w - px, v = (m[1] * a + m[5] * b + m[9] * h + m[13]) / w - py;
        const d = (u * u + v * v) * 400 + w * 0.15; // 重なって見える所では手前を選ぶ
        if (d < best) { best = d; x0 = x; y0 = y; }
      }
    }
    if (x0 >= 0) touch(x0, y0);
  }
}
