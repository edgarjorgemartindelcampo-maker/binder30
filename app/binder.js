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
  const n = cartasBinder();
  $('granTotal').textContent = dinero(totalBinder());
  $('granDetalle').textContent = `${guardado.paginas.length} página${guardado.paginas.length === 1 ? '' : 's'} · ${n} carta${n === 1 ? '' : 's'}`;
  if ($('menu').hidden) return;                 // las miniaturas solo hacen falta con el binder abierto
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
      olvidar();
      guardar(); pintarPaginas();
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
  filas.push(['', '', '', guardado.cfg.min ? `Total (cartas de ${dinero(guardado.cfg.min)} o más)` : 'Total del binder', '', totalBinder().toFixed(2)]);
  filas.push(['', '', '', `Precios del ${precios.fecha}`, '', '']);
  return csv(filas);
}

function csvFaltantes() {
  const mias = tengo();
  return csv([['Grupo', 'Número', 'Carta', 'Nombre en inglés', 'Precio USD'],
    ...meta.cartas.filter(c => !mias.has(c.id)).sort(orden).map(c => [c.g, c.num, c.es, c.en, precioBase(c).toFixed(2)])]);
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
  if (abierto) verPestana(pestana);
}

$('btnMenu').onclick = () => abrirMenu(true);
$('btnCerrar').onclick = () => abrirMenu(false);
for (const q of ['paginas', 'faltantes', 'ajustes']) $('btn-' + q).onclick = () => verPestana(q);

/* El PDF se prepara antes de compartir: iPhone exige que "compartir" salga de un toque directo. */
function botonPdf(id, archivo, generar, hayQue) {
  const b = $(id), rotulo = b.textContent;
  let listo = null, reloj = 0;
  const volver = () => { listo = null; b.textContent = rotulo; };
  b.onclick = async () => {
    clearTimeout(reloj);
    if (listo) { const blob = listo; volver(); entregar(archivo, blob); return; }
    if (!meta || b.disabled || !hayQue()) return;
    b.disabled = true; b.textContent = 'Preparando…';
    try {
      listo = await generar();
      b.textContent = 'Guardar PDF ⬇';
      reloj = setTimeout(volver, 30000);       // si el binder cambia, no se entrega uno viejo
    } catch (e) { volver(); estado('No se pudo crear el PDF.'); }
    b.disabled = false;
  };
}
const hayPaginas = () => guardado.paginas.length > 0;
botonPdf('btnPdfPaginas', 'binder-por-paginas.pdf', pdfPaginas, hayPaginas);
botonPdf('btnPdfGrupos', 'binder-por-grupos.pdf', pdfGrupos, hayPaginas);
botonPdf('btnPdfFaltan', 'faltantes-30-aniversario.pdf', pdfFaltantes, () => true);

$('btnLista').onclick = () => { if (meta) entregar('mi-binder.csv', csvBinder()); };
$('btnFaltan').onclick = () => { if (meta) entregar('faltantes-30-aniversario.csv', csvFaltantes()); };
$('btnMuestras').onclick = () => { if (muestras.length) entregar('muestras-binder.json', new Blob([JSON.stringify(muestras)], { type: 'application/json' })); };
