"""Downloads Terrain3D v1.0.0 for Godot 4.3 (MIT licence) into addons/terrain_3d.
The add-on is about 50 MB of compiled libraries, so it is fetched rather than kept in git.

    py tools/fetch_terrain3d.py      (run from the godot/ folder)
"""
import io, shutil, urllib.request, zipfile
from pathlib import Path

URL = ("https://github.com/TokisanGames/Terrain3D/releases/download/v1.0.0-stable/"
       "terrain3D-1.0.0-stable-godot4.3.zip")

dest = Path("addons/terrain_3d")
if dest.exists():
    shutil.rmtree(dest)
data = urllib.request.urlopen(URL, timeout=300).read()
with zipfile.ZipFile(io.BytesIO(data)) as z:
    for name in z.namelist():
        if name.startswith("addons/terrain_3d/") and not name.endswith("/"):
            out = Path(name)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(z.read(name))
print(f"Terrain3D installed in {dest.resolve()}")
