"""Generate DtKit's original, short PCM alarm sounds without external samples."""
import math
import struct
import wave
from pathlib import Path

RATE = 22050
ROOT = Path(__file__).resolve().parents[1] / 'src-tauri' / 'assets' / 'alarm-tones'
TONES = {
    'dtkit-晨光.wav': [(523.25, 0.0), (659.25, .32), (783.99, .64)],
    'dtkit-水滴.wav': [(783.99, 0.0), (659.25, .29), (880.0, .58)],
    'dtkit-轻钟.wav': [(392.0, 0.0), (493.88, .38), (587.33, .76)],
}


def render(notes):
    samples = []
    for i in range(int(RATE * 2.6)):
        t = i / RATE
        value = 0.0
        for frequency, start in notes:
            elapsed = t - start
            if elapsed < 0:
                continue
            attack = min(1.0, elapsed / .012)
            decay = math.exp(-elapsed * 3.1)
            value += attack * decay * (math.sin(2 * math.pi * frequency * elapsed)
                + .19 * math.sin(2 * math.pi * frequency * 2.01 * elapsed)
                + .08 * math.sin(2 * math.pi * frequency * 3.02 * elapsed))
        samples.append(struct.pack('<h', round(max(-1, min(1, value * .23)) * 32767)))
    return b''.join(samples)


if __name__ == '__main__':
    ROOT.mkdir(parents=True, exist_ok=True)
    for name, notes in TONES.items():
        with wave.open(str(ROOT / name), 'wb') as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(RATE)
            output.writeframes(render(notes))
