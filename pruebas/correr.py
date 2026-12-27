#!/usr/bin/env python3
"""Sirve el proyecto, abre una página de prueba en Chrome sin ventana y muestra lo que reporta.

Uso: correr.py [pruebas/banco.html] [opciones extra de Chrome...]
"""
import functools
import http.server
import json
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
listo = threading.Event()
resultado = {}


class Manejador(http.server.SimpleHTTPRequestHandler):
    def do_POST(self):
        resultado.update(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(204)
        self.end_headers()
        listo.set()

    def log_message(self, format, *args):
        pass


def main():
    pagina = sys.argv[1] if len(sys.argv) > 1 else "pruebas/banco.html"
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Manejador, directory=str(RAIZ)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory() as perfil:
        chrome = subprocess.Popen(
            ["google-chrome-stable", "--headless=new", f"--user-data-dir={perfil}", "--no-first-run",
             "--remote-debugging-port=0", *sys.argv[2:], f"http://127.0.0.1:{srv.server_port}/{pagina}"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ok = listo.wait(1500)
        chrome.terminate()
        chrome.wait(20)
    srv.shutdown()
    print(json.dumps(resultado, indent=1, ensure_ascii=False) if ok else "sin respuesta en 25 min")


if __name__ == "__main__":
    main()
