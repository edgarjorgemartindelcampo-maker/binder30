/* Cámara, precios sobre las cartas, páginas del binder, sumas y correcciones. */
'use strict';

const $ = id => document.getElementById(id);
const CLAVE = 'binder30.v1', CLAVE_MUESTRAS = 'binder30.muestras';
const LOGO_MINIMO = 0.53;   // medido: las originales y la del 25 quedan en 0.48 o menos; las del 30, 0.58 o más
const video = $('video'), capa = $('capa');

let meta, precios, indice = new Map();     // id de carta -> posición en meta.cartas
let escaner = null;
let guardado = { paginas: [], cfg: { v: 2, min: 0, es: 90, idioma: 'auto', disposicion: '3x3' } };
let sesion = null;                          // lo que se está viendo ahora
let corriendo = false, congelada = false;

/* ---------- almacenamiento ---------- */
try {
  const s = JSON.parse(localStorage.getItem(CLAVE));
  if (s && s.paginas) {
    // Antes solo se mostraban las de $1 o más: ahora se muestran todas.
    if (s.cfg && s.cfg.v !== 2) { delete s.cfg.min; s.cfg.v = 2; }
    guardado = { paginas: s.paginas, cfg: { ...guardado.cfg, ...s.cfg } };
  }
} catch (e) { /* sin almacenamiento: se trabaja en memoria */ }
let avisoMemoria = false;
function guardar() {
  try { localStorage.setItem(CLAVE, JSON.stringify(guardado)); }
  catch (e) {
    if (!avisoMemoria) { avisoMemoria = true; estado('Safari no deja guardar: si cierras la página se pierde la cuenta.'); }
  }
}

/* ---------- precios ---------- */
const dinero = n => '$' + n.toFixed(2);
const cartaDe = s => s && s.c ? meta.cartas[indice.get(s.c)] : null;
const idiomaDe = s => guardado.cfg.idioma !== 'auto' && !s.manual ? guardado.cfg.idioma : (s.l || 'en');
function precioDe(s) {
  const carta = cartaDe(s);
  if (!carta) return null;
  const variante = carta.variantes[s.v || 0] || carta.variantes[0];
  const usd = precios.usd[variante.p];
  return usd === undefined ? null : usd * (idiomaDe(s) === 'es' ? guardado.cfg.es / 100 : 1);
}
const valdria = s => { const p = precioDe(s); return p !== null && p >= guardado.cfg.min; };
const cuenta = s => !s.otra && valdria(s);          // `otra`: mismo dibujo pero sin el logo del 30
const suma = slots => slots.reduce((t, s) => t + (s && cuenta(s) ? precioDe(s) : 0), 0);
const totalBinder = () => guardado.paginas.reduce((t, p) => t + suma(p.slots), 0);
const cartasBinder = () => guardado.paginas.reduce((t, p) => t + p.slots.filter(s => s.c && !s.otra).length, 0);
const nombre = s => { const c = cartaDe(s); return idiomaDe(s) === 'es' ? c.es : c.en; };

/* ---------- carga ---------- */
async function arrancar() {
  const datos = await cargarReferencias('', (n, t) => { $('avisoTexto').textContent = `Cargando las cartas… ${Math.round(100 * n / t)}%`; });
  meta = datos.meta; precios = datos.precios; hojasUrl = datos.urls;
  meta.cartas.forEach((c, i) => indice.set(c.id, i));
  $('avisoTexto').textContent = 'Preparando el reconocimiento…';
  const lector = await crearLector('', meta, datos.hojas), detector = await crearDetector('');
  escaner = new Escaner(lector, detector, meta.cartas.map(c => c.id));
  escaner.alDudar = p => muestra('dudosa', p.recorte, { leida: p.carta, parecida: p.top[0] ? meta.cartas[p.top[0].i].id : null, ver: +p.ultima.ver.toFixed(2), puntaje: +p.ultima.score.toFixed(2), idioma: p.ultima.lang });
  escaner.alFallar = () => estado('El lector falló: recarga la página.');
  $('avisoTexto').textContent = `${meta.cartas.length} cartas listas · precios del ${precios.fecha}. Abre la cámara y apunta a tus cartas.`;
  $('btnCamara').disabled = false;
  $('fuente').textContent = `Precios de mercado de TCGplayer (vía tcgcsv.com), copia del ${precios.fecha}. Imágenes de referencia: Limitless TCG. Herramienta personal, sin relación con Pokémon.`;
  pintarPaginas();
}

/* ---------- muestras para mejorar ----------
 * Cuando corriges una carta o la lectura queda dudosa, se guarda un recorte pequeño en el teléfono.
 * Desde Ajustes se pueden enviar para afinar el reconocimiento con fotos reales. */
let muestras = [];
try { muestras = JSON.parse(localStorage.getItem(CLAVE_MUESTRAS)) || []; } catch (e) { /* sin almacenamiento */ }
const enviadas = new Set(muestras.map(m => `${m.tipo}|${m.leida}|${m.correcta || ''}`));

function muestra(tipo, recorte, datos) {
  if (!recorte || muestras.length >= 40) return;
  const clave = `${tipo}|${datos.leida}|${datos.correcta || ''}`;
  if (enviadas.has(clave)) return;
  enviadas.add(clave);
  const grande = document.createElement('canvas');
  grande.width = recorte.w; grande.height = recorte.h;
  grande.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(recorte.data), recorte.w, recorte.h), 0, 0);
  const c = document.createElement('canvas');
  c.width = 186; c.height = 260;
  c.getContext('2d').drawImage(grande, 0, 0, c.width, c.height);
  muestras.push({ tipo, ...datos, foto: c.toDataURL('image/jpeg', 0.7), fecha: new Date().toISOString() });
  try { localStorage.setItem(CLAVE_MUESTRAS, JSON.stringify(muestras)); } catch (e) { muestras.pop(); }
  contarMuestras();
}

const contarMuestras = () => { $('muestras').textContent = `Muestras para mejorar el reconocimiento: ${muestras.length}`; };
contarMuestras();

/* ---------- de cartas sueltas a páginas ----------
 * La sesión junta las cartas que se ven seguidas y recuerda dónde está cada una respecto a las
 * otras (columna y fila), aunque salgan del cuadro. Con eso se arma la página del binder. */
const PASO_X = 1.08, PASO_Y = 1.06;      // separación típica entre bolsillos, en anchos y altos de carta

/* Lo que sabemos de una carta seguida, en el formato en que se guarda. */
function datos(p) {
  if (p.manual) return { ...p.manual, manual: true, score: 2, hay: true };
  const c = p.carta, v = p.votos[c] / p.veces[c];
  return {
    c, l: p.idioma.es > p.idioma.en ? 'es' : 'en', v: p.v, otra: c in p.logo && p.logo[c] < LOGO_MINIMO,
    score: v, hay: true, duda: !p.idioma.en && !p.idioma.es,
  };
}

/* Posición (columna, fila) de una pista respecto a otra ya colocada. */
function junto(p, ref, lugar) {
  const cos = Math.cos(p.giro), sin = Math.sin(p.giro), dx = p.cx - ref.cx, dy = p.cy - ref.cy;
  return { col: lugar.col + Math.round((dx * cos + dy * sin) / (ref.w * PASO_X)), fila: lugar.fila + Math.round((-dx * sin + dy * cos) / (ref.h * PASO_Y)) };
}

const parteNueva = ahora => ({ id: null, propia: false, copia: null, cuales: '', desde: ahora, vista: ahora, forzada: false });
const lugaresDe = parte => [...sesion.lugares].filter(([, l]) => l.parte === parte);

/* ¿Cabe esa columna en la página? (una página no tiene más de `cols` columnas) */
function cabe(parte, col, cols) {
  const suyas = lugaresDe(parte).map(([, l]) => l.col);
  return Math.max(col, ...suyas) - Math.min(col, ...suyas) < cols;
}

/* Le toca a `p` un bolsillo de una de las páginas a la vista (o empieza otra). */
function colocar(p, ref, ahora) {
  const [cols] = DISPOSICIONES[guardado.cfg.disposicion];
  const l = ref ? junto(p, ref, sesion.lugares.get(ref.id)) : { col: 0, fila: 0 };
  let parte = ref ? sesion.lugares.get(ref.id).parte : null;
  const ocupa = () => parte && lugaresDe(parte).find(([, o]) => o.col === l.col && o.fila === l.fila);
  const siguiendo = id => escaner.pistas.some(q => q.id === id && !q.perdida);
  let o = ocupa();
  if (o && siguiendo(o[0])) { l.col += Math.sign(p.cx - ref.cx) || 1; o = ocupa(); } // dos cartas no caben en un bolsillo
  if (parte && !cabe(parte, l.col, cols)) parte = sesion.partes.find(x => x !== parte && cabe(x, l.col, cols)) || null;
  o = ocupa();
  if (o) {
    // Había una que ya no se sigue. Si era otra carta, pasaron la hoja: esa página se queda como está.
    if (o[1].datos && o[1].datos.c !== p.carta) { quitarParte(parte); parte = null; }
    else sesion.lugares.delete(o[0]);
  }
  if (!parte) { parte = parteNueva(ahora); sesion.partes.push(parte); }
  sesion.lugares.set(p.id, { ...l, parte });
}

function quitarParte(parte) {
  for (const [id] of lugaresDe(parte)) sesion.lugares.delete(id);
  sesion.partes = sesion.partes.filter(x => x !== parte);
}

function actualizarSesion(ahora) {
  // A media vuelta de hoja no se arma nada; al terminar se empieza de nuevo.
  if (ahora - escaner.brusco < 250) { sesion = null; return; }
  // Sirven las que se ven ahora y se confirmaron después del último movimiento brusco (las demás
  // se siguen dibujando, pero podrían ser restos de la hoja anterior).
  const visibles = escaner.visibles().filter(p => !p.perdida && (p.manual || p.leidaEn > escaner.brusco));
  if (sesion && !visibles.some(p => sesion.lugares.has(p.id))) {
    // Ya no queda ninguna de las de antes: es otra página.
    if (visibles.length || ahora - sesion.vista > 700) sesion = null;
  }
  if (!visibles.length) return;
  if (!sesion) sesion = { lugares: new Map(), partes: [], vista: ahora };
  sesion.vista = ahora;
  // Se colocan de la más cercana a la ya colocada, una por una.
  let faltan = visibles.filter(p => !sesion.lugares.has(p.id));
  while (faltan.length) {
    const puestas = visibles.filter(p => sesion.lugares.has(p.id));
    let p = faltan[0], ref = null, d = Infinity;
    for (const a of faltan) for (const b of puestas) {
      const x = Math.hypot(a.cx - b.cx, a.cy - b.cy);
      if (x < d) { d = x; p = a; ref = b; }
    }
    colocar(p, ref, ahora);
    faltan = faltan.filter(x => x !== p);
  }
  for (const p of visibles) {
    const l = sesion.lugares.get(p.id);
    if (!l) continue;
    // Lugar promedio en la pantalla: así una carta sola no brinca de bolsillo con el pulso.
    const x = p.cx / escaner.W, y = p.cy / escaner.H;
    l.x = l.x === undefined ? x : l.x * 0.95 + x * 0.05;
    l.y = l.y === undefined ? y : l.y * 0.95 + y * 0.05;
    l.datos = datos(p); l.parte.vista = l.visto = ahora;
    l.alCentro = x > 0.2 && x < 0.8 && y > 0.15 && y < 0.85;
  }
  // Desapareció estando en medio de la pantalla: no es que saliera del cuadro, ya no está ahí.
  for (const [id, l] of sesion.lugares) if (l.alCentro && ahora - l.visto > 500 && l.parte.vista === ahora) sesion.lugares.delete(id);
  // La página que dejó de verse ya está guardada: se suelta.
  for (const parte of [...sesion.partes]) if (ahora - parte.vista > 700) quitarParte(parte);
  armarPartes(ahora);
}

/* Acomoda lo visto de cada página en sus bolsillos (un binder abierto muestra dos a la vez). */
function armarPartes(ahora) {
  const disp = guardado.cfg.disposicion, [cols, filas] = DISPOSICIONES[disp];
  for (const parte of sesion.partes) {
    const lugares = lugaresDe(parte).map(([, l]) => l).filter(l => l.datos);
    if (!lugares.length) continue;
    const col0 = Math.min(...lugares.map(l => l.col)), fila0 = Math.min(...lugares.map(l => l.fila));
    // Con pocas cartas, su lugar en la pantalla dice en qué bolsillo están.
    const corre = (pantalla, dentro, hueco) => Math.max(0, Math.min(hueco, Math.round(mediana(lugares.map(l => pantalla(l) - dentro(l))))));
    const dc = sesion.partes.length > 1 ? 0 : corre(l => Math.floor(l.x * cols), l => l.col - col0, cols - 1 - (Math.max(...lugares.map(l => l.col)) - col0));
    const df = corre(l => Math.floor(l.y * filas), l => l.fila - fila0, Math.max(0, filas - 1 - (Math.max(...lugares.map(l => l.fila)) - fila0)));
    const slots = Array.from({ length: cols * filas }, () => ({ c: null, hay: false }));
    for (const l of lugares) {
      const c = l.col - col0 + dc, f = l.fila - fila0 + df;
      if (c >= 0 && c < cols && f >= 0 && f < filas) slots[f * cols + c] = l.datos;
    }
    parte.slots = slots; parte.disposicion = disp;
    registrar(parte, ahora);
  }
}

const idsDe = slots => slots.map(s => s.c).filter(Boolean);
function enComun(a, b) {
  const resto = [...b];
  let n = 0;
  for (const c of a) { const i = resto.indexOf(c); if (i >= 0) { n++; resto.splice(i, 1); } }
  return n;
}

/* ¿Ya está guardada esta página? Se comparan las cartas que tienen. */
function buscarPagina(parte, ids) {
  let mejor = null, val = 0;
  for (const p of guardado.paginas) {
    if (p.disposicion !== parte.disposicion || parte.propia && p.id === parte.id) continue;
    const suyas = idsDe(p.id === parte.id && parte.copia ? parte.copia : p.slots), n = ids.length, m = suyas.length;
    const comunes = enComun(ids, suyas);
    if (!comunes) continue;
    const reciente = Date.now() - (p.visto || 0) < 20000;
    // Recién vista: basta con que la más chica esté contenida. Si no, tienen que parecerse de verdad.
    const si = reciente ? comunes / Math.min(n, m) >= 0.6 : comunes / n >= 0.6 && (comunes >= 3 || m <= n + 1);
    const nota = comunes + comunes / Math.max(n, m);
    if (si && nota > val) { val = nota; mejor = p; }
  }
  return mejor;
}

/* Junta lo que se ve con lo que ya estaba: manda lo corregido a mano y la lectura más segura. */
function fusionar(base, vista) {
  const res = base.map(s => ({ ...s }));
  const sobra = idsDe(res);
  const pendientes = [];
  vista.forEach((n, k) => {
    if (!n.c) return;
    const i = res.findIndex((s, j) => s.c === n.c && sobra.includes(s.c) && (j === k || vista[j]?.c !== n.c));
    if (i >= 0) {
      sobra.splice(sobra.indexOf(n.c), 1);
      if (!res[i].manual && (n.manual || n.score >= res[i].score - 0.02)) res[i] = n;
    } else pendientes.push([k, n]);
  });
  for (const [k, n] of pendientes) {
    if (res[k].manual) continue;                       // ahí se corrigió a mano: se respeta
    const i = !res[k].c ? k : res.findIndex(s => !s.c && !s.manual);
    if (i >= 0) res[i] = n;
    else if (res[k].score < n.score) res[k] = n;       // cambiaron la carta de ese bolsillo
  }
  return res;
}

function quitarPagina(id) { guardado.paginas = guardado.paginas.filter(p => p.id !== id); }

/* Deshace la unión con una página que resultó no ser esta. */
function soltar(parte) {
  const p = guardado.paginas.find(x => x.id === parte.id);
  if (parte.propia) quitarPagina(parte.id);
  else if (p && parte.copia) p.slots = parte.copia;
  parte.id = null; parte.copia = null; parte.propia = false;
}

function registrar(parte, ahora) {
  const ids = idsDe(parte.slots);
  if (!ids.length) return;
  const cuales = [...ids].sort().join(), clave = JSON.stringify(parte.slots.map(s => s.c ? [s.c, s.l, s.otra, s.v] : 0));
  if (parte.cuales !== cuales) { parte.cuales = cuales; parte.desde = ahora; }
  if (parte.clave !== clave) { parte.clave = clave; parte.pendiente = true; }
  let pagina = guardado.paginas.find(p => p.id === parte.id);
  if (parte.id && !pagina) { parte.id = null; parte.propia = false; parte.copia = null; }
  if (pagina) pagina.visto = Date.now();
  if (!parte.pendiente) return;

  const otra = parte.forzada ? null : buscarPagina(parte, ids);
  if (otra) {
    if (parte.id !== otra.id) {
      const repetida = Date.now() - (otra.visto || 0) > 4000;   // no si solo se perdió un momento
      soltar(parte);
      parte.id = otra.id; parte.copia = otra.slots.map(s => ({ ...s }));
      if (repetida) { parte.repetida = true; estado(`Página ${guardado.paginas.indexOf(otra) + 1}: ya estaba contada`); }
    }
    otra.visto = Date.now();
    if (ahora - parte.desde < 350) return;
    otra.slots = fusionar(parte.copia, parte.slots);
  } else if (parte.propia && pagina) {
    if (ahora - parte.desde < 350) return;              // a media vuelta de hoja no se escribe nada
    // Lo que ahora no se ve (un reflejo, fuera del cuadro) no se borra de la página.
    const hay = idsDe(parte.slots);
    pagina.slots = parte.slots.map((s, k) => {
      const antes = pagina.slots[k];
      return antes && (antes.manual || !s.c && antes.c && !hay.includes(antes.c)) ? antes : s;
    });
  } else {
    if (parte.id && !parte.forzada) soltar(parte);
    // Una página nueva se cuenta cuando lo que se ve deja de cambiar (no a media vuelta de hoja).
    if (ahora - parte.desde < (ids.length <= 2 ? 1400 : 700)) return;
    pagina = { id: Date.now() + Math.random(), disposicion: parte.disposicion, slots: parte.slots.map(s => ({ ...s })), visto: Date.now() };
    guardado.paginas.push(pagina);
    parte.id = pagina.id; parte.propia = true; parte.forzada = false;
    estado(`Página ${guardado.paginas.length} guardada ✓`);
  }
  parte.pendiente = false;
  guardar(); pintarPaginas();
}

/* ---------- dibujo ---------- */
let relojEstado = 0, ultimoEstado = '';
function estado(t) {
  if (t === ultimoEstado) return;
  ultimoEstado = t;
  $('estado').textContent = t;
  clearTimeout(relojEstado);
  relojEstado = setTimeout(() => { $('estado').textContent = ''; ultimoEstado = ''; }, 2600);
}

const paginaDe = parte => parte && guardado.paginas.find(p => p.id === parte.id);

function totales() {
  if (!meta) return;
  const partes = sesion ? sesion.partes.filter(p => p.slots) : [];
  const vistas = partes.map(p => paginaDe(p)?.slots || p.slots);
  $('totPagina').textContent = dinero(vistas.reduce((t, s) => t + suma(s), 0));
  const n = partes.map(paginaDe).filter(Boolean).map(p => guardado.paginas.indexOf(p) + 1).sort((a, b) => a - b);
  $('rotPagina').textContent = n.length ? `Página ${n.join(' y ')}` : 'Esta página';
  $('totBinder').textContent = dinero(totalBinder());
  const c = cartasBinder(), pg = guardado.paginas.length;
  $('rotBinder').textContent = `Binder · ${pg} pág. · ${c} carta${c === 1 ? '' : 's'}`;
  $('btnOtra').hidden = !partes.some(p => p.repetida);
}

function etiqueta(g, c, contorno, u, s, cara) {
  if (s.otra) {
    const alto = 22 * u, x = -c.w / 2;
    g.rotate(c.giro);
    g.fillStyle = 'rgba(40,44,54,.9)';
    g.fillRect(x + c.w * 0.05, c.h * 0.05, c.w * 0.9, alto);
    g.fillStyle = '#c3c8d3'; g.font = `700 ${12 * u}px system-ui`;
    g.fillText('sin logo 30 · no suma', 0, c.h * 0.05 + alto * 0.7, c.w * 0.86);
    return;
  }
  if (!cuenta(s)) return;
  const precio = precioDe(s);
  g.lineWidth = (cara ? 5 : 2.5) * u;
  g.strokeStyle = cara ? '#ff3b30' : precio >= 2 ? '#ffcb3d' : 'rgba(255,255,255,.75)';
  g.lineJoin = 'round';
  g.beginPath();
  contorno.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y));
  g.closePath();
  g.stroke();
  g.rotate(c.giro);
  const alto = Math.min(c.h * 0.34, 50 * u), ancho = c.w * 0.94, arriba = 0;
  g.fillStyle = cara ? 'rgba(200,20,12,.93)' : 'rgba(0,0,0,.82)';
  g.beginPath();
  if (g.roundRect) g.roundRect(-ancho / 2, arriba, ancho, alto, 8 * u); else g.rect(-ancho / 2, arriba, ancho, alto);
  g.fill();
  g.fillStyle = cara ? '#fff' : precio >= 2 ? '#ffcb3d' : '#fff';
  g.font = `800 ${alto * 0.55}px system-ui`;
  g.fillText((cara ? '★ ' : '') + dinero(precio), 0, arriba + alto * 0.55, ancho * 0.94);
  g.fillStyle = '#fff';
  g.font = `600 ${alto * 0.27}px system-ui`;
  g.fillText(`${nombre(s)} · ${idiomaDe(s).toUpperCase()}${s.duda ? '?' : ''}`, 0, arriba + alto * 0.89, ancho * 0.94);
}

/* Sobre la cámara solo van los precios, pegados a cada carta. */
function dibujar() {
  totales();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!escaner || !vw || !escaner.k) return;
  const escala = Math.min(1, 900 / vw), W = Math.round(vw * escala), H = Math.round(vh * escala);
  if (capa.width !== W || capa.height !== H) { capa.width = W; capa.height = H; }
  const g = capa.getContext('2d'), u = W / 400;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  g.textAlign = 'center';
  const vistas = escaner.visibles().map(p => ({ p, s: datos(p) })).filter(x => x.s.c);
  const tope = Math.max(0, ...vistas.filter(x => cuenta(x.s)).map(x => precioDe(x.s)));
  for (const { p, s } of vistas) {
    const c = escaner.caja(p);
    g.setTransform(escala, 0, 0, escala, c.cx * escala, c.cy * escala);
    etiqueta(g, c, escaner.contorno(p), u / escala, s, vistas.length > 1 && precioDe(s) === tope);
  }
}

const escapar = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/* ---------- corrección manual ---------- */
/* Hoja de opciones para una carta. `aplicar(cambio)` guarda lo elegido. */
function hojaCorreccion(titulo, s, top, aplicar, cerrar) {
  const dentro = $('hojaDentro');
  dentro.innerHTML = `<h2 style="margin-top:0">${escapar(titulo)}</h2><div class="opciones"></div>`;
  const op = dentro.querySelector('.opciones');
  const boton = (texto, extra, accion, marcado) => {
    const b = document.createElement('button');
    b.innerHTML = `<span>${escapar(texto)}</span><span>${escapar(extra)}</span>`;
    if (marcado) b.setAttribute('aria-pressed', 'true');
    b.onclick = accion;
    op.appendChild(b);
  };
  const precio = c => dinero(precios.usd[c.variantes[0].p] || 0);
  const carta = cartaDe(s);
  if (carta) {
    boton(s.otra ? 'Sí tiene el logo del 30: contarla' : 'No tiene el logo del 30 (no contar)', '', () => aplicar({ otra: !s.otra }));
    for (const l of ['en', 'es']) boton(l === 'en' ? 'Está en inglés' : 'Está en español', l === 'en' ? carta.en : carta.es, () => aplicar({ l }), idiomaDe(s) === l);
    if (carta.variantes.length > 1) carta.variantes.forEach((v, i) => boton('Versión: ' + v.n, precios.usd[v.p] ? dinero(precios.usd[v.p]) : '', () => aplicar({ v: i }), (s.v || 0) === i));
  }
  const opciones = new Set((top || []).map(t => meta.cartas[t.i].id));
  if (opciones.size) op.insertAdjacentHTML('beforeend', '<p class="suave">¿Es otra carta?</p>');
  for (const id of opciones) {
    const c = meta.cartas[indice.get(id)];
    boton(`${c.es} · ${c.num}`, precio(c), () => aplicar({ c: id, v: 0, otra: false }), s.c === id);
  }
  op.insertAdjacentHTML('beforeend', '<p class="suave">O búscala por nombre o número:</p><input type="search" placeholder="Charizard, 152…"><div></div>');
  const caja = op.querySelector('input'), lista = caja.nextElementSibling;
  caja.oninput = () => {
    const q = caja.value.trim().toLowerCase();
    lista.innerHTML = '';
    if (q.length < 2) return;
    meta.cartas.filter(c => `${c.es} ${c.en} ${c.num}`.toLowerCase().includes(q)).slice(0, 8).forEach(c => {
      const b = document.createElement('button');
      b.innerHTML = `<span>${escapar(c.es)} · ${escapar(c.num)}</span><span>${precio(c)}</span>`;
      b.onclick = () => aplicar({ c: c.id, v: 0, otra: false });
      lista.appendChild(b);
    });
  };
  boton('Dejar vacío / no es del 30 aniversario', '', () => aplicar({ c: null }));
  boton('Cerrar', '', cerrar);
  $('hoja').hidden = false;
}

function cerrarHoja() { $('hoja').hidden = true; congelada = !$('menu').hidden; if (!congelada) dibujar(); }

const corregido = (s, cambio) => ({ c: s.c, l: s.l, v: s.v, otra: s.otra, ...cambio, manual: true, score: 2, duda: false, hay: true });

/* Desde "Mi binder": un bolsillo de una página guardada. */
function corregir(pagina, k) {
  congelada = true;
  const s = pagina.slots[k];
  hojaCorreccion(`Bolsillo ${k + 1}`, s, [], cambio => {
    pagina.slots[k] = corregido(s, cambio);
    olvidar();                                  // que la cámara no vuelva a poner lo de antes
    guardar(); pintarPaginas(); cerrarHoja();
  }, cerrarHoja);
}

/* Desde la cámara: la carta que se tocó. */
function corregirVivo(p) {
  congelada = true;
  const s = datos(p);
  hojaCorreccion('Esta carta', s, p.top, cambio => {
    const antes = s.c;
    p.manual = corregido(s, cambio);
    p.carta = p.manual.c; p.estado = p.manual.c ? 'carta' : 'nada';
    if (!p.manual.c) p.reintento = 1e12;
    if ('c' in cambio || 'l' in cambio || 'otra' in cambio) muestra('corregida', p.recorte, { leida: antes, correcta: p.manual.c, idioma: p.manual.l, sinLogo: !!p.manual.otra });
    const lugar = sesion && sesion.lugares.get(p.id), parte = lugar && lugar.parte, pagina = paginaDe(parte);
    if (lugar) {
      lugar.datos = p.manual;
      if (pagina) {
        // La página guardada se corrige en ese bolsillo (esté donde esté la carta leída antes).
        const k = pagina.slots.findIndex(x => x.c === antes);
        if (k >= 0) pagina.slots[k] = p.manual;
        if (parte.copia) { const j = parte.copia.findIndex(x => x.c === antes); if (j >= 0) parte.copia[j] = p.manual; }
      }
      if (parte) parte.clave = null;
    }
    guardar(); pintarPaginas(); cerrarHoja();
  }, cerrarHoja);
}

/* Empieza a leer de cero (después de cambios hechos fuera de la cámara). */
function olvidar() { sesion = null; if (escaner) escaner.reiniciar(); }

capa.addEventListener('click', e => {
  if (!escaner || !capa.width || !escaner.k) return;
  const r = capa.getBoundingClientRect(), e1 = Math.min(r.width / capa.width, r.height / capa.height);
  const escala = capa.width / video.videoWidth;
  const x = (e.clientX - r.left - (r.width - capa.width * e1) / 2) / e1 / escala;
  const y = (e.clientY - r.top - (r.height - capa.height * e1) / 2) / e1 / escala;
  const p = escaner.pistas.filter(p => p.estado === 'carta' || p.hay).sort((a, b) => (b.estado === 'carta') - (a.estado === 'carta'))
    .find(p => dentro({ cx: x, cy: y }, escaner.caja(p)));
  if (p) corregirVivo(p);
});

/* ---------- cámara ---------- */
function cuadro(ahora) {
  if (!corriendo) return;
  requestAnimationFrame(cuadro);
  if (congelada || document.hidden || video.readyState < 2 || ahora - ultimoCuadro < 30) return;
  ultimoCuadro = ahora;
  escaner.paso(video, video.videoWidth, video.videoHeight, ahora);
  actualizarSesion(ahora);
  dibujar();
  if (!escaner.visibles().length && ahora - ultimaCarta > 2500) estado('Apunta a tus cartas');
  if (escaner.visibles().length) ultimaCarta = ahora;
}
let ultimoCuadro = 0, ultimaCarta = 0;

let despierto = null;
async function noDormir() {
  try { despierto = await navigator.wakeLock.request('screen'); } catch (e) { /* no disponible */ }
}

async function encender() {
  try {
    const flujo = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
    video.srcObject = flujo;
    // iPhone apaga la cámara al salir de Safari: se vuelve a ofrecer el botón.
    flujo.getVideoTracks()[0].onended = apagar;
    await video.play();
  } catch (e) {
    $('avisoTexto').textContent = 'No hay permiso de cámara. Si acabas de aceptarlo, toca otra vez “Abrir cámara”. Si no aparece, abre el enlace en Safari (no dentro de la app de Claude).';
    return;
  }
  $('aviso').style.display = 'none';
  olvidar();
  corriendo = true;
  noDormir();
  ultimaCarta = performance.now();
  requestAnimationFrame(cuadro);
}

function apagar() {
  corriendo = false;
  if (video.srcObject) video.srcObject.getTracks().forEach(t => t.stop());
  video.srcObject = null;
  $('avisoTexto').textContent = 'La cámara se apagó.';
  $('aviso').style.display = 'flex';
}

/* ---------- controles ---------- */
$('btnCamara').onclick = encender;
$('selDisposicion').value = guardado.cfg.disposicion;
$('selDisposicion').onchange = e => { guardado.cfg.disposicion = e.target.value; olvidar(); guardar(); };
$('btnOtra').onclick = () => {
  // La comparación se equivocó: esta página sí es distinta.
  for (const parte of sesion ? sesion.partes : []) {
    if (!parte.repetida) continue;
    soltar(parte);
    parte.forzada = true; parte.repetida = false; parte.pendiente = true; parte.desde = -1e9;
    registrar(parte, performance.now());
  }
  totales();
};

for (const [id, clave] of [['cfgMin', 'min'], ['cfgEs', 'es'], ['cfgIdioma', 'idioma']]) {
  $(id).value = guardado.cfg[clave];
  $(id).onchange = e => {
    const v = clave === 'idioma' ? e.target.value : parseFloat(e.target.value);
    if (clave !== 'idioma' && !(v >= 0)) { e.target.value = guardado.cfg[clave]; return; }
    guardado.cfg[clave] = v;
    guardar(); pintarPaginas();
  };
}

let armado = 0;
$('btnBorrar').onclick = e => {
  if (Date.now() - armado > 4000) { armado = Date.now(); e.target.textContent = '¿Seguro? Toca otra vez'; setTimeout(() => { e.target.textContent = 'Empezar otro binder'; }, 4000); return; }
  armado = 0; e.target.textContent = 'Empezar otro binder';
  guardado.paginas = []; olvidar(); guardar(); pintarPaginas();
};

document.addEventListener('visibilitychange', () => { if (!document.hidden && corriendo) noDormir(); });

arrancar().catch(e => { $('avisoTexto').textContent = 'No se pudieron cargar las cartas: ' + e.message; });
