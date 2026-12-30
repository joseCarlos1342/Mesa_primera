"""Partitura de la campaña. Se reutilizan los instrumentos sin modificar el promo anterior."""
from pathlib import Path
import sys
sys.dont_write_bytecode = True
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root.parent / 'promo' / 'scripts'))
import make_music_v2 as score

score.MUSIC_DIR = score.SFX_DIR = str(root / 'assets')
score.build_sfx()
score.build_music_track('musica.wav', 120, [
    (0, 7, .1, .56, .48), (7, 26, .5, .76, .53),
    (26, 39, .62, .6, .46), (39, 49, .71, .68, .51),
    (49, 59, .94, .87, .65), (59, 73, .64, .76, .52),
    (73, 89, .36, .43, .42), (89, 101, .09, .19, .25),
    (101, 111, .5, .65, .6), (111, 120, .77, .92, .60)
], seed=41, bpm=96)
