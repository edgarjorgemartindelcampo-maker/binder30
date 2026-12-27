/* "Mi binder": páginas con imagen y precio de cada bolsillo, faltantes y exportación.
 * Usa lo de app.js (guardado, meta, precios, dinero...) y los mosaicos de referencia. */
'use strict';

let hojasUrl = null;                // {en: [blob:...], es: [blob:...]}
let pestana = 'paginas';

/* Recuadro con la imagen de una carta, recortada de su mosaico. */
function imagenDe(i, idioma) {
  const h = Math.floor(i / meta.porHoja), k = i % meta.porHoja, filas = meta.porHoja / meta.cols;
  const d = document.createElement('div');
  d.className = 'img';
  d.style.backgroundImage = `url("${hojasUrl[idioma][h]}")`;
  d.style.backgroundSize = `${meta.cols * 100}% ${filas * 100}%`;
  d.style.backgroundPosition = `${(k % meta.cols) / (meta.cols - 1) * 100}% ${Math.floor(k / meta.cols) / (filas - 1) * 100}%`;
  return d;
}

const crear = (etiqueta, clase, texto) => {
  const e = document.createElement(etiqueta);
  if (clase) e.className = clase;
  if (texto !== undefined) e.textContent = texto;
  return e;
};

/* ---------- páginas ---------- */
function pintarPaginas() {
  if (!meta || !hojasUrl) return;
  totales();
  const caja = $('paginas');
  caja.innerHTML = '';
  if (!guardado.paginas.length) caja.appendChild(crear('p', 'suave', 'Todavía no hay páginas. Abre la cámara y apunta a tu binder.'));
  guardado.paginas.forEach((p, n) => {
    const titulo = crear('div', 'titulo');
    titulo.appendChild(crear('h2', '', `Página ${n + 1}`));
    titulo.appendChild(crear('b', '', dinero(suma(p.slots))));
    const quitar = crear('button', 'chico', 'Quitar');
    quitar.onclick = () => {
      if (quitar.textContent === 'Quitar') { quitar.textContent = '¿Seguro?'; return; }
      guardado.paginas = guardado.paginas.filter(x => x !== p);
      if (viva.pagina === p.id) viva = nuevaViva();
      guardar(); pintarPaginas(); dibujar();
    };
    titulo.appendChild(quitar);
    caja.appendChild(titulo);

    const rejilla = crear('div', 'rejilla');
    rejilla.style.gridTemplateColumns = `repeat(${DISPOSICIONES[p.disposicion][0]}, 1fr)`;
    p.slots.forEach((s, k) => {
      const celda = crear('div', 'celda');
      if (s.c) {
        celda.appendChild(imagenDe(indice.get(s.c), idiomaDe(s)));
        if (cuenta(s)) celda.appendChild(crear('span', 'precio', dinero(precioDe(s))));
        if (s.otra) { celda.classList.add('otra'); celda.appendChild(crear('span', 'precio', 'sin logo 30')); }
      } else {
        celda.classList.add(s.hay ? 'duda' : 'vacia');
        celda.appendChild(crear('span', '', s.hay ? '? sin reconocer' : 'vacío'));
      }
      celda.onclick = () => corregir(p, k);
      rejilla.appendChild(celda);
    });
    caja.appendChild(rejilla);
  });
}

/* ---------- faltantes ---------- */
const GRUPOS_ORDEN = ['Principal', 'Pikachu especial', 'Secreta', 'Mew RGB', 'Colección Clásica', 'Promo', 'Energía'];
const tengo = () => new Set(guardado.paginas.flatMap(p => p.slots.filter(s => !s.otra).map(s => s.c).filter(Boolean)));
const precioBase = c => precios.usd[c.variantes[0].p] || 0;
const orden = (a, b) => a.id.localeCompare(b.id, 'es', { numeric: true });

function pintarFaltantes() {
  if (!meta || !hojasUrl) return;
  const mias = tengo(), caja = $('faltantes');
  const abiertas = new Set([...caja.querySelectorAll('details[open]')].map(d => d.dataset.g));
  const faltan = meta.cartas.filter(c => !mias.has(c.id));
  caja.innerHTML = '';
  caja.appendChild(crear('p', '', `Tienes ${mias.size} de ${meta.cartas.length}. Te faltan ${faltan.length}; comprarlas sueltas costaría unos ${dinero(faltan.reduce((t, c) => t + precioBase(c), 0))}.`));
  for (const g of GRUPOS_ORDEN) {
    const todas = meta.cartas.filter(c => c.g === g), mf = todas.filter(c => !mias.has(c.id)).sort(orden);
    const d = crear('details');
    d.dataset.g = g;
    d.open = abiertas.has(g);
    const s = crear('summary');
    s.appendChild(crear('span', 'n', `${g}: ${todas.length - mf.length} de ${todas.length}`));
    s.appendChild(crear('small', '', mf.length ? `faltan ${mf.length}` : '¡completo!'));
    d.appendChild(s);
    const rejilla = crear('div', 'rejilla faltan');
    d.appendChild(rejilla);
    // Las miniaturas se crean al abrir el grupo.
    const llenar = () => {
      if (rejilla.childElementCount) return;
      for (const c of mf) {
        const celda = crear('div', 'celda');
        celda.appendChild(imagenDe(meta.cartas.indexOf(c), 'es'));
        celda.appendChild(crear('span', 'precio', dinero(precioBase(c))));
        celda.appendChild(crear('small', '', `${c.num.split(' (')[0]} · ${c.es}`));
        rejilla.appendChild(celda);
      }
    };
    d.ontoggle = () => { if (d.open) llenar(); };
    if (d.open) llenar();
    caja.appendChild(d);
  }
}

/* ---------- exportar ---------- */
async function entregar(nombre, blob) {
  try {
    const archivo = new File([blob], nombre, { type: blob.type });
    // En iPhone esto abre la hoja de compartir: Guardar imagen, Archivos, WhatsApp...
    if (navigator.canShare && navigator.canShare({ files: [archivo] })) { await navigator.share({ files: [archivo] }); return; }
    const a = crear('a');
    a.href = URL.createObjectURL(blob); a.download = nombre;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  } catch (e) {
    if (e.name !== 'AbortError') estado('No se pudo exportar aquí.');
  }
}

const csv = filas => new Blob(['﻿' + filas.map(f => f.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n')], { type: 'text/csv' });

function csvBinder() {
  const filas = [['Página', 'Bolsillo', 'Número', 'Carta', 'Idioma', 'Precio USD']];
  guardado.paginas.forEach((p, n) => p.slots.forEach((s, k) => {
    if (s.c && s.otra) filas.push([n + 1, k + 1, cartaDe(s).num, `${nombre(s)} (sin logo del 30)`, idiomaDe(s).toUpperCase(), '']);
    else if (s.c) filas.push([n + 1, k + 1, cartaDe(s).num, nombre(s), idiomaDe(s).toUpperCase(), precioDe(s).toFixed(2)]);
    else filas.push([n + 1, k + 1, '', s.hay ? 'sin reconocer' : 'vacío', '', '']);
  }));
  filas.push(['', '', '', `Total (cartas de ${dinero(guardado.cfg.min)} o más)`, '', guardado.paginas.reduce((t, p) => t + suma(p.slots), 0).toFixed(2)]);
  filas.push(['', '', '', `Precios del ${precios.fecha}`, '', '']);
  return csv(filas);
}

function csvFaltantes() {
  const mias = tengo();
  return csv([['Grupo', 'Número', 'Carta', 'Nombre en inglés', 'Precio USD'],
    ...meta.cartas.filter(c => !mias.has(c.id)).sort(orden).map(c => [c.g, c.num, c.es, c.en, precioBase(c).toFixed(2)])]);
}

/* Una imagen con todas las páginas, como se ven en el binder. */
async function imagenBinder() {
  const imgs = {};
  for (const l of ['en', 'es']) imgs[l] = await Promise.all(hojasUrl[l].map(async u => { const i = new Image(); i.src = u; await i.decode(); return i; }));
  const W = meta.ancho, H = meta.alto, S = 10, CAB = 44;
  const medidas = guardado.paginas.map(p => { const [c, f] = DISPOSICIONES[p.disposicion]; return { c, f, w: c * (W + S) + S, h: f * (H + S) + S + CAB }; });
  const porFila = Math.min(3, guardado.paginas.length), anchoCol = Math.max(...medidas.map(m => m.w));
  const altos = [];
  medidas.forEach((m, n) => { const r = Math.floor(n / porFila); altos[r] = Math.max(altos[r] || 0, m.h); });
  const totalW = porFila * anchoCol, totalH = altos.reduce((a, b) => a + b, 0) + 60;
  const e = Math.min(1, Math.sqrt(14e6 / (totalW * totalH))); // iPhone no admite lienzos más grandes
  const lienzo = document.createElement('canvas');
  lienzo.width = Math.floor(totalW * e); lienzo.height = Math.floor(totalH * e);
  const g = lienzo.getContext('2d');
  g.scale(e, e);
  g.fillStyle = '#14161c'; g.fillRect(0, 0, totalW, totalH);
  g.fillStyle = '#ffcb3d'; g.font = '800 30px system-ui';
  g.fillText(`Binder 30 Aniversario: ${$('totBinder').textContent} · precios del ${precios.fecha}`, S, 40, totalW - 2 * S);
  let y = 60;
  guardado.paginas.forEach((p, n) => {
    const m = medidas[n], x = (n % porFila) * anchoCol;
    g.textAlign = 'left'; g.fillStyle = '#fff'; g.font = '700 26px system-ui';
    g.fillText(`Página ${n + 1}: ${dinero(suma(p.slots))}`, x + S, y + 32);
    p.slots.forEach((s, k) => {
      const cx = x + S + (k % m.c) * (W + S), cy = y + CAB + Math.floor(k / m.c) * (H + S);
      g.fillStyle = '#000'; g.fillRect(cx, cy, W, H);
      g.textAlign = 'center';
      if (!s.c) {
        g.fillStyle = '#6b7280'; g.font = '600 22px system-ui';
        g.fillText(s.hay ? '? sin reconocer' : 'vacío', cx + W / 2, cy + H / 2);
        return;
      }
      const i = indice.get(s.c), j = i % meta.porHoja;
      g.drawImage(imgs[idiomaDe(s)][Math.floor(i / meta.porHoja)], (j % meta.cols) * W, Math.floor(j / meta.cols) * H, W, H, cx, cy, W, H);
      if (s.otra) {
        g.fillStyle = 'rgba(0,0,0,.8)'; g.fillRect(cx, cy + H - 40, W, 40);
        g.fillStyle = '#c3c8d3'; g.font = '700 22px system-ui';
        g.fillText('sin logo 30', cx + W / 2, cy + H - 12);
      }
      if (cuenta(s)) {
        g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(cx, cy + H - 40, W, 40);
        g.fillStyle = '#ffcb3d'; g.font = '800 28px system-ui';
        g.fillText(dinero(precioDe(s)), cx + W / 2, cy + H - 10);
      }
    });
    if (n % porFila === porFila - 1) y += altos[Math.floor(n / porFila)];
  });
  return new Promise(ok => lienzo.toBlob(ok, 'image/jpeg', 0.9));
}

/* ---------- pantalla ---------- */
function verPestana(p) {
  pestana = p;
  for (const q of ['paginas', 'faltantes', 'ajustes']) {
    $('tab-' + q).hidden = q !== p;
    $('btn-' + q).setAttribute('aria-pressed', q === p);
  }
  if (p === 'paginas') pintarPaginas();
  if (p === 'faltantes') pintarFaltantes();
}

function abrirMenu(abierto) {
  $('menu').hidden = !abierto;
  congelada = abierto;
  if (abierto) verPestana(pestana); else dibujar();
}

$('btnMenu').onclick = () => abrirMenu(true);
$('btnCerrar').onclick = () => abrirMenu(false);
for (const q of ['paginas', 'faltantes', 'ajustes']) $('btn-' + q).onclick = () => verPestana(q);

/* La imagen se prepara antes de compartir: iPhone exige que "compartir" salga de un toque directo. */
let imagenLista = null;
$('btnImagen').onclick = async e => {
  if (!meta || !guardado.paginas.length) return;
  const b = e.currentTarget;
  if (imagenLista) { const blob = imagenLista; imagenLista = null; b.textContent = 'Exportar imagen'; entregar('mi-binder.jpg', blob); return; }
  b.textContent = 'Preparando…';
  imagenLista = await imagenBinder();
  b.textContent = 'Guardar imagen ⬇';
};
$('btnLista').onclick = () => { if (meta) entregar('mi-binder.csv', csvBinder()); };
$('btnFaltan').onclick = () => { if (meta) entregar('faltantes-30-aniversario.csv', csvFaltantes()); };
$('btnMuestras').onclick = () => { if (muestras.length) entregar('muestras-binder.json', new Blob([JSON.stringify(muestras)], { type: 'application/json' })); };
