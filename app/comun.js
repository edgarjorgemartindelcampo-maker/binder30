/* Geometría de la guía, recortes y carga de referencias. La usan la app y el banco de pruebas. */
'use strict';

const DISPOSICIONES = { '3x3': [3, 3], '4x3': [4, 3], '2x2': [2, 2], '1x1': [1, 1] };
const MARGEN = 0.14, RECORTE_W = 248, RECORTE_H = 346;

/* ---------- encontrar la página ----------
 * Los bordes de las cartas forman una rejilla. Se busca el giro, el tamaño, la separación y la posición
 * que mejor coinciden con los bordes de la imagen. Así no hay que acomodar la página en una guía. */
const lienzoMalla = document.createElement('canvas');
const SEPARACIONES = [2, 3.5, 5, 7, 9, 12]; // mm entre cartas vecinas

function bordes(fuente, vw, vh) {
  const k = 320 / vw, w = 320, h = Math.round(vh * k);
  lienzoMalla.width = w; lienzoMalla.height = h;
  const g = lienzoMalla.getContext('2d', { willReadFrequently: true });
  g.drawImage(fuente, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, gris = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gris[i] = d[i * 4] + 2 * d[i * 4 + 1] + d[i * 4 + 2];
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    gx[i] = Math.min(160, Math.abs(gris[i + 1] - gris[i - 1]) / 4);
    gy[i] = Math.min(160, Math.abs(gris[i + w] - gris[i - w]) / 4);
  }
  return { gx, gy, w, h, k };
}

/* Suma de bordes a lo largo de líneas inclinadas `t` (tangente del giro). */
function proyectar({ gx, gy, w, h }, t) {
  const px = new Float32Array(w), py = new Float32Array(h), cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y += 2) {
    const corr = Math.round(-t * (y - cy));
    for (let x = 0; x < w; x++) { const xx = x + corr; if (xx >= 0 && xx < w) px[x] += gx[y * w + xx]; }
  }
  for (let x = 0; x < w; x += 2) {
    const corr = Math.round(t * (x - cx));
    for (let y = 0; y < h; y++) { const yy = y + corr; if (yy >= 0 && yy < h) py[y] += gy[yy * w + x]; }
  }
  for (let x = 0; x < w; x++) px[x] /= h / 2;
  for (let y = 0; y < h; y++) py[y] /= w / 2;
  return { px, py };
}

const nitidez = ({ px, py }) => px.reduce((s, v) => s + v * v, 0) + py.reduce((s, v) => s + v * v, 0);

/* Tolera un par de pixeles de error en cada borde. */
function ensanchar(p) {
  return p.map((v, i) => Math.max(v, 0.85 * Math.max(p[i - 1] || 0, p[i + 1] || 0), 0.55 * Math.max(p[i - 2] || 0, p[i + 2] || 0)));
}

/* Mejor posición en un eje: n cartas de `lado` pixeles separadas `sep`.
 * Cada carta debe tener sus dos bordes y dibujo por dentro: así la rejilla no se corre hacia la
 * mesa vacía (la raíz castiga mucho un borde que no está). `acum` es la suma acumulada de `p`. */
function eje(p, acum, n, lado, sep) {
  const total = n * lado + (n - 1) * sep, holgura = lado * 0.08, N = p.length;
  const en = i => Math.max(0, Math.min(N, Math.round(i)));
  let mejor = { v: -1, o: 0 };
  for (let o = Math.floor(-holgura); o <= N - total + holgura; o++) {
    let s = 0, borde = 0;
    for (let i = 0; i < n; i++) {
      const a = o + i * (lado + sep), v1 = p[Math.round(a)] || 0, v2 = p[Math.round(a + lado)] || 0;
      const x0 = en(a + lado * 0.1), x1 = en(a + lado * 0.9);
      const dentro = x1 > x0 ? (acum[x1] - acum[x0]) / (x1 - x0) : 0;
      s += Math.sqrt(v1) + Math.sqrt(v2) + 2 * Math.sqrt(dentro);
      borde += v1 + v2;
    }
    s /= 4 * n;
    if (s > mejor.v) mejor = { v: s, o, borde: borde / (2 * n) };
  }
  return mejor;
}

function acumulada(p) {
  const a = new Float32Array(p.length + 1);
  for (let i = 0; i < p.length; i++) a[i + 1] = a[i] + p[i];
  return a;
}

/* Devuelve {celdas, giro, fuerza}. Las celdas van en coordenadas ya enderezadas (ver recortar). */
function localizar(fuente, disposicion, vw, vh) {
  const [cols, filas] = DISPOSICIONES[disposicion];
  const b = bordes(fuente, vw, vh);
  let giro = 0, proy = null, mejorN = -1;
  for (const g of [0, -1.5, 1.5, -3, 3, -4.5, 4.5, -6, 6]) {
    const pr = proyectar(b, Math.tan(g * Math.PI / 180)), n = nitidez(pr) * (g === 0 ? 1.01 : 1);
    if (n > mejorN) { mejorN = n; proy = pr; giro = g; }
  }
  const px = ensanchar(proy.px), py = ensanchar(proy.py);
  const ax = acumulada(proy.px), ay = acumulada(proy.py);
  const media = (px.reduce((s, v) => s + v, 0) / px.length + py.reduce((s, v) => s + v, 0) / py.length) / 2;
  const ajuste = Math.min(b.w / (cols * 63 + (cols - 1) * 5), b.h / (filas * 88 + (filas - 1) * 5));
  let mejor = null;
  for (let f = 0.55; f <= 1.04; f += 0.012) {
    const k = ajuste * f;
    let X = null, Y = null;
    for (const sep of SEPARACIONES) {
      if (cols > 1 || !X) { const r = eje(px, ax, cols, 63 * k, sep * k); if (!X || r.v > X.v) X = { ...r, sep }; }
      if (filas > 1 || !Y) { const r = eje(py, ay, filas, 88 * k, sep * k); if (!Y || r.v > Y.v) Y = { ...r, sep }; }
    }
    const nota = (X.v + Y.v) * (1 + 0.12 * f); // entre dos parecidas, la que llena más la imagen
    if (!mejor || nota > mejor.nota) mejor = { nota, k, X, Y };
  }
  const { k, X, Y } = mejor, e = 1 / b.k;
  const celdas = [];
  for (let f = 0; f < filas; f++) for (let c = 0; c < cols; c++) {
    celdas.push({ x: (X.o + c * (63 + X.sep) * k) * e, y: (Y.o + f * (88 + Y.sep) * k) * e, w: 63 * k * e, h: 88 * k * e });
  }
  return { celdas, giro: giro * Math.PI / 180, fuerza: (X.borde + Y.borde) / 2 / (media || 1) };
}

const lienzoRecorte = document.createElement('canvas');
lienzoRecorte.width = RECORTE_W; lienzoRecorte.height = RECORTE_H;

/* Recorta cada bolsillo (con margen), enderezando el giro. */
function recortar(fuente, malla, vw, vh) {
  const g = lienzoRecorte.getContext('2d', { willReadFrequently: true });
  return malla.celdas.map(c => {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#808080';
    g.fillRect(0, 0, RECORTE_W, RECORTE_H);
    const x = c.x - c.w * MARGEN, y = c.y - c.h * MARGEN, w = c.w * (1 + 2 * MARGEN), h = c.h * (1 + 2 * MARGEN);
    const kx = RECORTE_W / w, ky = RECORTE_H / h;
    g.setTransform(kx, 0, 0, ky, -x * kx, -y * ky);
    g.translate(vw / 2, vh / 2); g.rotate(-malla.giro); g.translate(-vw / 2, -vh / 2);
    g.drawImage(fuente, 0, 0, vw, vh);
    return { data: g.getImageData(0, 0, RECORTE_W, RECORTE_H).data, w: RECORTE_W, h: RECORTE_H };
  });
}

/* Varios lectores en paralelo: cada uno toma una parte de los bolsillos. */
async function crearLector(base, meta, hojas) {
  const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
  const pendientes = new Map();
  let turno = 0;
  const motores = [];
  for (let i = 0; i < n; i++) {
    let m;
    try { m = new Worker(base + 'motor.js'); }
    catch (e) {
      const texto = await (await fetch(base + 'motor.js')).text();
      m = new Worker(URL.createObjectURL(new Blob([texto], { type: 'text/javascript' })));
    }
    await new Promise((ok, mal) => {
      m.onerror = e => mal(new Error(e.message));
      m.onmessage = () => ok();
      m.postMessage({ tipo: 'preparar', meta, hojas });
    });
    m.onmessage = e => { const p = pendientes.get(e.data.id); if (p) { pendientes.delete(e.data.id); p.ok(e.data); } };
    m.onerror = e => { pendientes.forEach(p => p.mal(new Error(e.message))); pendientes.clear(); };
    motores.push(m);
  }
  return async function leer(recortes, pistas, preciso) {
    const t0 = performance.now();
    const partes = await Promise.all(motores.map((m, i) => new Promise((ok, mal) => {
      const id = ++turno, mios = recortes.map((_, k) => k).filter(k => k % n === i);
      if (!mios.length) return ok({ mios, res: [] });
      pendientes.set(id, { ok: d => ok({ mios, res: d.res }), mal });
      m.postMessage({ tipo: 'pagina', id, preciso, recortes: mios.map(k => recortes[k]), pistas: mios.map(k => pistas && pistas[k]) });
    })));
    const res = new Array(recortes.length);
    for (const p of partes) p.mios.forEach((k, j) => { res[k] = p.res[j]; });
    return { res, ms: performance.now() - t0 };
  };
}

/* Descarga catálogo, precios y mosaicos; devuelve el mensaje que necesita el motor. */
async function cargarReferencias(base, avance) {
  const json = async n => { const r = await fetch(base + n); if (!r.ok) throw new Error(n + ' ' + r.status); return r.json(); };
  const [meta, precios] = await Promise.all([json('cartas.json'), json('precios.json')]);
  const nHojas = Math.ceil(meta.cartas.length / meta.porHoja);
  let hechas = 0;
  const urls = { en: [], es: [] };          // para mostrar las imágenes en "Mi binder"
  const pixeles = async nombre => {
    const r = await fetch(base + nombre);
    if (!r.ok) throw new Error(nombre + ' ' + r.status);
    const blob = await r.blob();
    if (nombre.startsWith('ref-')) urls[nombre.slice(4, 6)].push(URL.createObjectURL(blob));
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0); bmp.close();
    const d = g.getImageData(0, 0, c.width, c.height);
    c.width = c.height = 1; // libera memoria en iPhone
    return { data: d.data, w: d.width };
  };
  const hoja = async nombre => {
    const h = await pixeles(nombre);
    if (avance) avance(++hechas, nHojas * 2);
    return h;
  };
  const hojas = { en: [], es: [] };
  for (let h = 0; h < nHojas; h++) for (const l of ['en', 'es']) hojas[l].push(await hoja(`ref-${l}-${h}.jpg`));
  hojas.contra = {};
  for (const id of Object.keys(meta.contra || {})) hojas.contra[id] = await pixeles(`contra-${id}.jpg`);
  return { meta, precios, hojas, urls };
}
