#!/usr/bin/env python3
"""Prueba de punta a punta: la app en Chrome con tamaño de iPhone y una cámara simulada.

La "cámara" nunca está quieta (pulso, giro y ángulo cambiando): página A, una página con una sola
carta, página B y otra vez la A. Debe contar 3 páginas, con las cartas en su bolsillo, sin recontar.
También mide cuánto tarda en salir cada precio y cuántas veces parpadea, y guarda capturas y PDF.

Uso: e2e.py <carpeta de salida>
  URL_APP=https://...   probar la página publicada
  INTENSIDAD=2          mover el teléfono el doble de brusco
  ESCENARIO=doble       binder abierto: dos páginas a la vez, con el teléfono acostado
"""
import base64
import functools
import http.server
import json
import math
import os
import random
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

RAIZ = Path(__file__).resolve().parent.parent
SALIDA = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.gettempdir())
FPS = 15
DOBLE = os.environ.get("ESCENARIO") == "doble"
ANCHO, ALTO = (1440, 1080) if DOBLE else (720, 960)
INTENSIDAD = float(os.environ.get("INTENSIDAD", 1))
TRAMO, VUELTA = 5.0, 0.8        # segundos viendo cada página y cambiando a la siguiente


class Chrome:
    """Cliente mínimo del protocolo de depuración (WebSocket a mano, sin dependencias)."""

    def __init__(self, url):
        host, resto = url.removeprefix("ws://").split("/", 1)
        nombre, puerto = host.split(":")
        self.s = socket.create_connection((nombre, int(puerto)), timeout=120)
        clave = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f"GET /{resto} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                        f"Sec-WebSocket-Key: {clave}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        cab = b""
        while b"\r\n\r\n" not in cab:
            cab += self.s.recv(1)
        self.n = 0
        self.errores = []

    def _leer(self, n):
        d = bytearray()
        while len(d) < n:
            d += self.s.recv(n - len(d))
        return bytes(d)

    def _mensaje(self):
        datos = b""
        while True:
            a, b = self._leer(2)
            n = b & 127
            if n == 126:
                n = struct.unpack(">H", self._leer(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._leer(8))[0]
            datos += self._leer(n)
            if a & 128:
                return json.loads(datos)

    def cmd(self, metodo, **params):
        self.n += 1
        carga = json.dumps({"id": self.n, "method": metodo, "params": params}).encode()
        n = len(carga)
        cab = bytes([0x81]) + (bytes([128 | n]) if n < 126 else bytes([254]) + struct.pack(">H", n)
                               if n < 65536 else bytes([255]) + struct.pack(">Q", n))
        mascara = os.urandom(4)
        self.s.sendall(cab + mascara + bytes(c ^ mascara[i % 4] for i, c in enumerate(carga)))
        while True:
            m = self._mensaje()
            if m.get("method") == "Runtime.exceptionThrown":
                self.errores.append(m["params"]["exceptionDetails"])
            if m.get("id") == self.n:
                if "error" in m:
                    raise RuntimeError(m["error"])
                return m["result"]

    def js(self, expr):
        r = self.cmd("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True, userGesture=True)
        return r["result"].get("value")

    def captura(self, ruta):
        ruta.write_bytes(base64.b64decode(self.cmd("Page.captureScreenshot")["data"]))


def cargar(juego, n):
    d = json.loads((RAIZ / "pruebas" / f"{juego}.json").read_text())[n]
    return Image.open(RAIZ / "pruebas" / d["archivo"]).convert("RGB"), d["verdad"]


def en_la_mano(foto, t, rnd):
    """La foto como la vería un teléfono sostenido: se desplaza, gira, se acerca y cambia el ángulo."""
    w, h = foto.size
    k = INTENSIDAD
    zoom = 1 + 0.05 * k * math.sin(t * 1.6)
    giro = math.radians(5 * k * math.sin(t * 2.0))
    tx = 70 * k * math.sin(t * 2.7) + rnd.uniform(-5, 5) * k
    ty = 50 * k * math.sin(t * 3.7) + rnd.uniform(-5, 5) * k
    lado, alto = 0.07 * k * math.sin(t * 1.7), 0.07 * k * math.cos(t * 1.3)
    destino = []
    for x, y in ((0, 0), (w, 0), (w, h), (0, h)):
        u, v = (x - w / 2) * zoom, (y - h / 2) * zoom
        u, v = u * (1 + alto * (v / h) * 2), v * (1 + lado * (u / w) * 2)
        destino.append((w / 2 + u * math.cos(giro) - v * math.sin(giro) + tx,
                        h / 2 + u * math.sin(giro) + v * math.cos(giro) + ty))
    A, b = [], []
    for (X, Y), (u, v) in zip(destino, ((0, 0), (w, 0), (w, h), (0, h))):
        A += [[X, Y, 1, 0, 0, 0, -u * X, -u * Y], [0, 0, 0, X, Y, 1, -v * X, -v * Y]]
        b += [u, v]
    coef = np.linalg.solve(np.array(A, float), np.array(b, float))
    return foto.transform((w, h), Image.Transform.PERSPECTIVE, list(coef), Image.Resampling.BILINEAR, fillcolor=(120, 92, 66))


def video(destino, paginas):
    rnd = random.Random(1)
    n = 0
    with destino.open("wb") as f:
        f.write(f"YUV4MPEG2 W{ANCHO} H{ALTO} F{FPS}:1 Ip A1:1 C420jpeg\n".encode())

        def cuadro(img):
            y, cb, cr = img.resize((ANCHO, ALTO), Image.Resampling.BILINEAR).convert("YCbCr").split()
            f.write(b"FRAME\n" + y.tobytes() + cb.resize((ANCHO // 2, ALTO // 2)).tobytes() + cr.resize((ANCHO // 2, ALTO // 2)).tobytes())

        for i, foto in enumerate(paginas):
            for k in range(int(TRAMO * FPS)):
                cuadro(en_la_mano(foto, n / FPS, rnd))
                n += 1
            if i + 1 == len(paginas):
                break
            junto = Image.new("RGB", (foto.width * 2, foto.height))
            junto.paste(foto, (0, 0))
            junto.paste(paginas[i + 1], (foto.width, 0))
            for k in range(1, int(VUELTA * FPS) + 1):
                x = int(foto.width * k / (VUELTA * FPS + 1))
                cuadro(junto.crop((x, 0, x + foto.width, foto.height)).filter(ImageFilter.GaussianBlur(5)))
                n += 1
        for k in range(FPS * 2):
            cuadro(en_la_mano(paginas[-1], n / FPS, rnd))
            n += 1
    return n / FPS


REGISTRO = """
window.historia = [];
window.pasos = [];
const original = escaner.paso.bind(escaner);
escaner.paso = (...a) => { const t = performance.now(); original(...a); pasos.push(performance.now() - t); };
setInterval(() => {
  if (!escaner || !corriendo) return;
  historia.push([video.currentTime, escaner.visibles().map(p => p.carta), $('totPagina').textContent,
                 $('totBinder').textContent, guardado.paginas.length]);
}, 66);
"""


def medir(historia, verdades):
    """Por tramo: cuándo salió el primer precio y todas las cartas, y cuántas veces desapareció uno."""
    for i, verdad in enumerate(verdades):
        ini = i * (TRAMO + VUELTA)
        fin = ini + TRAMO
        esperadas = [v["id"] for v in verdad if v]
        muestras = [h for h in historia if ini <= h[0] < fin]
        primera = next((h[0] - ini for h in muestras if set(h[1]) & set(esperadas)), None)
        todas = next((h[0] - ini for h in muestras if all(h[1].count(c) >= esperadas.count(c) for c in esperadas)), None)
        apagones, visibles, posibles = 0, 0, 0
        for c in set(esperadas):
            antes = False
            vista = False
            for h in muestras:
                esta = c in h[1]
                if esta:
                    vista = True
                if vista:
                    posibles += 1
                    visibles += esta
                    apagones += antes and not esta
                antes = esta
        extra = {c for h in muestras if h[0] > ini + 0.6 for c in h[1] if c not in esperadas}
        print(f"  tramo {i + 1} ({len(esperadas)} cartas): primer precio {primera and round(primera, 2)} s, "
              f"todas {todas and round(todas, 2)} s, con precio el {100 * visibles / max(1, posibles):.1f}% del tiempo, "
              f"parpadeos {apagones}, ajenas {sorted(extra) or 'ninguna'}")


def main():
    SALIDA.mkdir(parents=True, exist_ok=True)

    class Callado(http.server.SimpleHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Callado, directory=str(RAIZ / "app")))
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    if DOBLE:  # las dos páginas abiertas, con el lomo en medio
        (a, va), (b, vb) = cargar("indice", 0), cargar("indice", 3)
        junta = Image.new("RGB", (1920, 1440), (120, 92, 66))
        junta.paste(a.resize((950, 1267)), (0, 86))
        junta.paste(b.resize((950, 1267)), (970, 86))
        elegidas = [(junta, va + vb)]
    else:
        elegidas = [cargar("indice", 0), cargar("pocas", 0), cargar("indice", 3)]
        elegidas.append(elegidas[0])
    verdades = [v for _, v in elegidas]

    with tempfile.TemporaryDirectory(dir=SALIDA) as tmp:
        cam = Path(tmp) / "camara.y4m"
        dur = video(cam, [f for f, _ in elegidas])
        perfil = Path(tmp) / "perfil"
        chrome = subprocess.Popen(
            ["google-chrome-stable", "--headless=new", f"--user-data-dir={perfil}", "--no-first-run",
             "--remote-debugging-port=0", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
             f"--use-file-for-fake-video-capture={cam}", "about:blank"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            puerto = perfil / "DevToolsActivePort"
            while not puerto.exists() or not puerto.read_text().strip():
                time.sleep(0.2)
            p = puerto.read_text().split()[0]
            paginas = json.load(urllib.request.urlopen(f"http://127.0.0.1:{p}/json/list"))
            c = Chrome(next(x for x in paginas if x["type"] == "page")["webSocketDebuggerUrl"])
            c.cmd("Runtime.enable")
            medidas = dict(width=844, height=390) if DOBLE else dict(width=390, height=844)
            c.cmd("Emulation.setDeviceMetricsOverride", deviceScaleFactor=2, mobile=True, **medidas)
            c.cmd("Page.navigate", url=os.environ.get("URL_APP") or f"http://127.0.0.1:{srv.server_port}/index.html")
            for _ in range(200):
                if c.js("document.getElementById('btnCamara') && !document.getElementById('btnCamara').disabled"):
                    break
                time.sleep(0.3)
            c.captura(SALIDA / "1-inicio.png")
            c.js("document.getElementById('btnCamara').click()")
            c.js(REGISTRO)
            paso = TRAMO + VUELTA
            fotos = {3.0: "2-pagina-a.png", paso + 3: "3-una-carta.png", 2 * paso + 3: "4-pagina-b.png", 3 * paso + 3: "5-regreso-a.png"}
            while (t := c.js("video.currentTime")) < dur - 0.4:
                for momento in [m for m in fotos if t >= m]:
                    c.captura(SALIDA / fotos.pop(momento))
                time.sleep(0.2)
            historia = c.js("historia")
            ms = sorted(c.js("pasos"))
            print(f"trabajo por cuadro en la pantalla principal: {ms[len(ms) // 2]:.1f} ms (95%: {ms[int(len(ms) * .95)]:.1f} ms)")
            c.js("document.getElementById('btnMenu').click()")
            time.sleep(1)
            c.captura(SALIDA / "6-binder.png")
            c.js("document.getElementById('btn-faltantes').click(); document.querySelectorAll('#faltantes details')[4].open = true")
            time.sleep(1)
            c.captura(SALIDA / "7-faltantes.png")
            # exportaciones: se intercepta la entrega y se guarda lo que saldría
            c.js("""window.salidas = [];
                entregar = async (n, b) => { const r = new FileReader(); await new Promise(ok => { r.onload = ok; r.readAsDataURL(b); }); salidas.push([n, r.result.split(',')[1]]); };
                $('btn-paginas').click(); $('btnPdfPaginas').click(); $('btnPdfGrupos').click(); $('btnPdfFaltan').click();
                $('btnLista').click(); $('btnFaltan').click();""")
            for _ in range(100):
                if c.js("['btnPdfPaginas','btnPdfGrupos','btnPdfFaltan'].every(i => $(i).textContent.includes('Guardar'))"):
                    break
                time.sleep(0.3)
            c.js("$('btnPdfPaginas').click(); $('btnPdfGrupos').click(); $('btnPdfFaltan').click();")
            time.sleep(1.5)
            for nombre, datos in c.js("salidas"):
                crudo = base64.b64decode(datos)
                (SALIDA / nombre).write_bytes(crudo)
                print("exporta", nombre, len(crudo), "bytes")
            guardado = json.loads(c.js("localStorage.getItem('binder30.v1')") or "{}")
            medir(historia, verdades)
            print("totales en pantalla:", historia[-1][2:])
            reales = [verdades[0][:9], verdades[0][9:]] if DOBLE else verdades[:3]
            print("páginas guardadas:", len(guardado.get("paginas", [])), f"(deben ser {len(reales)})")
            for i, pg in enumerate(guardado.get("paginas", [])):
                real = reales[i] if i < len(reales) else []
                leidas = [s.get("c") for s in pg["slots"]]
                esperadas = [v["id"] if v else None for v in real]
                idiomas = sum(1 for s, v in zip(pg["slots"], real) if v and s.get("c") == v["id"] and s.get("l") != v["lang"])
                mal = [(k, esperadas[k], leidas[k]) for k in range(len(esperadas)) if leidas[k] != esperadas[k]]
                print(f"  página {i + 1}: {sum(1 for x in leidas if x)} cartas; bolsillos distintos de lo esperado: {mal or 'ninguno'}; idioma mal: {idiomas}")
            # corrección a mano: tocar una carta en la cámara y quitarla del binder
            c.js("$('btnCerrar').click()")
            for _ in range(60):
                if c.js("escaner.visibles().length > 0 && sesion !== null"):
                    break
                time.sleep(0.25)
            antes = c.js("totalBinder()")
            tocada = c.js("""(() => {
                const p = escaner.visibles()[0], b = capa.getBoundingClientRect(), cj = escaner.caja(p);
                const e = Math.min(b.width / capa.width, b.height / capa.height), k = capa.width / video.videoWidth;
                capa.dispatchEvent(new MouseEvent('click', { clientX: b.left + (b.width - capa.width * e) / 2 + cj.cx * k * e,
                                                             clientY: b.top + (b.height - capa.height * e) / 2 + cj.cy * k * e }));
                return $('hoja').hidden ? null : [p.carta, precioDe(datos(p))];
            })()""")
            c.js("[...document.querySelectorAll('#hojaDentro button')].find(b => b.textContent.startsWith('Dejar vacío')).click()")
            time.sleep(1.5)
            print(f"tocar y corregir: se abrió para {tocada}; total {antes:.2f} -> {c.js('totalBinder()'):.2f}; "
                  f"páginas {c.js('guardado.paginas.length')}")
            print("errores de JavaScript:", [e.get("exception", {}).get("description", e.get("text")) for e in c.errores])
        finally:
            chrome.terminate()
            chrome.wait(20)
    srv.shutdown()


if __name__ == "__main__":
    main()
