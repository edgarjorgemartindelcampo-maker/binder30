/* Detector de cartas (Web Worker). Busca rectángulos con la proporción de una carta en cualquier
 * parte de la imagen y de cualquier tamaño: no supone que la página sea de 3×3 ni que esté llena.
 * Solo propone; el que decide si es una carta del 30 es motor.js. */
'use strict';

const PROPORCIONES = [63 / 88 * 0.95, 63 / 88, 63 / 88 * 1.06]; // ancho / alto, con algo de perspectiva
const MINIMO = 0.16;            // nota mínima de un rectángulo (0 a 1)
const MAXIMAS = 36;

/* Cuánto está girada la imagen (radianes), según hacia dónde apuntan los bordes fuertes. */
function inclinacion(d, w, h) {
  const hist = new Float64Array(90);
  const gris = (x, y) => { const p = (y * w + x) * 4; return d[p] + 2 * d[p + 1] + d[p + 2]; };
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const gx = gris(x + 1, y - 1) + 2 * gris(x + 1, y) + gris(x + 1, y + 1) - gris(x - 1, y - 1) - 2 * gris(x - 1, y) - gris(x - 1, y + 1);
      const gy = gris(x - 1, y + 1) + 2 * gris(x, y + 1) + gris(x + 1, y + 1) - gris(x - 1, y - 1) - 2 * gris(x, y - 1) - gris(x + 1, y - 1);
      const m = Math.abs(gx) + Math.abs(gy);
      if (m < 480) continue;
      let a = Math.atan2(gy, gx) * 180 / Math.PI;
      a = ((a % 90) + 135) % 90; // 45 = derecho
      hist[a | 0] += m;
    }
  }
  const suave = k => hist[(k + 89) % 90] + 2 * hist[k % 90] + hist[(k + 1) % 90];
  let mejor = 45;
  for (let k = 22; k <= 68; k++) if (suave(k) > suave(mejor)) mejor = k;
  const a = suave(mejor - 1), b = suave(mejor), c = suave(mejor + 1), den = a - 2 * b + c;
  const fino = den ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0;
  return (mejor + 0.5 + fino - 45) * Math.PI / 180;
}

function enderezar(d, w, h, giro) {
  if (Math.abs(giro) < 0.008) return d;
  const out = new Uint8ClampedArray(d.length), cos = Math.cos(giro), sin = Math.sin(giro), cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x - cx, v = y - cy;
      const sx = Math.round(cx + u * cos - v * sin), sy = Math.round(cy + u * sin + v * cos);
      const q = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
      const p = (sy * w + sx) * 4;
      out[q] = d[p]; out[q + 1] = d[p + 1]; out[q + 2] = d[p + 2];
    }
  }
  return out;
}

/* Bordes verticales y horizontales (ensanchados 2 px) como sumas acumuladas. */
function bordes(d, w, h) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = (y * w + x) * 4;
      let a = 0, b = 0;
      for (let c = 0; c < 3; c++) {
        a = Math.max(a, Math.abs(d[p + c + 4] - d[p + c - 4]));
        b = Math.max(b, Math.abs(d[p + c + w * 4] - d[p + c - w * 4]));
      }
      gx[y * w + x] = Math.min(1, a / 60); gy[y * w + x] = Math.min(1, b / 60);
    }
  }
  const col = new Float32Array(w * (h + 1)), fil = new Float32Array((w + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      let v = gx[k], u = gy[k];
      for (let e = 1; e <= 2; e++) {
        const peso = e === 1 ? 0.85 : 0.6;
        if (x >= e) v = Math.max(v, gx[k - e] * peso);
        if (x + e < w) v = Math.max(v, gx[k + e] * peso);
        if (y >= e) u = Math.max(u, gy[k - e * w] * peso);
        if (y + e < h) u = Math.max(u, gy[k + e * w] * peso);
      }
      col[k + w] = col[k] + v;
      fil[y * (w + 1) + x + 1] = fil[y * (w + 1) + x] + u;
    }
  }
  return { col, fil };
}

function detectar(d, w, h) {
  const giro = inclinacion(d, w, h);
  const { col, fil } = bordes(enderezar(d, w, h, giro), w, h);
  const vistos = new Map();

  /* Un lado se mide en 3 tramos y cada tramo puede estar corrido: así aguanta la perspectiva. */
  const vertical = (x, y0, tramo, k) => {
    let s = 0;
    for (let t = 0; t < 3; t++) {
      const a = (y0 + t * tramo) * w, b = a + tramo * w;
      let m = col[b + x] - col[a + x];
      for (let e = -2 * k; e <= 2 * k; e += k) if (e && x + e >= 0 && x + e < w) m = Math.max(m, col[b + x + e] - col[a + x + e]);
      s += m;
    }
    return s / (3 * tramo);
  };
  const horizontal = (y, x0, tramo, k) => {
    let s = 0;
    for (let t = 0; t < 3; t++) {
      const a = x0 + t * tramo, b = a + tramo;
      let base = y * (w + 1), m = fil[base + b] - fil[base + a];
      for (let e = -2 * k; e <= 2 * k; e += k) {
        if (!e || y + e < 0 || y + e >= h) continue;
        base = (y + e) * (w + 1); m = Math.max(m, fil[base + b] - fil[base + a]);
      }
      s += m;
    }
    return s / (3 * tramo);
  };

  let escala = 0;
  for (let ancho = Math.max(36, w * 0.13); ancho <= w * 0.97; ancho *= 1.085, escala++) {
    const cw = Math.round(ancho), paso = Math.max(2, Math.round(cw * 0.035)), k = Math.max(1, Math.round(cw * 0.03));
    for (const p of PROPORCIONES) {
      const ch = Math.round(cw / p);
      if (ch >= h - 2) continue;
      const my = Math.round(ch * 0.08), ty = Math.floor((ch - 2 * my) / 3), mx = Math.round(cw * 0.08), tx = Math.floor((cw - 2 * mx) / 3);
      for (let y = 1; y + ch < h - 1; y += paso) {
        for (let x = 1; x + cw < w - 1; x += paso) {
          const izq = vertical(x, y + my, ty, k);
          if (izq < 0.08) continue;
          const der = vertical(x + cw, y + my, ty, k);
          if (der < 0.08) continue;
          const arr = horizontal(y, x + mx, tx, k);
          if (arr < 0.08) continue;
          const aba = horizontal(y + ch, x + mx, tx, k);
          if (aba < 0.08) continue;
          const nota = Math.sqrt(Math.sqrt(izq * der * arr * aba));
          if (nota < MINIMO) continue;
          const clave = `${(x + cw / 2) >> 3},${(y + ch / 2) >> 3},${escala}`;
          const previo = vistos.get(clave);
          if (!previo || nota > previo.nota) vistos.set(clave, { x, y, w: cw, h: ch, nota });
        }
      }
    }
  }

  // Se quitan las repetidas; a igualdad se prefiere el borde de fuera (la carta, no su marco interior).
  const orden = [...vistos.values()].map(c => ({ ...c, valor: c.nota * Math.pow(c.w, 0.18) })).sort((a, b) => b.valor - a.valor);
  const elegidas = [];
  for (const c of orden) {
    if (elegidas.length >= MAXIMAS) break;
    const repetida = elegidas.some(e => {
      const ix = Math.max(0, Math.min(c.x + c.w, e.x + e.w) - Math.max(c.x, e.x));
      const iy = Math.max(0, Math.min(c.y + c.h, e.y + e.h) - Math.max(c.y, e.y));
      const inter = ix * iy, union = c.w * c.h + e.w * e.h - inter;
      if (inter / union > 0.4) return true;
      const r = c.w / e.w;
      return r > 0.75 && r < 1.33 && Math.hypot(c.x + c.w / 2 - e.x - e.w / 2, c.y + c.h / 2 - e.y - e.h / 2) < 0.3 * Math.min(c.w, e.w);
    });
    if (!repetida) elegidas.push(c);
  }
  // De vuelta a las coordenadas de la imagen sin enderezar.
  const cos = Math.cos(giro), sin = Math.sin(giro);
  return {
    giro,
    cajas: elegidas.map(c => {
      const u = c.x + c.w / 2 - w / 2, v = c.y + c.h / 2 - h / 2;
      return { cx: w / 2 + u * cos - v * sin, cy: h / 2 + u * sin + v * cos, w: c.w, h: c.h, nota: c.nota };
    }),
  };
}

onmessage = e => {
  const { id, data, w, h } = e.data;
  const t0 = performance.now();
  postMessage({ id, ...detectar(data, w, h), ms: performance.now() - t0 });
};
