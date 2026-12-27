// WebGL2 での描画。計算側から届く2枚の配列（engine.js の fillFrame を参照）だけに依存する。

import { BASE_Z, ROCKS, TABLE_MIN, TABLE_SIZE, TABLE_STEP } from './terrain.js';
import { LIGHT } from './engine.js';

const COMMON = `precision highp float;
precision highp sampler2D;
uniform sampler2D uA, uB, uOffset, uRocks;
uniform vec3 uLight, uEye;
uniform float uCut, uTime, uMode;
const float TMIN = ${TABLE_MIN.toFixed(1)}, TSTEP = ${TABLE_STEP.toFixed(3)}, TSIZE = ${TABLE_SIZE.toFixed(1)};
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
#ifdef FRAGMENT
vec3 strata(float z, float offset, vec2 p) {
  float s = z + offset;
  vec3 c = texture(uRocks, vec2((s - TMIN) / TSTEP / TSIZE, .5)).rgb;
  // 層の中の細かい縞
  // 遠目ではちらつくので、画素より細かくなる縞は消す
  float w = fwidth(s);
  float fine = mix(.5, noise(vec2(s * 5., 3.)), clamp(1.4 - w * 5., 0., 1.)) * .6 + mix(.5, noise(vec2(s * 14., 7.)), clamp(1.4 - w * 14., 0., 1.)) * .4;
  return c * (.84 + .26 * fine) * (.94 + .12 * noise(p * 1.7));
}
#endif
vec3 tone(vec3 c) { return pow(clamp(c, 0., 1.), vec3(.94)); }
`;

const VERTEX = `#version 300 es
${COMMON}`;
const FRAGMENT = `#version 300 es
#define FRAGMENT
${COMMON}`;

const LAND_VS = `${VERTEX}
uniform mat4 uView;
uniform int uN;
out vec3 vPos; out vec4 vA, vB; out vec3 vNormal; out float vOffset;
float top(ivec2 c) { vec4 a = texelFetch(uA, clamp(c, ivec2(0), ivec2(uN - 1)), 0); return a.x + a.y; }
void main() {
  ivec2 c = ivec2(gl_VertexID % uN, gl_VertexID / uN);
  vA = texelFetch(uA, c, 0); vB = texelFetch(uB, c, 0);
  vOffset = texelFetch(uOffset, c, 0).x;
  vNormal = vec3(top(c - ivec2(1, 0)) - top(c + ivec2(1, 0)), 2., top(c - ivec2(0, 1)) - top(c + ivec2(0, 1)));
  float h = float(uN) * .5;
  vPos = vec3(float(c.x) - h, vA.x + vA.y, float(c.y) - h);
  gl_Position = uView * vec4(vPos, 1.);
}`;

const LAND_FS = `${FRAGMENT}
in vec3 vPos; in vec4 vA, vB; in vec3 vNormal; in float vOffset;
out vec4 color;
void main() {
  if (vPos.z > uCut) discard;
  vec3 n = normalize(vNormal);
  float near = smoothstep(420., 90., distance(uEye, vPos));
  float grain = mix(.5, noise(vPos.xz * 2.3) * .6 + noise(vPos.xz * 6.1) * .4, .25 + .75 * near);
  float steep = 1. - n.y;
  vec2 bump = vec2(noise(vPos.xz * 2.1 + 9.) - .5, noise(vPos.xz * 2.1 + 31.) - .5);
  vec3 nd = normalize(n + vec3(bump.x, 0., bump.y) * (.06 + .4 * near));

  float delta = vB.w;
  float patches = noise(vPos.xz * .11);
  vec3 grass = mix(vec3(.27, .41, .20), vec3(.45, .52, .24), patches);
  grass = mix(grass, vec3(.55, .54, .33), smoothstep(26., 52., vPos.y + 8. * patches));
  grass *= .82 + .36 * grain;
  vec3 rock = strata(vA.x - vA.z, vOffset, vPos.xz);
  grass = mix(grass, rock * .92, smoothstep(.36, .55, steep + .12 * (grain - .5)));
  vec3 sand = mix(vec3(.80, .71, .53), vec3(.70, .61, .47), grain);
  vec3 bare = mix(rock, sand, smoothstep(.08, .5, vA.z + .15 * (grain - .5)));
  vec3 ground = mix(grass, bare, smoothstep(.1, .45, abs(delta) + .12 * (grain - .5)));

  float sun = max(0., dot(nd, uLight)) * vB.x;
  vec3 light = vec3(1.18, 1.10, .95) * sun + vec3(.50, .56, .63) * vB.y * (.65 + .35 * n.y);

  if (uMode > .5) {
    // 削れた深さ: 削れた所は橙、積もった所は青
    float cut = clamp(delta / 24., 0., 1.), fill = clamp(-delta / 8., 0., 1.);
    ground = vec3(.80, .79, .76);
    ground = mix(ground, mix(vec3(.96, .72, .38), vec3(.62, .12, .10), cut), smoothstep(.1, .5, delta));
    ground = mix(ground, mix(vec3(.62, .78, .88), vec3(.10, .30, .58), fill), smoothstep(.1, .5, -delta));
  }
  vec3 lit = ground * light;

  float wet = smoothstep(.012, .07, vA.y);
  if (wet > 0.) {
    vec2 down = n.xz / max(length(n.xz), .02);
    float speed = clamp(length(n.xz) * 1.6, .08, 1.);
    float ripple = noise(vPos.xz * 2.6 - down * uTime * 2.2 * speed) * .6 + noise(vPos.xz * 6. - down * uTime * 4. * speed) * .4;
    vec3 water = mix(vec3(.24, .63, .66), vec3(.05, .30, .42), smoothstep(.1, 1.6, vA.y));
    water = mix(water, vec3(.60, .50, .34), vB.z * .55);
    vec3 view = normalize(uEye - vPos);
    vec3 wn = normalize(n + vec3(ripple - .5, 0., ripple - .5) * .35);
    float glint = pow(max(0., dot(reflect(-uLight, wn), view)), 50.);
    float fres = pow(1. - max(0., dot(wn, view)), 4.);
    water = water * (.5 + .6 * sun + .2 * vB.y) + vec3(.65, .80, .88) * fres * .4 + glint * .7 * vB.x;
    float foam = smoothstep(.2, .6, steep) * smoothstep(.35, .7, ripple);
    water = mix(water, vec3(.93, .97, .97) * (.65 + .35 * vB.x), foam * .85);
    lit = mix(lit, water, wet * (uMode > .5 ? .8 : .93));
  }
  color = vec4(tone(lit), 1.);
}`;

const WALL_VS = `${VERTEX}
layout(location = 0) in vec4 aWall; // 格子 x, y, 上端か下端か, 面の番号
uniform mat4 uView;
uniform int uN;
out vec3 vPos; out vec3 vTop; out float vOffset; flat out float vShade;
void main() {
  vec2 g = aWall.xy;
  float h = float(uN) * .5;
  if (aWall.w < .5) g.y = min(g.y, floor(uCut + h));
  ivec2 c = ivec2(g);
  vec4 a = texelFetch(uA, c, 0);
  vOffset = texelFetch(uOffset, c, 0).x;
  vTop = vec3(a.x - a.z, a.x, a.x + a.y);
  vShade = aWall.w < .5 ? .92 : aWall.w < 1.5 ? .78 : aWall.w < 2.5 ? .62 : .55;
  vPos = vec3(g.x - h, mix(${BASE_Z.toFixed(1)}, a.x + a.y, aWall.z), g.y - h);
  gl_Position = uView * vec4(vPos, 1.);
}`;

const WALL_FS = `${FRAGMENT}
in vec3 vPos; in vec3 vTop; in float vOffset; flat in float vShade;
out vec4 color;
void main() {
  if (vPos.z > uCut + .01) discard;
  vec3 c = strata(vPos.y, vOffset, vec2(vPos.x + vPos.z, vPos.y));
  if (vPos.y > vTop.x) c = vec3(.82, .73, .55) * (.9 + .2 * noise(vec2(vPos.x + vPos.z, vPos.y) * 4.));
  if (vPos.y > vTop.y + .02) c = vec3(.16, .50, .56);
  c *= mix(.72, 1., smoothstep(${BASE_Z.toFixed(1)}, ${(BASE_Z + 12).toFixed(1)}, vPos.y));
  color = vec4(tone(c * vShade), 1.);
}`;

// 木立。1本ずつ足元の地面を見て、削られるか埋まるか水に浸かると消える
const TREE_VS = `${VERTEX}
layout(location = 0) in vec4 aShape; // 位置と、幹か葉か
layout(location = 1) in vec4 aTree; // 格子 x, y, 大きさ, 色のむら
uniform mat4 uView;
uniform int uN;
out vec3 vColor; out float vZ;
void main() {
  ivec2 c = ivec2(aTree.xy + .5);
  vec4 a = texelFetch(uA, c, 0), b = texelFetch(uB, c, 0);
  float alive = (1. - smoothstep(.1, .3, abs(b.w))) * step(a.y, .01);
  float h = float(uN) * .5, turn = aTree.w * 6.28;
  vec2 o = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * aShape.xz;
  vec3 p = vec3(aTree.x - h, a.x - .1, aTree.y - h) + vec3(o.x, aShape.y, o.y) * aTree.z * alive;
  vec3 n = normalize(vec3(o.x, .5, o.y));
  vec3 leaf = mix(vec3(.15, .29, .15), vec3(.33, .43, .17), aTree.w);
  float sun = max(0., dot(n, uLight)) * b.x;
  vColor = mix(vec3(.30, .23, .16), leaf, aShape.w) * (vec3(1.2, 1.1, .92) * sun + vec3(.55, .60, .64) * b.y * (.7 + .3 * aShape.y));
  if (uMode > .5) vColor = vec3(dot(vColor, vec3(.33))) + .25;
  vZ = p.z;
  gl_Position = alive > 0. ? uView * vec4(p, 1.) : vec4(2., 2., 2., 1.);
}`;

const TREE_FS = `${FRAGMENT}
in vec3 vColor; in float vZ;
out vec4 color;
void main() {
  if (vZ > uCut) discard;
  color = vec4(tone(vColor), 1.);
}`;

/** 5角錐を2段重ねた針葉樹 */
function treeShape() {
  const v = [], ring = 5;
  const cone = (y0, y1, r, leaf) => {
    for (let k = 0; k < ring; k++) {
      const a = (k / ring) * Math.PI * 2, b = ((k + 1) / ring) * Math.PI * 2;
      v.push(Math.cos(a) * r, y0, Math.sin(a) * r, leaf, 0, y1, 0, leaf, Math.cos(b) * r, y0, Math.sin(b) * r, leaf);
    }
  };
  cone(0, 0.7, 0.09, 0);
  cone(0.2, 0.85, 0.36, 1);
  cone(0.5, 1.2, 0.26, 1);
  return new Float32Array(v);
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext('webgl2', { antialias: true, alpha: true }));
    if (!gl) throw new Error('WebGL2 is not available');
    this.land = this.program(LAND_VS, LAND_FS);
    this.wall = this.program(WALL_VS, WALL_FS);
    this.tree = this.program(TREE_VS, TREE_FS);
    this.treeVao = gl.createVertexArray();
    this.treeCount = 0;
    this.emptyVao = gl.createVertexArray();
    this.wallVao = gl.createVertexArray();
    this.textures = {};
    this.cut = 1e3;
    this.mode = 0;
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
  }

  program(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const uniforms = {}, count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const { name } = gl.getActiveUniform(p, i);
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { p, u: uniforms };
  }

  texture(name, unit, w, h, internal, format, type, data, filter = this.gl.NEAREST) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    let t = this.textures[name];
    if (!t || t.w !== w) {
      if (t) gl.deleteTexture(t.id);
      t = this.textures[name] = { id: gl.createTexture(), w };
      gl.bindTexture(gl.TEXTURE_2D, t.id);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, t.id);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, type, data);
    }
  }

  setTerrain({ n, offset, rockIds }) {
    const gl = this.gl;
    this.n = n;
    this.ready = false;
    this.texture('offset', 2, n, n, gl.R32F, gl.RED, gl.FLOAT, offset);
    const colors = new Uint8Array(rockIds.length * 4);
    rockIds.forEach((id, i) => colors.set([...ROCKS[id].color.map((c) => Math.round(c * 255)), 255], i * 4));
    this.texture('rocks', 3, rockIds.length, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, colors, gl.LINEAR);
    if (this.indexN === n) return;
    this.indexN = n;
    const index = new Uint32Array((n - 1) * (n - 1) * 6);
    let k = 0;
    for (let y = 0; y < n - 1; y++) {
      for (let x = 0; x < n - 1; x++) {
        const i = y * n + x;
        index.set((x + y) & 1 ? [i, i + n, i + 1, i + 1, i + n, i + n + 1] : [i, i + n, i + n + 1, i, i + n + 1, i + 1], k);
        k += 6;
      }
    }
    this.indexCount = k;
    gl.bindVertexArray(this.emptyVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    const wall = [];
    const sides = [(t) => [t, n - 1], (t) => [n - 1, t], (t) => [0, t], (t) => [t, 0]];
    sides.forEach((at, side) => {
      for (let t = 0; t < n - 1; t++) {
        for (const [d, top] of [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]]) wall.push(...at(t + d), top, side);
      }
    });
    this.wallCount = wall.length / 4;
    gl.bindVertexArray(this.wallVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wall), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  }

  /** trees: [格子 x, y, 大きさ, 色のむら] の並び */
  setTrees(trees) {
    const gl = this.gl;
    gl.bindVertexArray(this.treeVao);
    if (!this.treeBuffer) {
      const shape = treeShape();
      this.treeVertices = shape.length / 4;
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, shape, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
      this.treeBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(1, 1);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, trees, gl.STATIC_DRAW);
    this.treeCount = trees.length / 4;
  }

  setFrame(a, b) {
    const gl = this.gl, n = this.n;
    this.texture('a', 0, n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, a);
    this.texture('b', 1, n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, b);
    this.ready = true;
  }

  draw(camera, time) {
    const gl = this.gl;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(this.canvas.clientWidth * scale), h = Math.round(this.canvas.clientHeight * scale);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.ready) return;
    const length = Math.hypot(...LIGHT);
    for (const { p, u } of [this.land, this.wall, this.tree]) {
      gl.useProgram(p);
      gl.uniformMatrix4fv(u.uView, false, camera.matrix);
      ['uA', 'uB', 'uOffset', 'uRocks'].forEach((name, i) => u[name] && gl.uniform1i(u[name], i));
      gl.uniform1i(u.uN, this.n);
      gl.uniform3f(u.uLight, ...LIGHT.map((v) => v / length));
      gl.uniform3f(u.uEye, ...camera.eye);
      gl.uniform1f(u.uCut, this.cut);
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uMode, this.mode);
      if (p === this.land.p) {
        gl.bindVertexArray(this.emptyVao);
        gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
      } else if (p === this.tree.p) {
        if (!this.treeCount) continue;
        gl.bindVertexArray(this.treeVao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, this.treeVertices, this.treeCount);
      } else {
        gl.bindVertexArray(this.wallVao);
        gl.drawArrays(gl.TRIANGLES, 0, this.wallCount);
      }
    }
  }
}
