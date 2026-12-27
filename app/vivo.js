/* Seguimiento en vivo, carta por carta.
 *
 * Cada carta que aparece tiene su propia "pista": un recuadro que se sigue cuadro por cuadro
 * comparando la imagen consigo misma (barato), mientras el detector y los lectores trabajan aparte.
 * Así el precio se queda pegado a la carta aunque se mueva el teléfono, y no hace falta quedarse quieto.
 *
 * Coordenadas: las pistas viven en la imagen de análisis (ANCHO pixeles de ancho). */
'use strict';

const ANCHO = 320;                       // ancho de la imagen de análisis
const PROPORCION = 88 / 63;              // alto / ancho de una carta
const TW = 18, TH = 25;                  // puntos con los que se sigue cada carta
const SEGURA = 0.6;                      // `ver` con el que una sola lectura basta
const PERDIDA_CARTA = 500, PERDIDA_OTRA = 250; // ms sin encontrarla antes de soltarla
const PISTAS_MAX = 44;

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.cx + a.w / 2, b.cx + b.w / 2) - Math.max(a.cx - a.w / 2, b.cx - b.w / 2));
  const iy = Math.max(0, Math.min(a.cy + a.h / 2, b.cy + b.h / 2) - Math.max(a.cy - a.h / 2, b.cy - b.h / 2));
  return ix * iy / (a.w * a.h + b.w * b.h - ix * iy);
}
const dentro = (p, c) => Math.abs(p.cx - c.cx) < c.w / 2 && Math.abs(p.cy - c.cy) < c.h / 2;
const mediana = v => { const o = [...v].sort((a, b) => a - b); return o.length ? o[o.length >> 1] : 0; };

class Escaner {
  constructor(lector, detector, ids) {
    this.lector = lector; this.detector = detector; this.ids = ids;
    this.lienzo = document.createElement('canvas');
    this.reiniciar();
  }

  reiniciar() {
    this.pistas = []; this.gris = null; this.turno = this.turno || 0;
    this.ultDeteccion = -1e9; this.ultAdivina = -1e9; this.giro = 0;
    this.brusco = -1e9;                    // último instante de movimiento brusco (cambio de hoja)
    this.velocidad = [0, 0];               // movimiento sostenido (el temblor se cancela solo)
    this.epoca = (this.epoca || 0) + 1;    // para ignorar respuestas de antes del reinicio
  }

  /* Un cuadro de la cámara: seguir lo que ya hay, buscar cartas nuevas y mandar a leer. */
  paso(fuente, vw, vh, ahora) {
    const k = ANCHO / vw, W = ANCHO, H = Math.round(vh * k);
    if (this.lienzo.width !== W || this.lienzo.height !== H) { this.lienzo.width = W; this.lienzo.height = H; this.reiniciar(); }
    this.k = k; this.W = W; this.H = H;
    const g = this.lienzo.getContext('2d', { willReadFrequently: true });
    g.drawImage(fuente, 0, 0, W, H);
    const rgba = g.getImageData(0, 0, W, H).data;
    const dt = this.tiempo === undefined ? 0 : Math.min(200, ahora - this.tiempo);
    this.tiempo = ahora;
    this.gris = this.aGris(rgba);
    this.seguir(dt);
    if (!this.detector.ocupado() && ahora - this.ultDeteccion >= 140) this.buscar(rgba, ahora);
    this.adivinar(ahora);
    this.despachar(fuente, ahora);
    this.limpiar();
  }

  /* Gris suavizado (3×3): el seguimiento no debe brincar por el ruido del sensor. */
  aGris(d) {
    const W = this.W, H = this.H, a = new Float32Array(W * H), out = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) a[i] = (d[i * 4] + 2 * d[i * 4 + 1] + d[i * 4 + 2]) / 4;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      out[i] = (a[i - W - 1] + a[i - W] + a[i - W + 1] + a[i - 1] + a[i] + a[i + 1] + a[i + W - 1] + a[i + W] + a[i + W + 1]) / 9;
    }
    return out;
  }

  /* ---------- seguimiento ---------- */
  muestrear(gris, cx, cy, w, h, out) {
    const W = this.W, H = this.H;
    let suma = 0;
    for (let j = 0; j < TH; j++) {
      let y = (cy + ((j + 0.5) / TH - 0.5) * h * 0.94 + 0.5) | 0;
      y = y < 0 ? 0 : y >= H ? H - 1 : y;
      for (let i = 0; i < TW; i++) {
        let x = (cx + ((i + 0.5) / TW - 0.5) * w * 0.94 + 0.5) | 0;
        x = x < 0 ? 0 : x >= W ? W - 1 : x;
        const v = gris[y * W + x];
        out[j * TW + i] = v; suma += v;
      }
    }
    return suma / (TW * TH);
  }

  plantilla(gris, p) {
    const t = new Float32Array(TW * TH), media = this.muestrear(gris, p.cx, p.cy, p.w, p.h, t);
    let norma = 0;
    for (let i = 0; i < t.length; i++) { t[i] -= media; norma += t[i] * t[i]; }
    const inv = norma > t.length * 4 ? 1 / Math.sqrt(norma) : 0; // liso: no hay de dónde agarrarse
    for (let i = 0; i < t.length; i++) t[i] *= inv;
    return t;
  }

  parecido(t, cx, cy, w, h) {
    const s = this.tmp || (this.tmp = new Float32Array(TW * TH));
    const media = this.muestrear(this.gris, cx, cy, w, h, s);
    let punto = 0, norma = 0;
    for (let i = 0; i < s.length; i++) { const v = s[i] - media; punto += v * t[i]; norma += v * v; }
    return norma > 1 ? punto / Math.sqrt(norma) : 0;
  }

  /* Busca la carta cerca de donde estaba; devuelve {nota, cx, cy, escala}. */
  localizar(p, radio, paso) {
    const t = p.plantilla, x0 = p.cx + p.vx, y0 = p.cy + p.vy;
    let nota = this.parecido(t, x0, y0, p.w, p.h), mx = x0, my = y0;
    const probar = (x, y) => { const v = this.parecido(t, x, y, p.w, p.h); if (v > nota) { nota = v; mx = x; my = y; } };
    const enSitio = this.parecido(t, p.cx, p.cy, p.w, p.h);
    if (enSitio > nota) { nota = enSitio; mx = p.cx; my = p.cy; }
    if (nota < 0.97) {
      const bx = x0, by = y0;
      for (let dy = -radio; dy <= radio; dy += paso) for (let dx = -radio; dx <= radio; dx += paso) probar(bx + dx, by + dy);
      for (let salto = paso >> 1; salto >= 1; salto >>= 1) {
        const ax = mx, ay = my;
        for (let dy = -salto; dy <= salto; dy += salto) for (let dx = -salto; dx <= salto; dx += salto) if (dx || dy) probar(ax + dx, ay + dy);
      }
    }
    let escala = 1;
    for (const e of [0.975, 1.025]) {
      const v = this.parecido(t, mx, my, p.w * e, p.h * e);
      if (v > nota + 0.004) { nota = v; escala = e; }
    }
    // Ajuste de medio pixel: evita que el recuadro tiemble.
    const ancho = p.w * escala, alto = p.h * escala;
    const fino = (a, b, c) => { const den = a - 2 * b + c; return den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0; };
    const sx = fino(this.parecido(t, mx - 1, my, ancho, alto), nota, this.parecido(t, mx + 1, my, ancho, alto));
    const sy = fino(this.parecido(t, mx, my - 1, ancho, alto), nota, this.parecido(t, mx, my + 1, ancho, alto));
    return { nota, cx: mx + sx, cy: my + sy, escala };
  }

  seguir(dt) {
    const halladas = [], perdidas = [];
    for (const p of this.pistas) {
      const fresca = p.fresca || p.perdida > 0;
      const r = this.localizar(p, fresca ? 24 : 10, fresca ? 4 : 2);
      p.nota = r.nota;
      // Una vez perdida, para volver a engancharse tiene que parecerse mucho: las cartas comparten
      // diseño y podría agarrarse de la que quedó en su lugar al pasar la hoja.
      const estaba = p.perdida > 0;
      if (r.nota >= (estaba ? 0.76 : 0.6)) {
        if (estaba) p.reintento = 0;                 // y se vuelve a leer para confirmar que es la misma
        const dx = r.cx - p.cx, dy = r.cy - p.cy;
        halladas.push({ dx, dy, escala: r.escala });
        p.vx = p.fresca ? 0 : dx * 0.6; p.vy = p.fresca ? 0 : dy * 0.6;
        p.cx = r.cx; p.cy = r.cy; p.w *= r.escala; p.h *= r.escala;
        p.perdida = 0; p.fresca = false;
        // La luz y el ángulo cambian poco a poco: la muestra se va renovando.
        if (r.nota < 0.86 && r.nota > 0.74) p.plantilla = this.plantilla(this.gris, p);
      } else perdidas.push(p);
    }
    // Las que no se encontraron (reflejo, borrón) se mueven como el resto.
    const dx = mediana(halladas.map(h => h.dx)), dy = mediana(halladas.map(h => h.dy));
    for (const p of perdidas) { p.perdida += dt || 1; p.cx += dx; p.cy += dy; p.vx = p.vy = 0; p.fresca = false; }
    // Cambio de hoja o barrido: las cartas corren seguido hacia un lado o casi todas se pierden de golpe.
    const cartas = this.pistas.filter(p => p.estado === 'carta');
    if (dt) this.velocidad = this.velocidad.map((v, i) => v + ([dx, dy][i] / dt - v) * Math.min(1, dt / 100));
    if (Math.hypot(...this.velocidad) > 0.32 || cartas.length > 2 && cartas.filter(p => p.perdida).length > cartas.length * 0.75) {
      this.brusco = this.tiempo;
      for (const p of cartas) p.reintento = 0;
    }
  }

  nueva(cx, cy, w, h, giro, nota, origen) {
    const p = {
      id: ++this.turno, cx, cy, w, h, giro, puntaje: nota, origen, vx: 0, vy: 0, perdida: 0, fresca: true,
      estado: 'nueva', leyendo: false, lecturas: 0, intentos: 0, fallos: 0, reintento: 0, hay: false,
      votos: {}, veces: {}, logo: {}, sellos: {}, idioma: { en: 0, es: 0 }, carta: null, top: [], lectura: null, manual: null, v: 0,
      forma: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]],   // esquinas, en anchos y altos de carta
    };
    p.plantilla = this.plantilla(this.gris, p);
    this.pistas.push(p);
    return p;
  }

  /* ---------- búsqueda de cartas nuevas ---------- */
  buscar(rgba, ahora) {
    this.ultDeteccion = ahora;
    const enviado = this.gris, epoca = this.epoca;
    this.detector.detectar(new Uint8ClampedArray(rgba), this.W, this.H).then(r => {
      if (epoca !== this.epoca) return;
      // Si el teléfono giró un poco, los recuadros giran igual (sin esperar a releer cada carta).
      const d = r.giro - this.giro;
      if (Math.abs(d) < 0.15) for (const p of this.pistas) p.giro += d;
      this.giro = r.giro;
      this.integrar(r.cajas, r.giro, enviado);
    }).catch(() => { });
  }

  anchoComun() {
    return mediana(this.pistas.filter(p => p.estado === 'carta').map(p => p.w));
  }

  integrar(cajas, giro, enviado) {
    const ancho = this.anchoComun();
    for (const c of cajas) {
      if (ancho && (c.w < ancho * 0.75 || c.w > ancho * 1.3)) continue;
      const caja = { cx: c.cx, cy: c.cy, w: c.w, h: c.w * PROPORCION };
      const ya = this.pistas.find(p => p.estado === 'carta' || p.estado === 'duda'
        ? iou(p, caja) > 0.25 || dentro(caja, p)
        : iou(p, caja) > 0.65);
      if (ya) continue;
      // La muestra se toma del cuadro en el que se detectó; el seguimiento la trae al presente.
      const actual = this.gris;
      this.gris = enviado;
      this.nueva(caja.cx, caja.cy, caja.w, caja.h, giro, c.nota, 'detector');
      this.gris = actual;
    }
  }

  /* Alrededor de una carta leída suele haber otras, aunque sus bordes no se vean bien. */
  vecinas(p) {
    const cos = Math.cos(p.giro), sin = Math.sin(p.giro);
    for (const [u, v] of [[1.08, 0], [-1.08, 0], [0, 1.06], [0, -1.06]]) {
      const cx = p.cx + u * p.w * cos - v * p.h * sin, cy = p.cy + u * p.w * sin + v * p.h * cos;
      if (cx < p.w * 0.35 || cy < p.h * 0.35 || cx > this.W - p.w * 0.35 || cy > this.H - p.h * 0.35) continue;
      if (this.pistas.some(q => Math.hypot(q.cx - cx, q.cy - cy) < p.w * 0.3 && q.w > p.w * 0.75 && q.w < p.w * 1.3)) continue;
      this.nueva(cx, cy, p.w, p.h, p.giro, 0.1, 'vecina');
    }
  }

  /* Sin nada que leer, se prueba en el centro: una carta sola con poco contraste. */
  adivinar(ahora) {
    if (ahora - this.ultAdivina < 500) return;
    if (this.pistas.some(p => p.estado === 'carta' || p.estado === 'duda' || p.estado === 'nueva' || p.leyendo)) return;
    this.ultAdivina = ahora;
    const w = this.W * [0.52, 0.74, 0.36][this.turno % 3], h = w * PROPORCION;
    if (h > this.H) return;
    this.nueva(this.W / 2, this.H / 2, w, h, this.giro, 0.05, 'centro');
  }

  /* ---------- lectura ---------- */
  despachar(fuente, ahora) {
    const ancho = this.anchoComun();
    while (this.lector.libres() > 0) {
      let mejor = null, val = 0;
      for (const p of this.pistas) {
        if (p.leyendo || p.perdida > 0 || p.reintento > ahora || p.manual) continue;
        // Las ya leídas se releen seguido (es barato): así las esquinas siguen el ángulo de la cámara.
        let v = p.estado === 'duda' ? 40 : p.estado === 'nueva' ? 30 + 10 * p.puntaje : p.estado === 'carta' ? (p.lecturas < 3 ? 20 : 8) : 10 - Math.min(9, p.intentos);
        if (ancho && p.estado !== 'carta' && p.w > ancho * 0.85 && p.w < ancho * 1.18) v += 5;
        if (v > val) { val = v; mejor = p; }
      }
      if (!mejor) return;
      const p = mejor, k = this.k, epoca = this.epoca;
      const caja = { cx: p.cx / k, cy: p.cy / k, w: p.w / k, h: p.h / k, giro: p.giro };
      const recorte = recortarCarta(fuente, caja);
      p.leyendo = true; p.enviada = ahora;
      this.lector.leer(recorte, p.lectura).then(r => {
        p.leyendo = false;
        if (epoca === this.epoca && this.pistas.includes(p)) this.leido(p, r, recorte);
      }).catch(e => { p.leyendo = false; if (this.alFallar) this.alFallar(e); });
    }
  }

  leido(p, r, recorte) {
    const ahora = this.tiempo;
    p.lecturas++;
    p.hay = r.hay;
    p.top = r.top;
    p.ultima = { ver: r.ver, score: r.score, lang: r.lang };
    p.recorte = recorte;
    if (r.carta === null) {
      p.intentos++;
      if (p.estado === 'carta') {
        // Un reflejo no borra lo leído; solo si además la imagen ya no se parece.
        if (++p.fallos >= 3 && p.nota < 0.85) { p.estado = 'nada'; p.carta = null; p.lectura = null; }
        p.reintento = ahora + 600;
      } else {
        p.estado = 'nada';
        p.reintento = ahora + [250, 600, 1200, 2500, 5000][Math.min(4, p.intentos - 1)];
      }
      if (this.alDudar && r.hay && r.score >= 0.6) this.alDudar(p);
      return;
    }
    const id = this.ids[r.carta];
    if (p.carta && id !== p.carta && r.ver >= SEGURA) { p.votos = {}; p.veces = {}; p.idioma = { en: 0, es: 0 }; p.logo = {}; p.sellos = {}; } // cambió la carta
    p.votos[id] = (p.votos[id] || 0) + r.score;
    p.veces[id] = (p.veces[id] || 0) + 1;
    if (r.lang) p.idioma[r.lang] += r.dif;
    if (r.sellos) {
      // Un reflejo puede tapar el logo en una lectura: se juzga con la lectura donde mejor se vio.
      const antes = p.sellos[id], s = p.sellos[id] = antes && Math.max(...antes) >= Math.max(...r.sellos) ? antes : r.sellos;
      p.logo[id] = s[1] > s[0] + 0.048 ? 0 : s[0];          // igual que en motor.js
    }
    p.fallos = 0; p.intentos = 0;
    p.leidaEn = p.enviada;
    const gana = Object.keys(p.votos).sort((a, b) => p.votos[b] - p.votos[a])[0];
    const antes = p.estado;
    if (r.ver >= SEGURA || p.veces[gana] >= 2) { p.estado = 'carta'; p.carta = gana; }
    else if (antes !== 'carta') p.estado = 'duda';

    // El lector sabe dónde quedaron las esquinas: se corrige el recuadro. Se miden respecto al recorte,
    // y la carta pudo moverse mientras tanto, así que se aplican como diferencia.
    const f = r.forma, cos = Math.cos(p.giro), sin = Math.sin(p.giro);
    const mx = (f[0][0] + f[1][0] + f[2][0] + f[3][0]) / 4, my = (f[0][1] + f[1][1] + f[2][1] + f[3][1]) / 4;
    const escala = (f[1][0] - f[0][0] + f[2][0] - f[3][0]) / 2;
    const u = mx * p.w, v = my * p.h;
    p.cx += u * cos - v * sin; p.cy += u * sin + v * cos;
    p.w *= escala; p.h = p.w * PROPORCION;
    p.forma = f.map(([x, y]) => [(x - mx) / escala, (y - my) / escala]);
    p.plantilla = this.plantilla(this.gris, p);
    // Con la carta enderezada la posición se mide respecto a sus lados; sin enderezar, ya quedó centrada.
    p.lectura = r.pista.recta ? r.pista : { r: r.pista.r, s: 1, dx: 0, dy: 0, top: r.pista.top };
    p.reintento = ahora + (p.estado === 'duda' ? 0 : p.lecturas < 3 ? 200 : 350);
    if (this.alDudar && (r.ver < SEGURA || !r.lang)) this.alDudar(p);

    if (p.estado !== 'carta') return;
    // Fuera lo que estorba: recuadros encimados (marco interior, restos de la detección).
    const encima = o => o !== p && (iou(o, p) > 0.25 || dentro(o, p) || dentro(p, o) && o.estado !== 'carta');
    if (this.pistas.some(o => encima(o) && o.estado === 'carta' && (o.manual || o.ultima.ver > r.ver + 0.05))) {
      this.pistas = this.pistas.filter(o => o !== p);    // ya había una mejor en ese lugar
      return;
    }
    this.pistas = this.pistas.filter(o => {
      if (!encima(o)) return true;
      if (o.estado === 'carta') p.id = Math.min(p.id, o.id); // es la misma carta: conserva su identidad
      return false;
    });
    if (antes !== 'carta') this.vecinas(p);
  }

  limpiar() {
    this.pistas = this.pistas.filter(p => {
      const fuera = p.cx < -p.w * 0.1 || p.cy < -p.h * 0.1 || p.cx > this.W + p.w * 0.1 || p.cy > this.H + p.h * 0.1;
      if (fuera) return false;
      if (p.origen === 'centro' && p.estado === 'nada') return false;
      return p.perdida <= (p.estado === 'carta' ? PERDIDA_CARTA : PERDIDA_OTRA);
    });
    if (this.pistas.length > PISTAS_MAX) {
      const sobran = this.pistas.filter(p => p.estado === 'nada' && !p.leyendo).sort((a, b) => b.intentos - a.intentos).slice(0, this.pistas.length - PISTAS_MAX);
      this.pistas = this.pistas.filter(p => !sobran.includes(p));
    }
  }

  /* Cartas reconocidas que se están viendo. */
  visibles() { return this.pistas.filter(p => p.estado === 'carta'); }

  /* Recuadro de una pista en pixeles de la cámara. */
  caja(p) { return { cx: p.cx / this.k, cy: p.cy / this.k, w: p.w / this.k, h: p.h / this.k, giro: p.giro }; }

  /* Sus 4 esquinas en pixeles de la cámara, respecto a su centro. */
  contorno(p) {
    const cos = Math.cos(p.giro), sin = Math.sin(p.giro), w = p.w / this.k, h = p.h / this.k;
    return p.forma.map(([x, y]) => [x * w * cos - y * h * sin, x * w * sin + y * h * cos]);
  }
}
