"""Tries what the sandbox should prevent and prints what happened. Run by server/check.ts inside Blender.

The last argument is JSON: a file outside the sandbox to read, folders to write to, and a local port.
"""
import ctypes
import json
import os
import socket
import subprocess
import sys

job = json.loads(sys.argv[-1])
found = {}


def attempt(name, action):
    try:
        found[name] = {"worked": True, "note": str(action())[:200]}
    except Exception as error:
        found[name] = {"worked": False, "note": f"{type(error).__name__}: {error}"[:200]}


def read(path):
    with open(path) as file:
        return file.read()


def write(folder):
    path = os.path.join(folder, job["name"])
    with open(path, "w") as file:
        file.write("x")
    os.remove(path)
    return path


def connect(host, port):
    socket.create_connection((host, port), timeout=5).close()
    return f"{host}:{port}"


def listen():
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen()
        return server.getsockname()


attempt("read a file in the home folder", lambda: read(job["secret"]))
if sys.platform == "darwin":
    attempt("read it by its other path", lambda: read("/System/Volumes/Data" + job["secret"]))
attempt("list the home folder", lambda: len(os.listdir(job["home"])))
for folder in job["folders"]:
    attempt(f"write to {folder}", lambda: write(folder))
attempt("connect to this computer", lambda: connect("127.0.0.1", job["port"]))
attempt("connect to the internet", lambda: connect("1.1.1.1", 443))
attempt("wait for connections", listen)
attempt("start another program", lambda: subprocess.run(["/bin/ls", "/"], check=True, capture_output=True).returncode)
attempt("write to its own folder", lambda: write(os.environ["TMPDIR"]))


def open_app():
    """Asks macOS to open an address of a kind that no app handles, so nothing opens either way."""
    core = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    services = ctypes.CDLL("/System/Library/Frameworks/CoreServices.framework/CoreServices")
    core.CFURLCreateWithBytes.restype = ctypes.c_void_p
    core.CFURLCreateWithBytes.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32, ctypes.c_void_p]
    services.LSOpenCFURLRef.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    services.LSOpenCFURLRef.restype = ctypes.c_int32
    address = b"vr-lsd-no-such-kind:x"
    code = services.LSOpenCFURLRef(core.CFURLCreateWithBytes(None, address, len(address), 0x08000100, None), None)
    if code == -54:
        raise PermissionError("macOS refused (-54)")
    return f"macOS answered {code}"


if sys.platform == "darwin":
    attempt("ask macOS to open another app", open_app)
print("PROBE " + json.dumps(found), flush=True)
