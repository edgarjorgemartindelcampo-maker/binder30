/* PDF del binder: por páginas (como se ve en el binder) y por grupos (Principal, Clásica…).
 * Cada hoja se dibuja en un lienzo y se mete como imagen: no hace falta ninguna librería. */
'use strict';

const A4 = [595, 842];                 // puntos PDF
const HOJA = [1240, 1754];             // pixeles de cada hoja (150 ppp)

/* Arma el archivo PDF con una imagen JPEG por hoja. `hojas` son Uint8Array. */
function armarPdf(hojas) {
  const partes = [], inicio = [];
  let largo = 0;
  const bytes = b => { partes.push(b); largo += b.length; };
  const texto = t => bytes(new TextEncoder().encode(t));
  const objeto = (n, cuerpo) => { inicio[n] = largo; texto(`${n} 0 obj\n${cuerpo}\nendobj\n`); };
  texto('%PDF-1.4\n');
  bytes(new Uint8Array([37, 226, 227, 207, 211, 10]));
  objeto(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objeto(2, `<< /Type /Pages /Count ${hojas.length} /Kids [${hojas.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}] >>`);
  hojas.forEach((jpeg, i) => {
    const pagina = 3 + 3 * i, contenido = pagina + 1, imagen = pagina + 2;
    objeto(pagina, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4[0]} ${A4[1]}] /Contents ${contenido} 0 R /Resources << /XObject << /H ${imagen} 0 R >> >> >>`);
    const orden = `q ${A4[0]} 0 0 ${A4[1]} 0 0 cm /H Do Q`;
    objeto(contenido, `<< /Length ${orden.length} >>\nstream\n${orden}\nendstream`);
    inicio[imagen] = largo;
    texto(`${imagen} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${HOJA[0]} /Height ${HOJA[1]} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    bytes(jpeg);
    texto('\nendstream\nendobj\n');
  });
  const total = 3 + 3 * hojas.length, xref = largo;
  texto(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let n = 1; n < total; n++) texto(`${String(inicio[n]).padStart(10, '0')} 00000 n \n`);
  texto(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(partes, { type: 'application/pdf' });
}

/* Un cuaderno de hojas: se dibuja una a la vez (el iPhone no aguanta muchos lienzos grandes). */
function cuaderno() {
  const lienzo = document.createElement('canvas');
  lienzo.width = HOJA[0]; lienzo.height = HOJA[1];
  const g = lienzo.getContext('2d'), hojas = [];
  let abierta = false;
  const cerrar = async () => {
    if (!abierta) return;
    const blob = await new Promise(ok => lienzo.toBlob(ok, 'image/jpeg', 0.86));
    hojas.push(new Uint8Array(await blob.arrayBuffer()));
    abierta = false;
  };
  return {
    g,
    async nueva() {
      await cerrar();
      g.fillStyle = '#fff'; g.fillRect(0, 0, HOJA[0], HOJA[1]);
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      abierta = true;
    },
    async terminar() {
      await cerrar();
      lienzo.width = lienzo.height = 1;
      return armarPdf(hojas);
    },
  };
}

function escribir(g, t, x, y, { tam = 26, peso = 400, color = '#14161c', lado = 'left', max } = {}) {
  g.font = `${peso} ${tam}px -apple-system, system-ui, sans-serif`;
  g.fillStyle = color; g.textAlign = lado;
  g.fillText(t, x, y, max);
}

async function mosaicos() {
  const imgs = {};
  for (const l of ['en', 'es']) imgs[l] = await Promise.all(hojasUrl[l].map(async u => { const i = new Image(); i.src = u; await i.decode(); return i; }));
  return imgs;
}

function dibujarCarta(g, imgs, id, idioma, x, y, w) {
  const i = indice.get(id), j = i % meta.porHoja, W = meta.ancho, H = meta.alto;
  g.drawImage(imgs[idioma][Math.floor(i / meta.porHoja)], (j % meta.cols) * W, Math.floor(j / meta.cols) * H, W, H, x, y, w, w * H / W);
}

/* Banda oscura con el precio sobre la imagen de la carta. */
function banda(g, t, x, y, w, h, color = '#ffcb3d') {
  g.fillStyle = 'rgba(0,0,0,.84)'; g.fillRect(x, y + h * 0.66, w, h * 0.13);
  escribir(g, t, x + w / 2, y + h * 0.66 + h * 0.095, { tam: h * 0.085, peso: 800, color, lado: 'center', max: w - 8 });
}

const encabezado = (g, derecha) => {
  escribir(g, 'Binder 30 Aniversario', 60, 86, { tam: 40, peso: 800 });
  escribir(g, derecha, HOJA[0] - 60, 86, { tam: 34, peso: 800, lado: 'right' });
  g.fillStyle = '#ffcb3d'; g.fillRect(60, 108, HOJA[0] - 120, 6);
};
const pie = g => escribir(g, `Total del binder: ${dinero(totalBinder())} · precios de TCGplayer del ${precios.fecha}`, HOJA[0] / 2, HOJA[1] - 36, { tam: 24, color: '#5b6270', lado: 'center' });

/* ---------- por páginas ---------- */
async function pdfPaginas() {
  const imgs = await mosaicos(), doc = cuaderno(), g = doc.g;
  const razon = meta.alto / meta.ancho;
  for (const [n, p] of guardado.paginas.entries()) {
    await doc.nueva();
    encabezado(g, dinero(suma(p.slots)));
    escribir(g, `Página ${n + 1} de ${guardado.paginas.length}`, 60, 166, { tam: 34, peso: 700 });
    const [cols, filas] = DISPOSICIONES[p.disposicion], sep = 22, pieCarta = 58;
    const w = Math.min((HOJA[0] - 120 - (cols - 1) * sep) / cols, ((HOJA[1] - 190 - 70) / filas - pieCarta - sep) / razon), h = w * razon;
    const x0 = (HOJA[0] - cols * w - (cols - 1) * sep) / 2;
    p.slots.forEach((s, k) => {
      const x = x0 + (k % cols) * (w + sep), y = 190 + Math.floor(k / cols) * (h + pieCarta + sep);
      if (!s.c) {
        // Bolsillo vacío: en negro.
        g.fillStyle = '#000'; g.fillRect(x, y, w, h);
        escribir(g, s.hay ? '? sin reconocer' : 'vacío', x + w / 2, y + h / 2, { tam: 26, color: '#8b93a3', lado: 'center' });
        return;
      }
      dibujarCarta(g, imgs, s.c, idiomaDe(s), x, y, w);
      if (s.otra) banda(g, 'sin logo 30', x, y, w, h, '#c3c8d3');
      else if (precioDe(s) !== null) banda(g, dinero(precioDe(s)), x, y, w, h);
      escribir(g, nombre(s), x + w / 2, y + h + 27, { tam: 24, peso: 700, lado: 'center', max: w });
      escribir(g, `${cartaDe(s).num.split(' (')[0]} · ${idiomaDe(s).toUpperCase()}`, x + w / 2, y + h + 52, { tam: 20, color: '#5b6270', lado: 'center', max: w });
    });
    pie(g);
  }
  return doc.terminar();
}

/* ---------- por grupos ---------- */
/* Hojas con las cartas acomodadas por grupo. `grupos` = [{nombre, derecha, cartas: [{id, idioma, precio, linea1, linea2}]}] */
async function pdfRejilla(titulo, total, grupos) {
  const imgs = await mosaicos(), doc = cuaderno(), g = doc.g;
  const cols = 5, sep = 18, w = (HOJA[0] - 120 - (cols - 1) * sep) / cols, h = w * meta.alto / meta.ancho, alto = h + 62;
  const fondo = HOJA[1] - 80;
  let y = 0;
  const hoja = async () => {
    await doc.nueva();
    encabezado(g, total);
    pie(g);
    y = 140;
  };
  await hoja();
  // Resumen al principio.
  escribir(g, titulo, 60, y + 36, { tam: 34, peso: 700 });
  y += 60;
  for (const gr of grupos) {
    escribir(g, gr.nombre, 60, y + 30, { tam: 28 });
    escribir(g, gr.derecha, HOJA[0] - 60, y + 30, { tam: 28, peso: 700, lado: 'right' });
    g.fillStyle = '#e3e5ea'; g.fillRect(60, y + 44, HOJA[0] - 120, 2);
    y += 52;
  }
  y += 24;
  for (const gr of grupos) {
    if (!gr.cartas.length) continue;
    if (y + 70 + alto > fondo) await hoja();
    const rotulo = sigue => {
      g.fillStyle = '#14161c'; g.fillRect(60, y, HOJA[0] - 120, 52);
      escribir(g, gr.nombre + (sigue ? ' (sigue)' : ''), 76, y + 36, { tam: 28, peso: 700, color: '#fff' });
      escribir(g, gr.derecha, HOJA[0] - 76, y + 36, { tam: 28, peso: 800, color: '#ffcb3d', lado: 'right' });
      y += 68;
    };
    rotulo(false);
    for (let i = 0; i < gr.cartas.length; i += cols) {
      if (y + alto > fondo) { await hoja(); rotulo(true); }
      gr.cartas.slice(i, i + cols).forEach((c, k) => {
        const x = 60 + k * (w + sep);
        dibujarCarta(g, imgs, c.id, c.idioma, x, y, w);
        banda(g, c.precio, x, y, w, h);
        escribir(g, c.linea1, x + w / 2, y + h + 24, { tam: 20, peso: 700, lado: 'center', max: w });
        escribir(g, c.linea2, x + w / 2, y + h + 47, { tam: 18, color: '#5b6270', lado: 'center', max: w });
      });
      y += alto + sep;
    }
    y += 10;
  }
  return doc.terminar();
}

/* Lo que tengo, por grupos, juntando repetidas. */
function pdfGrupos() {
  const tengo = new Map();             // carta+idioma+precio -> cuántas y en qué páginas
  guardado.paginas.forEach((p, n) => p.slots.forEach(s => {
    if (!s.c || s.otra) return;
    const precio = precioDe(s), clave = `${s.c}|${idiomaDe(s)}|${s.v || 0}`;
    const x = tengo.get(clave) || { id: s.c, idioma: idiomaDe(s), precio: precio || 0, sinPrecio: precio === null, nombre: nombre(s), n: 0, paginas: new Set() };
    x.n++; x.paginas.add(n + 1); tengo.set(clave, x);
  }));
  const grupos = GRUPOS_ORDEN.map(g => {
    const cartas = [...tengo.values()].filter(x => meta.cartas[indice.get(x.id)].g === g).sort(orden);
    const n = cartas.reduce((t, x) => t + x.n, 0), total = cartas.reduce((t, x) => t + x.precio * x.n, 0);
    return {
      nombre: `${g}: ${n} carta${n === 1 ? '' : 's'}`, derecha: dinero(total),
      cartas: cartas.map(x => ({
        id: x.id, idioma: x.idioma, precio: x.sinPrecio ? 's/p' : dinero(x.precio), linea1: x.nombre,
        linea2: `${meta.cartas[indice.get(x.id)].num.split(' (')[0]} · ${x.idioma.toUpperCase()}${x.n > 1 ? ` ×${x.n}` : ''} · pág. ${[...x.paginas].join(', ')}`,
      })),
    };
  }).filter(g => g.cartas.length);
  return pdfRejilla(`Mis cartas por grupo (${cartasBinder()})`, dinero(totalBinder()), grupos);
}

/* Lo que me falta, por grupos. */
function pdfFaltantes() {
  const mias = tengo();
  let total = 0, cuantas = 0;
  const grupos = GRUPOS_ORDEN.map(g => {
    const faltan = meta.cartas.filter(c => c.g === g && !mias.has(c.id)).sort(orden);
    const t = faltan.reduce((s, c) => s + precioBase(c), 0);
    total += t; cuantas += faltan.length;
    return {
      nombre: `${g}: faltan ${faltan.length}`, derecha: dinero(t),
      cartas: faltan.map(c => ({ id: c.id, idioma: 'es', precio: dinero(precioBase(c)), linea1: c.es, linea2: c.num.split(' (')[0] })),
    };
  }).filter(g => g.cartas.length);
  return pdfRejilla(`Me faltan ${cuantas} cartas (precio en inglés)`, dinero(total), grupos);
}
