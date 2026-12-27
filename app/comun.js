/* Recortes, lectores en paralelo, detector y carga de referencias. */
'use strict';

const VERSION = '2';                                   // súbela al cambiar los scripts (evita copias viejas)
const DISPOSICIONES = { '3x3': [3, 3], '4x3': [4, 3], '2x2': [2, 2], '1x1': [1, 1] };
const MARGEN = 0.17, RECORTE_W = 248, RECORTE_H = 346;

const lienzoRecorte = document.createElement('canvas');
lienzoRecorte.width = RECORTE_W; lienzoRecorte.height = RECORTE_H;

/* Recorta una carta {cx, cy, w, h, giro} (en pixeles de la fuente), con margen y enderezada. */
function recortarCarta(fuente, caja) {
  const g = lienzoRecorte.getContext('2d', { willReadFrequently: true });
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#808080';
  g.fillRect(0, 0, RECORTE_W, RECORTE_H);
  g.translate(RECORTE_W / 2, RECORTE_H / 2);
  g.scale(RECORTE_W / (caja.w * (1 + 2 * MARGEN)), RECORTE_H / (caja.h * (1 + 2 * MARGEN)));
  g.rotate(-caja.giro);
  g.translate(-caja.cx, -caja.cy);
  g.drawImage(fuente, 0, 0);
  return { data: g.getImageData(0, 0, RECORTE_W, RECORTE_H).data, w: RECORTE_W, h: RECORTE_H };
}

async function crearTrabajador(base, archivo) {
  const url = `${base}${archivo}?v=${VERSION}`;
  try { return new Worker(url); }
  catch (e) {
    const texto = await (await fetch(url)).text();
    return new Worker(URL.createObjectURL(new Blob([texto], { type: 'text/javascript' })));
  }
}

/* Varios lectores en paralelo; cada uno atiende una carta a la vez. */
async function crearLector(base, meta, hojas) {
  const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
  const libres = [];
  let turno = 0;
  for (let i = 0; i < n; i++) {
    const m = await crearTrabajador(base, 'motor.js');
    await new Promise((ok, mal) => {
      m.onerror = e => mal(new Error(e.message));
      m.onmessage = () => ok();
      m.postMessage({ tipo: 'preparar', meta, hojas });
    });
    libres.push(m);
  }
  return {
    n,
    libres: () => libres.length,
    leer(recorte, pista) {
      const m = libres.pop(), id = ++turno;
      return new Promise((ok, mal) => {
        m.onmessage = e => { libres.push(m); ok(e.data.res); };
        m.onerror = e => { libres.push(m); mal(new Error(e.message)); };
        m.postMessage({ tipo: 'carta', id, recorte, pista });
      });
    },
  };
}

/* El detector va en su propio trabajador para no frenar el seguimiento. */
async function crearDetector(base) {
  const m = await crearTrabajador(base, 'detector.js');
  let ocupado = false, turno = 0;
  return {
    ocupado: () => ocupado,
    detectar(data, w, h) {
      ocupado = true;
      return new Promise((ok, mal) => {
        m.onmessage = e => { ocupado = false; ok(e.data); };
        m.onerror = e => { ocupado = false; mal(new Error(e.message)); };
        m.postMessage({ id: ++turno, data, w, h });
      });
    },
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
