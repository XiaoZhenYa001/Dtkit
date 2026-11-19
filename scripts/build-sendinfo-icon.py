"""Render the component's authored phone/link symbol to Windows icon resources."""
from pathlib import Path
from PIL import Image, ImageDraw

destination = Path(__file__).resolve().parents[1] / 'components/sendinfo-receiver/assets'
destination.mkdir(parents=True, exist_ok=True)
image = Image.new('RGBA', (256, 256))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((8, 8, 248, 248), radius=64, fill='#176e70')
draw.rounded_rectangle((61, 38, 159, 216), radius=20, outline='#f5fffb', width=13)
draw.line((98, 193, 122, 193), fill='#f5fffb', width=9)
draw.rounded_rectangle((127, 88, 228, 169), radius=16, fill='#176e70')
draw.line((131, 112, 206, 112), fill='#bbedcf', width=12)
draw.line((185, 91, 207, 112, 185, 133), fill='#bbedcf', width=12, joint='curve')
draw.line((204, 151, 132, 151), fill='#f5fffb', width=12)
draw.line((153, 130, 131, 151, 153, 172), fill='#f5fffb', width=12, joint='curve')
image.save(destination / 'icon.png')
image.save(destination / 'icon.ico', sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
(destination / 'icon.rgba').write_bytes(image.resize((32,32), Image.Resampling.LANCZOS).tobytes())
