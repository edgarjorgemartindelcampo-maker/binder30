#!/usr/bin/env python3
"""Prueba de punta a punta: la app en Chrome con tamaño de iPhone y una cámara simulada.

La "cámara" muestra la página A, pasa a la B y regresa a la A (con otra luz y movida).
Debe contar 2 páginas, con la suma correcta. Guarda capturas en la carpeta que se indique.
"""
import base64
import functools
import http.server
import json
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

from PIL import Image, ImageEnhance, ImageFilter

RAIZ = Path(__file__).resolve().parent.parent
SALIDA = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.gettempdir())
FPS = 5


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
        d = b""
        while len(d) < n:
            d += self.s.recv(n - len(d))
        return d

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


def video(destino):
    """A (6 s) → movimiento → B (6 s) → movimiento → A distinta (6 s)."""
    def cargar(n):
        return Image.open(RAIZ / "pruebas" / "paginas" / f"{n:02d}.jpg").convert("RGB").resize((1080, 1440))

    a, b = cargar(0), cargar(3)
    a2 = ImageEnhance.Brightness(a.transform(a.size, Image.Transform.AFFINE, (1, 0.008, -14, -0.008, 1, 12),
                                             fillcolor=(110, 85, 60))).enhance(1.15)

    def giro(x, y, t):
        junto = Image.new("RGB", (2160, 1440))
        junto.paste(x, (0, 0))
        junto.paste(y, (1080, 0))
        return junto.crop((int(1080 * t), 0, int(1080 * t) + 1080, 1440)).filter(ImageFilter.GaussianBlur(2))

    rnd = random.Random(1)

    def pulso(x):
        return x.transform(x.size, Image.Transform.AFFINE, (1, 0, rnd.uniform(-3, 3), 0, 1, rnd.uniform(-3, 3)),
                           Image.Resampling.BILINEAR, fillcolor=(110, 85, 60))

    cuadros = [a] * 30 + [giro(a, b, i / 6) for i in range(1, 6)] + [b] * 30 + \
        [giro(b, a2, i / 6) for i in range(1, 6)] + [a2] * 40
    with destino.open("wb") as f:
        f.write(f"YUV4MPEG2 W1080 H1440 F{FPS}:1 Ip A1:1 C420jpeg\n".encode())
        for c in map(pulso, cuadros):
            y, cb, cr = c.convert("YCbCr").split()
            f.write(b"FRAME\n" + y.tobytes() + cb.resize((540, 720)).tobytes() + cr.resize((540, 720)).tobytes())
    return len(cuadros) / FPS


def main():
    SALIDA.mkdir(parents=True, exist_ok=True)

    class Callado(http.server.SimpleHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Callado, directory=str(RAIZ / "app")))
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    with tempfile.TemporaryDirectory(dir=SALIDA) as tmp:
        cam = Path(tmp) / "camara.y4m"
        dur = video(cam)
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
            c.cmd("Emulation.setDeviceMetricsOverride", width=390, height=844, deviceScaleFactor=2, mobile=True)
            c.cmd("Page.navigate", url=os.environ.get("URL_APP") or f"http://127.0.0.1:{srv.server_port}/index.html")
            for _ in range(200):
                if c.js("document.getElementById('btnCamara') && !document.getElementById('btnCamara').disabled"):
                    break
                time.sleep(0.3)
            c.captura(SALIDA / "1-inicio.png")
            c.js("document.getElementById('btnCamara').click()")
            historia, inicio = [], time.time()
            fotos = {4.5: "2-pagina-a.png", 11.5: "3-pagina-b.png", 19.5: "4-regreso-a.png"}
            while time.time() - inicio < dur - 0.5:
                t = time.time() - inicio
                for momento in [m for m in fotos if t >= m]:
                    c.captura(SALIDA / fotos.pop(momento))
                e = c.js("[document.getElementById('estado').textContent, document.getElementById('totPagina').textContent,"
                         " document.getElementById('totBinder').textContent, document.getElementById('rotBinder').textContent,"
                         " document.getElementById('video').videoWidth+'x'+document.getElementById('video').videoHeight]")
                if not historia or historia[-1][1:] != e:
                    historia.append([round(t, 1)] + e)
                time.sleep(0.4)
            c.js("document.getElementById('btnMenu').click()")
            time.sleep(1)
            c.captura(SALIDA / "5-binder.png")
            c.js("document.getElementById('btn-faltantes').click(); document.querySelectorAll('#faltantes details')[4].open = true")
            time.sleep(1)
            c.captura(SALIDA / "6-faltantes.png")
            # exportaciones: se intercepta la entrega y se revisa lo que saldría
            c.js("window.salidas = []; entregar = async (n, b) => salidas.push([n, b.size, n.endsWith('.csv') ? (await b.text()).slice(0, 400) : '']); document.getElementById('btn-paginas').click(); document.getElementById('btnImagen').click(); document.getElementById('btnLista').click(); document.getElementById('btnFaltan').click()")
            time.sleep(2)
            c.js("document.getElementById('btnImagen').click()")
            time.sleep(0.5)
            for s_ in c.js("salidas"):
                print("exporta", s_)
            exportada = c.js("imagenBinder().then(b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); }))")
            (SALIDA / "7-exportada.jpg").write_bytes(base64.b64decode(exportada.split(",")[1]))
            guardado = json.loads(c.js("localStorage.getItem('binder30.v1')") or "{}")
            for h in historia:
                print(h)
            print("páginas guardadas:", len(guardado.get("paginas", [])))
            for pg in guardado.get("paginas", []):
                print("  ", [f"{s['c']}:{s['l']}" if s.get("c") else None for s in pg["slots"]])
            verdad = json.loads((RAIZ / "pruebas" / "indice.json").read_text())
            for n in (0, 3):
                print("  esperado", [f"{v['id']}:{v['lang']}" if v else None for v in verdad[n]["verdad"]])
            print("errores de JavaScript:", [e.get("exception", {}).get("description", e.get("text")) for e in c.errores])
        finally:
            chrome.terminate()
            chrome.wait(20)
    srv.shutdown()


if __name__ == "__main__":
    main()
