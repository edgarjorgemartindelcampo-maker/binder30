/* Cámara, páginas del binder, sumas y correcciones. */
'use strict';

const $ = id => document.getElementById(id);
const CLAVE = 'binder30.v1', CLAVE_MUESTRAS = 'binder30.muestras';
const LOGO_MINIMO = 0.53;   // medido: las originales y la del 25 quedan en 0.48 o menos; las del 30, 0.58 o más
const video = $('video'), capa = $('capa');

let meta, precios, indice = new Map();     // id de carta -> posición en meta.cartas
let leer, malla = null;                      // lectores en paralelo y rejilla encontrada en la imagen
let guardado = { paginas: [], cfg: { min: 1, es: 90, idioma: 'auto', disposicion: '3x3' } };
let viva = nuevaViva();                    // lo que se está viendo ahora
let corriendo = false, congelada = false, anterior = null, pistas = [];

/* ---------- almacenamiento ---------- */
try {
  const s = JSON.parse(localStorage.getItem(CLAVE));
  if (s && s.paginas) guardado = { paginas: s.paginas, cfg: { ...guardado.cfg, ...s.cfg } };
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
const nombre = s => { const c = cartaDe(s); return idiomaDe(s) === 'es' ? c.es : c.en; };

/* ---------- carga ---------- */
async function arrancar() {
  const datos = await cargarReferencias('', (n, t) => { $('avisoTexto').textContent = `Cargando las cartas… ${Math.round(100 * n / t)}%`; });
  meta = datos.meta; precios = datos.precios; hojasUrl = datos.urls;
  meta.cartas.forEach((c, i) => indice.set(c.id, i));
  $('avisoTexto').textContent = 'Preparando el reconocimiento…';
  leer = await crearLector('', meta, datos.hojas);
  $('avisoTexto').textContent = `${meta.cartas.length} cartas listas · precios del ${precios.fecha}. Abre la cámara y apunta a una página.`;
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

function revisarDudas(res, recortes) {
  res.forEach((r, k) => {
    const leida = r.carta === null ? null : meta.cartas[r.carta].id;
    const floja = leida ? r.ver < 0.6 || !r.lang : r.hay && r.score >= 0.6;
    if (floja) muestra('dudosa', recortes[k], { leida, parecida: r.top[0] ? meta.cartas[r.top[0].i].id : null, ver: +r.ver.toFixed(2), puntaje: +r.score.toFixed(2), idioma: r.lang });
  });
}

/* ---------- página en vivo ---------- */
function nuevaViva() { return { slots: [], cuadros: 0, pagina: null, creada: false, disposicion: null }; }

/* Junta lecturas de varios cuadros: el reflejo se mueve y lo que no se leyó en uno, se lee en otro. */
function acumular(res) {
  const disp = guardado.cfg.disposicion;
  let chocan = 0, ocupadas = 0;
  res.forEach((r, k) => {
    const s = viva.slots[k];
    if (!s) return;
    const antes = mejorVoto(s);
    if (antes || r.carta !== null) ocupadas++;
    if (antes && r.carta !== null && antes !== meta.cartas[r.carta].id) chocan++;
  });
  if (viva.disposicion !== disp || (chocan >= Math.max(1, Math.ceil(ocupadas * 0.4)))) {
    viva = nuevaViva();
    viva.disposicion = disp;
  }
  viva.cuadros++;
  res.forEach((r, k) => {
    const s = viva.slots[k] || (viva.slots[k] = { votos: {}, veces: {}, logo: {}, idioma: { en: 0, es: 0 }, mejor: -1, firma: r.firma, top: r.top, hay: r.hay, v: 0 });
    s.ultima = r;
    if (r.score > s.mejor) { s.mejor = r.score; s.firma = r.firma; s.top = r.top; s.hay = r.hay; }
    if (r.carta !== null) {
      const id = meta.cartas[r.carta].id;
      s.votos[id] = (s.votos[id] || 0) + r.score;
      s.veces[id] = (s.veces[id] || 0) + 1;
      if (r.lang) s.idioma[r.lang] += r.dif;
      // Basta una lectura con el logo visible: un reflejo puede taparlo en otras.
      if (r.logo !== null) s.logo[id] = Math.max(s.logo[id] ?? -1, r.logo);
    }
  });
  viva.slots.length = res.length;
}

const mejorVoto = s => Object.keys(s.votos).sort((a, b) => s.votos[b] - s.votos[a])[0] || null;

function resumen(s) {
  if (s.manual) return { c: s.manual.c, l: s.manual.l, v: s.manual.v, otra: s.manual.otra, manual: true, score: 2, firma: s.firma, hay: s.hay };
  let c = mejorVoto(s);
  // Una sola lectura floja no basta para sumar dinero.
  if (c && viva.cuadros > 1 && s.veces[c] < 2 && s.votos[c] < 0.65) c = null;
  const l = s.idioma.es > s.idioma.en ? 'es' : 'en';
  return { c, l, v: s.v, otra: !!c && c in s.logo && s.logo[c] < LOGO_MINIMO, score: c ? s.votos[c] / s.veces[c] : 0, firma: s.firma, hay: s.hay, duda: c && !s.idioma.es && !s.idioma.en };
}

/* ¿Es la misma página? Se compara bolsillo por bolsillo (carta o imagen) y el conjunto de cartas. */
function parecido(a, b) {
  let ocupadas = 0, iguales = 0;
  for (let k = 0; k < a.length; k++) {
    const x = a[k], y = b[k] || {};
    if (x.c || y.c || x.firma || y.firma) ocupadas++;
    if (x.c && x.c === y.c) iguales++;
    else if (!(x.c && y.c) && x.firma && y.firma) {
      let s = 0; for (let i = 0; i < x.firma.length; i++) s += x.firma[i] * y.firma[i];
      if (s / 250000 >= 0.8) iguales++;
    }
  }
  const resto = b.map(s => s.c).filter(Boolean), mias = a.map(s => s.c).filter(Boolean);
  let comunes = 0;
  for (const c of mias) { const i = resto.indexOf(c); if (i >= 0) { comunes++; resto.splice(i, 1); } }
  const totalB = b.filter(s => s.c).length, max = Math.max(mias.length, totalB);
  const conjunto = max >= 3 ? comunes / max : 0;
  return Math.max(ocupadas ? iguales / ocupadas : 0, conjunto >= 0.75 ? conjunto : 0);
}

function buscarPagina(slots, excluir) {
  let mejor = null, val = 0.6;
  for (const p of guardado.paginas) {
    if (p === excluir || p.disposicion !== viva.disposicion) continue;
    const s = parecido(slots, p.slots);
    if (s >= val) { val = s; mejor = p; }
  }
  return mejor;
}

/* Mete lo nuevo en una página ya guardada: gana la lectura más segura; lo corregido a mano manda. */
function fusionar(pagina, slots) {
  slots.forEach((n, k) => {
    const v = pagina.slots[k];
    if (!v || n.manual || (!v.c && !n.c && n.hay) || (n.c && !v.manual && (!v.c || n.score >= v.score - 0.02))) pagina.slots[k] = n;
  });
}

function registrar(miniatura, forzarNueva) {
  const slots = viva.slots.map(resumen);
  if (!slots.some(s => s.c)) return;
  let pagina = guardado.paginas.find(p => p.id === viva.pagina);
  const otra = forzarNueva || viva.forzada ? null : buscarPagina(slots, pagina);
  if (otra && (!pagina || viva.creada)) {
    // Resultó ser una que ya estaba contada: se quita el duplicado.
    if (pagina) guardado.paginas = guardado.paginas.filter(p => p !== pagina);
    pagina = otra; viva.creada = false; viva.repetida = true;
  }
  if (!pagina) {
    pagina = { id: Date.now() + Math.random(), disposicion: viva.disposicion, slots, mini: miniatura };
    guardado.paginas.push(pagina);
    viva.creada = true;
  } else fusionar(pagina, slots);
  viva.pagina = pagina.id;
  const n = guardado.paginas.indexOf(pagina) + 1;
  estado(viva.repetida ? `Página ${n}: ya estaba contada, no se suma otra vez` : `Página ${n} guardada ✓`);
  guardar(); pintarPaginas();
}

/* ---------- dibujo ---------- */
let relojEstado = 0, ultimoEstado = '';
function estado(t) {
  if (t === ultimoEstado) return;
  ultimoEstado = t;
  $('estado').textContent = t;
  clearTimeout(relojEstado);
  relojEstado = setTimeout(() => { $('estado').textContent = ''; }, 3000);
}

function slotsVisibles() {
  const p = guardado.paginas.find(x => x.id === viva.pagina);
  return p ? p.slots : viva.slots.map(resumen);
}

/* Dónde está realmente la carta dentro de su bolsillo (lo afina el lector). */
function lugar(k) {
  const c = malla.celdas[k], q = viva.slots[k] && viva.slots[k].ultima.pista;
  if (!q || q.s === undefined) return c;
  return { x: c.x + c.w * (0.5 - q.s / 2 + q.dx), y: c.y + c.h * (0.5 - q.s / 2 + q.dy), w: c.w * q.s, h: c.h * q.s };
}

/* Sobre la cámara solo van los precios de las cartas que valen la pena. */
function dibujar(oculto) {
  const vw = capa.width, vh = capa.height;
  if (!vw) return;
  const g = capa.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, vw, vh);
  totales();
  if (oculto || !malla || !viva.slots.length) return;
  const slots = slotsVisibles(), u = vw / 400;
  g.translate(vw / 2, vh / 2); g.rotate(malla.giro); g.translate(-vw / 2, -vh / 2);
  const tope = Math.max(0, ...slots.filter(s => s && s.c && cuenta(s)).map(precioDe));
  malla.celdas.forEach((_, k) => {
    const s = slots[k];
    if (s && s.c && s.otra && valdria(s)) {
      const c = lugar(k), alto = 22 * u;
      g.fillStyle = 'rgba(40,44,54,.9)';
      g.fillRect(c.x + c.w * 0.05, c.y + c.h * 0.55, c.w * 0.9, alto);
      g.fillStyle = '#c3c8d3'; g.textAlign = 'center'; g.font = `700 ${12 * u}px system-ui`;
      g.fillText('sin logo 30 · no suma', c.x + c.w / 2, c.y + c.h * 0.55 + alto * 0.7, c.w * 0.86);
      return;
    }
    if (!s || !s.c || !cuenta(s)) return;
    const c = lugar(k), cara = precioDe(s) === tope;           // la más cara de la página, en rojo
    g.lineWidth = (cara ? 5 : 2.5) * u;
    g.strokeStyle = cara ? '#ff3b30' : '#ffcb3d';
    g.strokeRect(c.x, c.y, c.w, c.h);
    const alto = Math.min(c.h * 0.34, 50 * u), ancho = c.w * 0.94, x = c.x + (c.w - ancho) / 2, y = c.y + c.h * 0.5;
    g.fillStyle = cara ? 'rgba(200,20,12,.93)' : 'rgba(0,0,0,.82)';
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, ancho, alto, 8 * u); else g.rect(x, y, ancho, alto);
    g.fill();
    g.textAlign = 'center';
    g.fillStyle = cara ? '#fff' : '#ffcb3d';
    g.font = `800 ${alto * 0.55}px system-ui`;
    g.fillText((cara ? '★ ' : '') + dinero(precioDe(s)), c.x + c.w / 2, y + alto * 0.55, ancho * 0.94);
    g.fillStyle = '#fff';
    g.font = `600 ${alto * 0.27}px system-ui`;
    g.fillText(`${nombre(s)} · ${idiomaDe(s).toUpperCase()}${s.duda ? '?' : ''}`, c.x + c.w / 2, y + alto * 0.89, ancho * 0.94);
  });
}

function totales() {
  const p = guardado.paginas.find(x => x.id === viva.pagina);
  $('totPagina').textContent = dinero(viva.slots.length ? suma(slotsVisibles()) : 0);
  $('rotPagina').textContent = p ? `Página ${guardado.paginas.indexOf(p) + 1}` : 'Esta página';
  $('totBinder').textContent = dinero(guardado.paginas.reduce((t, x) => t + suma(x.slots), 0));
  $('rotBinder').textContent = `Binder · ${guardado.paginas.length} pág.`;
  $('btnOtra').hidden = !viva.repetida;
}

const escapar = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/* ---------- corrección manual ---------- */
function corregir(pagina, k) {
  congelada = true;
  const s = pagina ? pagina.slots[k] : resumen(viva.slots[k]);
  const lectura = viva.pagina === (pagina && pagina.id) || !pagina ? viva.slots[k] : null;
  const dentro = $('hojaDentro');
  const cerrar = () => { $('hoja').hidden = true; congelada = !$('menu').hidden; dibujar(); };
  const aplicar = cambio => {
    const nuevo = { ...s, ...cambio, manual: true, score: 2, duda: false };
    if (pagina) pagina.slots[k] = nuevo;
    if (lectura) lectura.manual = { c: nuevo.c, l: nuevo.l, v: nuevo.v, otra: nuevo.otra };
    if (lectura && ('c' in cambio || 'l' in cambio || 'otra' in cambio)) muestra('corregida', lectura.recorte, { leida: s.c, correcta: nuevo.c, idioma: nuevo.l, sinLogo: !!nuevo.otra });
    if (!pagina) registrar(miniatura(video));
    guardar(); pintarPaginas(); cerrar();
  };
  dentro.innerHTML = `<h2 style="margin-top:0">Bolsillo ${k + 1}</h2><div class="opciones"></div>`;
  const op = dentro.querySelector('.opciones');
  const boton = (texto, extra, accion, marcado) => {
    const b = document.createElement('button');
    b.innerHTML = `<span>${escapar(texto)}</span><span>${escapar(extra)}</span>`;
    if (marcado) b.setAttribute('aria-pressed', 'true');
    b.onclick = accion;
    op.appendChild(b);
  };
  const carta = cartaDe(s);
  if (carta) {
    boton(s.otra ? 'Sí tiene el logo del 30: contarla' : 'No tiene el logo del 30 (no contar)', '', () => aplicar({ otra: !s.otra }));
    for (const l of ['en', 'es']) boton(l === 'en' ? 'Está en inglés' : 'Está en español', l === 'en' ? carta.en : carta.es, () => aplicar({ l }), idiomaDe(s) === l);
    if (carta.variantes.length > 1) carta.variantes.forEach((v, i) => boton('Versión: ' + v.n, precios.usd[v.p] ? dinero(precios.usd[v.p]) : '', () => aplicar({ v: i }), (s.v || 0) === i));
  }
  const opciones = new Set((lectura ? lectura.top : []).map(t => meta.cartas[t.i].id));
  if (opciones.size) op.insertAdjacentHTML('beforeend', '<p class="suave">¿Es otra carta?</p>');
  for (const id of opciones) {
    const c = meta.cartas[indice.get(id)];
    boton(`${c.es} · ${c.num}`, dinero(precios.usd[c.variantes[0].p] || 0), () => aplicar({ c: id, v: 0, otra: false }), s.c === id);
  }
  op.insertAdjacentHTML('beforeend', '<p class="suave">O búscala por nombre o número:</p><input type="search" placeholder="Charizard, 152…"><div></div>');
  const caja = op.querySelector('input'), lista = caja.nextElementSibling;
  caja.oninput = () => {
    const q = caja.value.trim().toLowerCase();
    lista.innerHTML = '';
    if (q.length < 2) return;
    meta.cartas.filter(c => `${c.es} ${c.en} ${c.num}`.toLowerCase().includes(q)).slice(0, 8).forEach(c => {
      const b = document.createElement('button');
      b.innerHTML = `<span>${escapar(c.es)} · ${escapar(c.num)}</span><span>${dinero(precios.usd[c.variantes[0].p] || 0)}</span>`;
      b.onclick = () => aplicar({ c: c.id, v: 0, otra: false });
      lista.appendChild(b);
    });
  };
  boton('Dejar vacío / no es del 30 aniversario', '', () => aplicar({ c: null }));
  boton('Cerrar', '', cerrar);
  $('hoja').hidden = false;
}

capa.addEventListener('click', e => {
  if (!meta || !capa.width || !malla) return;
  const r = capa.getBoundingClientRect(), k = Math.min(r.width / capa.width, r.height / capa.height);
  const px = (e.clientX - r.left - (r.width - capa.width * k) / 2) / k - capa.width / 2;
  const py = (e.clientY - r.top - (r.height - capa.height * k) / 2) / k - capa.height / 2;
  const x = px * Math.cos(malla.giro) + py * Math.sin(malla.giro) + capa.width / 2;
  const y = -px * Math.sin(malla.giro) + py * Math.cos(malla.giro) + capa.height / 2;
  const i = malla.celdas.findIndex(c => x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h);
  if (i < 0 || !viva.slots[i]) return;
  corregir(guardado.paginas.find(p => p.id === viva.pagina) || null, i);
});

/* ---------- cámara ---------- */
function miniatura(fuente) {
  const c = document.createElement('canvas');
  const vw = fuente.videoWidth || fuente.width, vh = fuente.videoHeight || fuente.height;
  c.width = 84; c.height = Math.round(84 * vh / vw);
  c.getContext('2d').drawImage(fuente, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.6);
}

/* Cuánto cambió la imagen desde el último vistazo (0-255): sirve para no leer mientras se mueve. */
const chico = document.createElement('canvas');
chico.width = 36; chico.height = 48;
function movimiento() {
  const g = chico.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, 36, 48);
  const d = g.getImageData(0, 0, 36, 48).data;
  let s = 999;
  if (anterior) { s = 0; for (let i = 0; i < d.length; i += 4) s += Math.abs(d[i + 1] - anterior[i + 1]); s /= d.length / 4; }
  anterior = d;
  return s;
}

const espera = ms => new Promise(ok => setTimeout(ok, ms));

/* Si la rejilla nueva casi coincide con la anterior, se conserva: los precios no tiemblan. */
function estable(nueva) {
  if (!malla || malla.celdas.length !== nueva.celdas.length || Math.abs(malla.giro - nueva.giro) > 0.02) return nueva;
  const tol = nueva.celdas[0].w * 0.035;
  const igual = nueva.celdas.every((c, k) => Math.abs(c.x - malla.celdas[k].x) < tol && Math.abs(c.y - malla.celdas[k].y) < tol && Math.abs(c.w - malla.celdas[k].w) < tol);
  return igual ? malla : nueva;
}

async function ciclo() {
  let quietoDesde = performance.now();
  while (corriendo) {
    await espera(40);
    if (congelada || document.hidden || video.readyState < 2) continue;
    const mov = movimiento();
    if (mov > 8) quietoDesde = performance.now();
    // Cambiando de página: se quitan los precios para que no queden pegados a otra carta.
    if (mov > 16) { pistas = []; viva = nuevaViva(); dibujar(true); continue; }
    const vw = video.videoWidth, vh = video.videoHeight;
    if (capa.width !== vw || capa.height !== vh) { capa.width = vw; capa.height = vh; malla = null; }
    const disp = guardado.cfg.disposicion;
    malla = estable(localizar(video, disp, vw, vh));
    const usada = malla, recortes = recortar(video, usada, vw, vh);
    const mini = miniatura(video);
    let r;
    try { r = await leer(recortes, pistas, usada.fuerza > 1.6); }
    catch (e) { estado('El lector falló: recarga la página.'); return; }
    if (!corriendo || congelada || disp !== guardado.cfg.disposicion) continue;
    pistas = r.res.map(x => x.pista);
    acumular(r.res);
    r.res.forEach((x, k) => { viva.slots[k].recorte = recortes[k]; });
    const leidas = viva.slots.filter(s => mejorVoto(s)).length;
    if (!leidas) estado('Apunta a una página del binder');
    else if (performance.now() - quietoDesde >= 600 && viva.cuadros >= 2) { registrar(mini); revisarDudas(r.res, recortes); }
    dibujar();
  }
}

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
  capa.width = 0; pistas = []; malla = null;
  viva = nuevaViva(); corriendo = true;
  noDormir();
  ciclo();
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
$('selDisposicion').onchange = e => { guardado.cfg.disposicion = e.target.value; pistas = []; malla = null; viva = nuevaViva(); guardar(); dibujar(); };
$('btnOtra').onclick = () => {
  // La comparación se equivocó: esta página sí es distinta.
  viva.pagina = null; viva.repetida = false; viva.forzada = true;
  registrar(miniatura(video), true);
  dibujar();
};

for (const [id, clave] of [['cfgMin', 'min'], ['cfgEs', 'es'], ['cfgIdioma', 'idioma']]) {
  $(id).value = guardado.cfg[clave];
  $(id).onchange = e => {
    const v = clave === 'idioma' ? e.target.value : parseFloat(e.target.value);
    if (clave !== 'idioma' && !(v >= 0)) { e.target.value = guardado.cfg[clave]; return; }
    guardado.cfg[clave] = v;
    guardar(); pintarPaginas(); dibujar();
  };
}

let armado = 0;
$('btnBorrar').onclick = e => {
  if (Date.now() - armado > 4000) { armado = Date.now(); e.target.textContent = '¿Seguro? Toca otra vez'; setTimeout(() => { e.target.textContent = 'Empezar otro binder'; }, 4000); return; }
  armado = 0; e.target.textContent = 'Empezar otro binder';
  guardado.paginas = []; viva = nuevaViva(); guardar(); pintarPaginas(); dibujar();
};

document.addEventListener('visibilitychange', () => { anterior = null; if (!document.hidden && corriendo) noDormir(); });

arrancar().catch(e => { $('avisoTexto').textContent = 'No se pudieron cargar las cartas: ' + e.message; });
