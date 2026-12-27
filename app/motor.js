/* Motor de reconocimiento (Web Worker). Compara un recorte contra la imagen de referencia de cada
 * carta, en inglés y español. No usa red ni servicios externos.
 *
 * 0. Geometría: busca las 4 esquinas de la carta y la endereza (se puede ver de lado o girada).
 * 1. Búsqueda gruesa: prueba posiciones y tamaños alrededor de lo detectado con miniaturas 10x14.
 * 2. Ajuste fino: las 12 mejores candidatas, a 32x44 en color.
 * 3. Idioma: bloques de texto donde la versión EN y la ES difieren. */
'use strict';

const MARGEN = 0.17;              // cuánto recorte extra trae cada carta (igual que en comun.js)
const GRUESO = [10, 14], FINO = [32, 44], ORILLA = 0.05;
// Dónde buscar alrededor de lo detectado: el detector puede errar un 10% en tamaño y posición.
const LOGO_DUDOSO = 0.62, DIF_CLARA = 0.07; // por debajo se comprueba también de la otra forma
const ESCALAS = [0.89, 0.95, 1.0, 1.06], PASOS = 2, PASO = 0.045;
const HORIZONTALES = ['30C-CC16', '30C-CC17', '30C-CC22']; // pueden ir de cabeza en el bolsillo

let refs = [];                    // {i, g, f:[en, es]}
let texto = [];                   // por carta: {en, es, bloques}
let logos = [];                   // por carta: null o {puntos, ref:[en, es]} del logo del 30
let W = 180, H = 252;

/* ---------- utilidades ---------- */
function integral(rgba, w, h) {
  const s = [0, 1, 2].map(() => new Float64Array((w + 1) * (h + 1)));
  for (let y = 0; y < h; y++) {
    let r = 0, g = 0, b = 0;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2];
      const q = (y + 1) * (w + 1) + x + 1, u = q - (w + 1);
      s[0][q] = s[0][u] + r; s[1][q] = s[1][u] + g; s[2][q] = s[2][u] + b;
    }
  }
  return { s, w, h };
}

/* Promedios por celda de una ventana, centrados por canal y con norma 1. */
function descriptor(it, x, y, w, h, [gw, gh], out) {
  x += w * ORILLA; y += h * ORILLA; w *= 1 - 2 * ORILLA; h *= 1 - 2 * ORILLA;
  const n = gw * gh, d = out || new Float32Array(n * 3), W1 = it.w + 1;
  const lim = (v, max) => v < 0 ? 0 : v > max ? max : v;
  let total = 0;
  for (let c = 0; c < 3; c++) {
    const s = it.s[c]; let suma = 0;
    for (let j = 0; j < gh; j++) {
      const y0 = lim(Math.round(y + h * j / gh), it.h - 1);
      const y1 = lim(Math.round(y + h * (j + 1) / gh), it.h) > y0 ? lim(Math.round(y + h * (j + 1) / gh), it.h) : y0 + 1;
      for (let i = 0; i < gw; i++) {
        const x0 = lim(Math.round(x + w * i / gw), it.w - 1);
        let x1 = lim(Math.round(x + w * (i + 1) / gw), it.w); if (x1 <= x0) x1 = x0 + 1;
        const v = (s[y1 * W1 + x1] - s[y0 * W1 + x1] - s[y1 * W1 + x0] + s[y0 * W1 + x0]) / ((x1 - x0) * (y1 - y0));
        d[c * n + j * gw + i] = v; suma += v;
      }
    }
    const media = suma / n;
    for (let k = c * n; k < (c + 1) * n; k++) { d[k] -= media; total += d[k] * d[k]; }
  }
  const inv = total > 1e-6 ? 1 / Math.sqrt(total) : 0;
  for (let k = 0; k < d.length; k++) d[k] *= inv;
  return d;
}

function punto(a, b) {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += a[k] * b[k];
  return s;
}

/* Gris de una ventana remuestreada a 180x252 y sin iluminación (resta del promedio local). */
function grisPlano(rgba, w, h, x, y, vw, vh) {
  const g = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    const fy = Math.min(h - 1.001, Math.max(0, y + (j + 0.5) * vh / H - 0.5)), y0 = fy | 0, ty = fy - y0;
    for (let i = 0; i < W; i++) {
      const fx = Math.min(w - 1.001, Math.max(0, x + (i + 0.5) * vw / W - 0.5)), x0 = fx | 0, tx = fx - x0;
      let v = 0;
      for (let c = 0; c < 3; c++) {
        const p = (y0 * w + x0) * 4 + c;
        const a = rgba[p] * (1 - tx) + rgba[p + 4] * tx;
        const b = rgba[p + w * 4] * (1 - tx) + rgba[p + w * 4 + 4] * tx;
        v += a * (1 - ty) + b * ty;
      }
      g[j * W + i] = v / 3;
    }
  }
  return pasaAltas(g);
}

function pasaAltas(g) {
  const R = 4, it = new Float64Array((W + 1) * (H + 1)), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    let fila = 0;
    for (let x = 0; x < W; x++) {
      fila += g[y * W + x];
      it[(y + 1) * (W + 1) + x + 1] = it[y * (W + 1) + x + 1] + fila;
    }
  }
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - R), y1 = Math.min(H, y + R + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - R), x1 = Math.min(W, x + R + 1), W1 = W + 1;
      const m = (it[y1 * W1 + x1] - it[y0 * W1 + x1] - it[y1 * W1 + x0] + it[y0 * W1 + x0]) / ((x1 - x0) * (y1 - y0));
      out[y * W + x] = g[y * W + x] - m;
    }
  }
  return out;
}

/* ---------- logo del 30 aniversario ----------
 * La original de una carta reimpresa es idéntica salvo por el logo (el Pikachu con "30").
 * Se comparan solo los pixeles de su silueta, buscando unos pixeles alrededor. */
function puntosDelLogo(caja, silueta) {
  const [x, y, w, h, giro] = caja, sh = silueta.length, sw = silueta[0].length, puntos = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let u = (i + 0.5) / w, v = (j + 0.5) / h;
    if (giro === 90) [u, v] = [1 - v, u];
    else if (giro === 270) [u, v] = [v, 1 - u];
    if (silueta[Math.min(sh - 1, (v * sh) | 0)][Math.min(sw - 1, (u * sw) | 0)] === '1') puntos.push([x + i, y + j]);
  }
  return puntos;
}

function normalizado(v, n) {
  let total = 0;
  for (let c = 0; c < 3; c++) {
    let m = 0;
    for (let k = c * n; k < (c + 1) * n; k++) m += v[k];
    m /= n;
    for (let k = c * n; k < (c + 1) * n; k++) { v[k] -= m; total += v[k] * v[k]; }
  }
  const inv = total > 1e-6 ? 1 / Math.sqrt(total) : 0;
  for (let k = 0; k < v.length; k++) v[k] *= inv;
  return v;
}

/* Mejor parecido en la foto con el logo del 30 y, si la hay, con el de otro aniversario.
 * null si esta carta no tiene logo que comprobar. */
function notaLogo(data, w, h, ventana, carta) {
  const L = logos[carta];
  if (!L) return null;
  return [parecidoLogo(data, w, h, ventana, L), L.contra ? parecidoLogo(data, w, h, ventana, L.contra) : -1];
}
// Si se parece claramente más al logo de otro aniversario, no es la del 30. Los dos logos se parecen:
// medido, la del 30 da a lo más 0.04 a favor del otro, y la del 25 da 0.06 o más.
const VENTAJA_OTRO = 0.048;
const juicio = n => n === null || n === undefined ? null : n[1] > n[0] + VENTAJA_OTRO ? 0 : n[0];

function parecidoLogo(data, w, h, ventana, L) {
  const n = L.puntos.length, foto = new Float32Array(n * 3);
  let mejor = -1;
  for (const e of [0.965, 1, 1.035]) for (let dy = -6; dy <= 6; dy += 2) for (let dx = -6; dx <= 6; dx += 2) {
    for (let k = 0; k < n; k++) {
      const [x, y] = L.puntos[k];
      const fx = Math.min(w - 1.001, Math.max(0, ventana.x + (W / 2 + (x - W / 2) * e + dx + 0.5) * ventana.w / W - 0.5));
      const fy = Math.min(h - 1.001, Math.max(0, ventana.y + (H / 2 + (y - H / 2) * e + dy + 0.5) * ventana.h / H - 0.5));
      const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, p = (y0 * w + x0) * 4;
      for (let c = 0; c < 3; c++) {
        const a = data[p + c] * (1 - tx) + data[p + 4 + c] * tx;
        const b = data[p + w * 4 + c] * (1 - tx) + data[p + w * 4 + 4 + c] * tx;
        foto[c * n + k] = a * (1 - ty) + b * ty;
      }
    }
    normalizado(foto, n);
    mejor = Math.max(mejor, punto(foto, L.ref[0]), punto(foto, L.ref[1]));
  }
  return mejor;
}

/* ---------- idioma ---------- */
const BW = 36, BH = 16, ALCANCE = 7, N_BLOQUES = 22;

/* Bloques donde EN y ES se ven más distintos: ahí está el texto que cambia. */
function bloquesDistintos(en, es) {
  const cand = [];
  for (let y = ALCANCE; y + BH <= H - ALCANCE; y += BH / 2) {
    for (let x = ALCANCE; x + BW <= W - ALCANCE; x += BW / 2) {
      let d = 0;
      for (let j = 0; j < BH; j++) for (let i = 0; i < BW; i++) {
        const k = (y + j) * W + x + i; d += Math.abs(en[k] - es[k]);
      }
      cand.push({ x, y, d: d / (BW * BH) });
    }
  }
  cand.sort((a, b) => b.d - a.d);
  const elegidos = [];
  for (const c of cand) {
    if (elegidos.length >= N_BLOQUES || c.d < 4) break;
    if (!elegidos.some(e => Math.abs(e.x - c.x) < BW * 0.75 && Math.abs(e.y - c.y) < BH * 0.75)) elegidos.push(c);
  }
  return elegidos;
}

/* Mejor correlación de un bloque de la referencia buscando cerca de su lugar en la foto. */
function mejorBloque(ref, foto, bx, by) {
  let mr = 0;
  for (let j = 0; j < BH; j++) for (let i = 0; i < BW; i++) mr += ref[(by + j) * W + bx + i];
  mr /= BW * BH;
  let mejor = -1;
  for (let dy = -ALCANCE; dy <= ALCANCE; dy++) {
    for (let dx = -ALCANCE; dx <= ALCANCE; dx++) {
      let sab = 0, saa = 0, sbb = 0, sb = 0;
      for (let j = 0; j < BH; j++) {
        const r = (by + j) * W + bx, f = (by + dy + j) * W + bx + dx;
        for (let i = 0; i < BW; i++) {
          const a = ref[r + i] - mr, b = foto[f + i];
          sab += a * b; saa += a * a; sbb += b * b; sb += b;
        }
      }
      const den = saa * (sbb - sb * sb / (BW * BH));
      if (den > 1e-6) { const c = sab / Math.sqrt(den); if (c > mejor) mejor = c; }
    }
  }
  return mejor;
}

/* Bloques sobre el dibujo (no el marco, que comparten muchas cartas de todos los sets):
 * confirman que el detalle fino coincide, no solo la plantilla y los colores. */
const REJILLA = [];
for (const y of [42, 70, 98]) for (const x of [28, 72, 116]) REJILLA.push({ x, y });

function verificar(foto, carta) {
  const t = texto[carta];
  const notas = REJILLA.map(b => Math.max(mejorBloque(t.en, foto, b.x, b.y), mejorBloque(t.es, foto, b.x, b.y))).sort((a, b) => b - a);
  // Las 6 mejores de 9: un reflejo puede tapar parte del dibujo.
  return notas.slice(0, 6).reduce((s, n) => s + n, 0) / 6;
}

function idioma(foto, carta) {
  const t = texto[carta];
  if (t.bloques.length < 3) return { lang: null, dif: 0 };
  let en = 0, es = 0;
  for (const b of t.bloques) {
    en += mejorBloque(t.en, foto, b.x, b.y);
    es += mejorBloque(t.es, foto, b.x, b.y);
  }
  en /= t.bloques.length; es /= t.bloques.length;
  const dif = Math.abs(es - en);
  return { lang: dif < 0.025 || Math.max(en, es) < 0.12 ? null : es > en ? 'es' : 'en', dif };
}

/* Cambio medio entre bloques vecinos de 4x4 en el centro del bolsillo (el ruido se promedia).
 * Se mira cada color por separado: en gris, una carta casi toda roja parece lisa. */
function detalle(data, w, h) {
  const x0 = Math.round(w * 0.2), y0 = Math.round(h * 0.2), nx = Math.floor(w * 0.6 / 4), ny = Math.floor(h * 0.6 / 4);
  let mayor = 0;
  for (let c = 0; c < 3; c++) {
    const b = new Float32Array(nx * ny);
    for (let j = 0; j < ny * 4; j++) for (let i = 0; i < nx * 4; i++) {
      b[((j / 4) | 0) * nx + ((i / 4) | 0)] += data[((y0 + j) * w + x0 + i) * 4 + c] / 16;
    }
    let s = 0, n = 0;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      s += Math.abs(b[k + 1] - b[k]) + Math.abs(b[k + nx] - b[k]); n += 2;
    }
    mayor = Math.max(mayor, s / n);
  }
  return mayor;
}

/* ---------- esquinas y perspectiva ----------
 * El recorte trae la carta más o menos al centro. Cada lado es una recta que puede estar inclinada:
 * se vota por la posición y la inclinación que juntan más borde, y los cruces dan las esquinas. */
const INCLINACIONES = [];
for (let b = -0.24; b <= 0.2401; b += 0.016) INCLINACIONES.push(b);

/* `vertical`: lado izquierdo/derecho. `centro`: dónde se espera. `fuera`: -1 o 1, hacia dónde es afuera. */
function lado(data, w, h, vertical, centro, desde, hasta, radio, fuera) {
  const N = 28, a0 = Math.round(centro - radio), na = 2 * radio + 1, max = vertical ? w : h;
  const paso = vertical ? 4 : w * 4, medio = (desde + hasta) / 2;
  const g = new Float32Array(na * N), t = new Float32Array(N);
  // Borde perpendicular al lado, en una banda alrededor de donde se espera (con margen para inclinarse).
  const largo = hasta - desde, extra = Math.ceil(0.24 * largo / 2), m = na + 2 * extra;
  const banda = new Float32Array(m * N);
  for (let i = 0; i < N; i++) {
    const s = Math.round(desde + largo * (i + 0.5) / N);
    t[i] = s - medio;
    for (let j = 0; j < m; j++) {
      const p = a0 - extra + j;
      if (p < 2 || p >= max - 2) continue;
      const q = (vertical ? s * w + p : p * w + s) * 4;
      let v = 0;
      for (let c = 0; c < 3; c++) v = Math.max(v, Math.abs(data[q + c + paso] - data[q + c - paso]));
      banda[i * m + j] = Math.min(70, v);
    }
  }
  const nota = new Float32Array(na), incl = new Float32Array(na);
  for (let k = 0; k < na; k++) {
    for (const b of INCLINACIONES) {
      let s = 0;
      for (let i = 0; i < N; i++) {
        const j = Math.round(k + extra + b * t[i]);
        if (j < 1 || j >= m - 1) continue;
        const base = i * m + j;
        s += Math.max(banda[base], 0.7 * banda[base - 1], 0.7 * banda[base + 1]);
      }
      s /= N;
      if (s > nota[k]) { nota[k] = s; incl[k] = b; }
    }
  }
  let mejor = 0;
  for (let k = 1; k < na; k++) if (nota[k] > nota[mejor]) mejor = k;
  if (nota[mejor] < 9) return { a: centro, b: 0, medio, seguro: false };
  // De las rectas fuertes gana la de más afuera: el borde de la carta, no su marco interior.
  let elegida = mejor;
  for (let k = fuera < 0 ? 0 : na - 1; k !== mejor; k -= fuera) {
    if (nota[k] >= 0.7 * nota[mejor] && nota[k] >= (nota[k - 1] || 0) && nota[k] >= (nota[k + 1] || 0)) { elegida = k; break; }
  }
  return { a: a0 + elegida, b: incl[elegida], medio, seguro: true };
}

/* Las 4 esquinas en el recorte (arriba-izq, arriba-der, abajo-der, abajo-izq), o null. */
function esquinas(data, w, h) {
  const cw = w / (1 + 2 * MARGEN), ch = h / (1 + 2 * MARGEN), x0 = (w - cw) / 2, y0 = (h - ch) / 2;
  const r = Math.round(cw * 0.15);
  const izq = lado(data, w, h, true, x0, y0 + ch * 0.08, y0 + ch * 0.92, r, -1);
  const der = lado(data, w, h, true, x0 + cw, y0 + ch * 0.08, y0 + ch * 0.92, r, 1);
  const arr = lado(data, w, h, false, y0, x0 + cw * 0.08, x0 + cw * 0.92, r, -1);
  const aba = lado(data, w, h, false, y0 + ch, x0 + cw * 0.08, x0 + cw * 0.92, r, 1);
  if ([izq, der, arr, aba].filter(l => l.seguro).length < 3) return null;
  const cruce = (v, u) => { // x = v.a + v.b (y - v.medio);  y = u.a + u.b (x - u.medio)
    const x = (v.a + v.b * (u.a - u.b * u.medio - v.medio)) / (1 - v.b * u.b);
    return [x, u.a + u.b * (x - u.medio)];
  };
  const q = [cruce(izq, arr), cruce(der, arr), cruce(der, aba), cruce(izq, aba)];
  const largo = (i, j) => Math.hypot(q[i][0] - q[j][0], q[i][1] - q[j][1]);
  const ancho = (largo(0, 1) + largo(3, 2)) / 2, alto = (largo(0, 3) + largo(1, 2)) / 2;
  if (ancho < cw * 0.72 || ancho > cw * 1.3 || alto < ch * 0.72 || alto > ch * 1.3 || ancho / alto < 0.56 || ancho / alto > 0.9) return null;
  return q;
}

/* Transformación de perspectiva que lleva los 4 puntos `de` a los 4 `a`. */
function homografia(de, a) {
  const M = [];
  de.forEach(([x, y], i) => {
    const [u, v] = a[i];
    M.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let f = c + 1; f < 8; f++) if (Math.abs(M[f][c]) > Math.abs(M[p][c])) p = f;
    [M[c], M[p]] = [M[p], M[c]];
    for (let f = 0; f < 8; f++) {
      if (f === c) continue;
      const k = M[f][c] / M[c][c];
      for (let j = c; j < 9; j++) M[f][j] -= k * M[c][j];
    }
  }
  const H = M.map((f, i) => f[8] / f[i]);
  return (x, y) => { const z = H[6] * x + H[7] * y + 1; return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z]; };
}

/* Recorte nuevo con la carta de frente y en su sitio. */
function rectificar(data, w, h, quad) {
  const cw = w / (1 + 2 * MARGEN), ch = h / (1 + 2 * MARGEN), x0 = (w - cw) / 2, y0 = (h - ch) / 2;
  const mapa = homografia([[x0, y0], [x0 + cw, y0], [x0 + cw, y0 + ch], [x0, y0 + ch]], quad);
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let [sx, sy] = mapa(x + 0.5, y + 0.5);
      sx = Math.min(w - 1.001, Math.max(0, sx - 0.5)); sy = Math.min(h - 1.001, Math.max(0, sy - 0.5));
      const ix = sx | 0, iy = sy | 0, tx = sx - ix, ty = sy - iy, p = (iy * w + ix) * 4, q = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = data[p + c] * (1 - tx) + data[p + 4 + c] * tx;
        const b = data[p + w * 4 + c] * (1 - tx) + data[p + w * 4 + 4 + c] * tx;
        out[q + c] = a * (1 - ty) + b * ty;
      }
      out[q + 3] = 255;
    }
  }
  return { data: out, mapa };
}

/* ---------- reconocimiento de un recorte ----------
 * Se intenta primero enderezado; si no se reconoce, tal cual. `forma` son las esquinas de la carta
 * respecto al centro del recorte, en anchos y altos de carta. */
function reconocer({ data, w, h }, pista) {
  const cw = w / (1 + 2 * MARGEN), ch = h / (1 + 2 * MARGEN);
  const conForma = (r, mapa) => {
    if (r.carta === null) return r;
    r.logo = juicio(r.sellos);
    const { s, dx, dy } = r.pista, x = w / 2 - cw * s / 2 + dx * cw, y = h / 2 - ch * s / 2 + dy * ch;
    r.forma = [[x, y], [x + cw * s, y], [x + cw * s, y + ch * s], [x, y + ch * s]]
      .map(p => mapa ? mapa(...p) : p).map(([px, py]) => [(px - w / 2) / cw, (py - h / 2) / ch]);
    return r;
  };
  const quad = esquinas(data, w, h);
  let recta = null;
  if (quad) {
    const e = rectificar(data, w, h, quad);
    recta = conForma(leerCarta(e.data, w, h, pista && pista.recta ? pista : null), e.mapa);
    if (recta.carta !== null) {
      recta.pista.recta = true;
      // Si el logo o el idioma no quedan claros, se miran también sin enderezar.
      if (recta.ver >= 0.6 && recta.dif >= DIF_CLARA && !(recta.logo !== null && recta.logo < LOGO_DUDOSO)) return recta;
    }
  }
  const previa = pista && !pista.recta ? pista : recta && recta.carta !== null ? { r: recta.pista.r, s: 1, dx: 0, dy: 0, top: recta.top } : null;
  const plana = conForma(leerCarta(data, w, h, previa), null);
  if (!recta || recta.carta === null) return plana;
  if (plana.carta === null) return recta;
  const gana = recta.ver >= plana.ver ? recta : plana;
  // Si las dos formas ven la misma carta, el logo se juzga donde quedó mejor alineado.
  if (plana.carta === recta.carta && gana.sellos) {
    gana.sellos = Math.max(...recta.sellos) >= Math.max(...plana.sellos) ? recta.sellos : plana.sellos;
    gana.logo = juicio(gana.sellos);
  }
  const clara = recta.dif >= plana.dif ? recta : plana;       // el idioma, donde se distinguió mejor
  if (plana.carta === recta.carta) { gana.lang = clara.lang; gana.dif = clara.dif; }
  return gana;
}

function leerCarta(data, w, h, pista) {
  const it = integral(data, w, h);
  const cw = w / (1 + 2 * MARGEN), ch = h / (1 + 2 * MARGEN), cx = w / 2, cy = h / 2;
  const ventana = (s, dx, dy) => ({ x: cx - cw * s / 2 + dx * cw, y: cy - ch * s / 2 + dy * ch, w: cw * s, h: ch * s });

  // ¿Hay algo? Una carta tiene muchos bordes; una sombra o un bolsillo vacío, no.
  const det = detalle(data, w, h), hay = det > 3;
  const vacio = (top, score, ver) => ({ carta: null, score, ver, hay, det, lang: null, dif: 0, logo: null, top, pista: null });
  if (!hay) return vacio([], 0, 0);

  const lista = (elegida, top) => {
    const q = elegida.q;
    return {
      carta: elegida.i, score: elegida.s, ver: elegida.ver, hay, det, ...idioma(elegida.foto, elegida.i),
      sellos: notaLogo(elegida.px, w, h, elegida.caja, elegida.i),
      top, pista: { r: elegida.r, s: q[0], dx: q[1], dy: q[2], top },
    };
  };

  // Tiempo real: lo que ya se reconoció solo se confirma (mucho más rápido).
  if (pista) {
    const seguida = ajustar(it, ventana, [pista.r], () => [pista.s, pista.dx, pista.dy]).get(refs[pista.r].i);
    const hallada = seguida.s >= 0.45 && confirmar(data, w, h, seguida);
    if (hallada && hallada.ver >= 0.6) return lista(hallada, pista.top);
  }

  const nRefs = refs.length;
  const mejorS = new Float32Array(nRefs).fill(-2), mejorV = new Array(nRefs);
  const d = new Float32Array(GRUESO[0] * GRUESO[1] * 3);
  for (const s of ESCALAS) {
    for (let a = -PASOS; a <= PASOS; a++) for (let b = -PASOS; b <= PASOS; b++) {
      const v = ventana(s, a * PASO, b * PASO);
      descriptor(it, v.x, v.y, v.w, v.h, GRUESO, d);
      for (let r = 0; r < nRefs; r++) {
        const c = punto(d, refs[r].g);
        if (c > mejorS[r]) { mejorS[r] = c; mejorV[r] = [s, a * PASO, b * PASO]; }
      }
    }
  }
  const orden = [...mejorS.keys()].sort((p, q) => mejorS[q] - mejorS[p]).slice(0, 12);

  const porCarta = ajustar(it, ventana, orden, r => mejorV[r]);
  const top = [...porCarta.values()].sort((a, b) => b.s - a.s);
  const cortos = top.slice(0, 5).map(t => ({ i: t.i, s: t.s }));

  // Se verifican las candidatas cercanas en el dibujo y gana la que coincide en el detalle fino.
  let elegida = null;
  if (top[0].s >= 0.45) {
    for (const t of top.slice(0, 3)) {
      if (t.s < top[0].s - 0.1) break;
      const c = confirmar(data, w, h, t);
      if (!elegida || c.ver > elegida.ver) elegida = c;
      if (c.ver > 0.7) break;
    }
  }
  if (elegida && elegida.ver >= 0.45) return lista(elegida, cortos);
  return vacio(cortos, top[0].s, elegida ? elegida.ver : 0);
}

/* Ajuste fino de posición y tamaño alrededor de la ventana aproximada de cada candidata. */
function ajustar(it, ventana, candidatas, aproximada) {
  const df = new Float32Array(FINO[0] * FINO[1] * 3);
  const porCarta = new Map();
  for (const r of candidatas) {
    const [s, dx, dy] = aproximada(r);
    for (const k of [0.97, 1, 1.03]) for (const ex of [-0.021, 0, 0.021]) for (const ey of [-0.021, 0, 0.021]) {
      const q = [s * k, dx + ex, dy + ey], v = ventana(...q);
      descriptor(it, v.x, v.y, v.w, v.h, FINO, df);
      const c = Math.max(punto(df, refs[r].f[0]), punto(df, refs[r].f[1]));
      const i = refs[r].i, previo = porCarta.get(i);
      if (!previo || c > previo.s) porCarta.set(i, { i, s: c, v, r, q });
    }
  }
  return porCarta;
}

/* Compara el detalle fino del dibujo; devuelve la candidata con su nota `ver`. */
function confirmar(data, w, h, t) {
  let px = data, v = t.v;
  // Si fue la versión de cabeza, giramos el recorte antes de comparar.
  if (refs[t.r].cabeza) {
    px = new Uint8ClampedArray(data.length);
    for (let p = 0, n = w * h; p < n; p++) px.set(data.subarray(p * 4, p * 4 + 4), (n - 1 - p) * 4);
    v = { x: w - t.v.x - t.v.w, y: h - t.v.y - t.v.h, w: t.v.w, h: t.v.h };
  }
  const foto = grisPlano(px, w, h, v.x, v.y, v.w, v.h);
  return { ...t, ver: verificar(foto, t.i), foto, px, caja: v };
}

/* ---------- carga de referencias ---------- */
function preparar({ meta, hojas }) {
  W = meta.ancho; H = meta.alto;
  refs = []; texto = []; logos = [];
  const recorte = (hoja, k) => {
    const out = new Uint8ClampedArray(W * H * 4), x = (k % meta.cols) * W, y = ((k / meta.cols) | 0) * H;
    for (let j = 0; j < H; j++) {
      const ini = ((y + j) * hoja.w + x) * 4;
      out.set(hoja.data.subarray(ini, ini + W * 4), j * W * 4);
    }
    return out;
  };
  const media = (rgba) => {
    const it = integral(rgba, W, H);
    return { g: descriptor(it, 0, 0, W, H, GRUESO), f: descriptor(it, 0, 0, W, H, FINO) };
  };
  const gris = rgba => grisPlano(rgba, W, H, 0, 0, W, H);

  meta.cartas.forEach((carta, i) => {
    const h = (i / meta.porHoja) | 0, k = i % meta.porHoja;
    const img = [recorte(hojas.en[h], k), recorte(hojas.es[h], k)];
    const d = img.map(media);
    refs.push({ i, g: d[0].g, f: [d[0].f, d[1].f] });
    if (HORIZONTALES.includes(carta.id)) {
      const vuelta = img.map(a => {
        const b = new Uint8ClampedArray(a.length), px = W * H;
        for (let p = 0; p < px; p++) b.set(a.subarray(p * 4, p * 4 + 4), (px - 1 - p) * 4);
        return media(b);
      });
      refs.push({ i, g: vuelta[0].g, f: [vuelta[0].f, vuelta[1].f], cabeza: true });
    }
    const logo = (caja, imagenes) => {
      const puntos = puntosDelLogo(caja, meta.silueta), n = puntos.length;
      return { puntos, ref: imagenes.map(a => {
        const v = new Float32Array(n * 3);
        puntos.forEach(([x, y], k) => { for (let c = 0; c < 3; c++) v[c * n + k] = a[(y * W + x) * 4 + c]; });
        return normalizado(v, n);
      }) };
    };
    const L = carta.sello ? logo(carta.sello, img) : null;
    const otra = hojas.contra && hojas.contra[carta.id];
    if (L && otra) L.contra = logo(meta.contra[carta.id], [otra.data, otra.data]);
    logos.push(L);
    const en = gris(img[0]), es = gris(img[1]);
    // Enteros de 16 bits: la mitad de memoria en el teléfono.
    texto.push({ en: Int16Array.from(en, Math.round), es: Int16Array.from(es, Math.round), bloques: bloquesDistintos(en, es) });
  });
}

onmessage = (e) => {
  const m = e.data;
  if (m.tipo === 'preparar') {
    preparar(m);
    postMessage({ tipo: 'listo' });
  } else if (m.tipo === 'carta') {
    postMessage({ tipo: 'carta', id: m.id, res: reconocer(m.recorte, m.pista) });
  }
};
