#!/usr/bin/env python3
"""Rebuilds every image in assets/ from neutral sample data (see CONTRIBUTING, "Store images").

Needs Google Chrome, Pillow, pngquant and oxipng. Run from the repository root after
scripts/render-samples.ts has written assets/src/*.html:

    python3 scripts/images.py

It captures each sample page at 2x and trims it below the content, frames the store pages with
scripts/frames/*.html at 1600x1000, puts the README's light, dark and waiting panels side by side,
then compresses everything it wrote."""
import os, re, shutil, subprocess, tempfile
from PIL import Image, ImageDraw

ROOT = os.getcwd()
SRC = os.path.join(ROOT, 'assets/src')
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
PROFILE = tempfile.mkdtemp(prefix='cb-chrome-')


def chrome(url, out, width, height, scale=1):
    subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
                    '--no-default-browser-check', f'--user-data-dir={PROFILE}', f'--force-device-scale-factor={scale}',
                    f'--window-size={width},{height}', '--virtual-time-budget=1500', f'--screenshot={out}', url],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)


def sample(name):
    """assets/src/<name>.html -> .png at 2x, cropped to the page width, trimmed below the content."""
    html = os.path.join(SRC, f'{name}.html')
    out = os.path.join(SRC, f'{name}.png')
    width = int(re.search(r'body\{width:(\d+)px\}', open(html).read()).group(1))
    chrome(f'file://{html}', out, max(500, width), 1800, 2)
    im = Image.open(out).convert('RGB')
    im = im.crop((0, 0, width * 2, im.height))
    px, bg, last = im.load(), im.load()[2, im.height - 2], 0
    for y in range(im.height - 1, -1, -1):
        if any(sum(abs(a - b) for a, b in zip(px[x, y], bg)) > 12 for x in range(0, width * 2, 3)):
            last = y
            break
    im.crop((0, 0, width * 2, min(im.height, last + 24))).save(out)


def rounded(im, radius=24):
    im = im.convert('RGBA')
    mask = Image.new('L', im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1], radius=radius, fill=255)
    im.putalpha(mask)
    return im


def compress(path):
    subprocess.run(['pngquant', '--quality=80-95', '--speed', '1', '--strip', '--force', '--output', path, path], check=True)
    subprocess.run(['oxipng', '-q', '-o', '4', '--strip', 'safe', path], check=True)


names = [f[:-5] for f in sorted(os.listdir(SRC)) if f.endswith('.html') and not re.match(r'(cover|shot\d)\.html$', f)]
for name in names:
    sample(name)

written = []
for frame in ['frame.css', 'cover.html', 'shot1.html', 'shot2.html', 'shot3.html']:
    shutil.copy(os.path.join(ROOT, 'scripts/frames', frame), SRC)
for page, target in [('cover', 'assets/cover.png'), ('shot1', 'assets/screenshot-1.png'),
                     ('shot2', 'assets/screenshot-2.png'), ('shot3', 'assets/screenshot-3.png')]:
    chrome(f'file://{SRC}/{page}.html', os.path.join(ROOT, target), 1600, 1000)
    written.append(target)

os.makedirs(os.path.join(ROOT, 'assets/readme'), exist_ok=True)
for lang in ['en', 'zh']:
    panels = [rounded(Image.open(f'{SRC}/{n}.png')) for n in [f'panel-{lang}-light', f'panel-{lang}-dark', f'waiting-{lang}']]
    gap = 48
    sheet = Image.new('RGBA', (sum(p.width for p in panels) + gap * (len(panels) - 1), max(p.height for p in panels)), (0, 0, 0, 0))
    x = 0
    for p in panels:
        sheet.paste(p, (x, 0), p)
        x += p.width + gap
    sheet.save(os.path.join(ROOT, f'assets/readme/panel-{lang}.png'))
    written.append(f'assets/readme/panel-{lang}.png')
    for kind in ['welcome', 'settings']:
        rounded(Image.open(f'{SRC}/{kind}-{lang}-light.png')).save(os.path.join(ROOT, f'assets/readme/{kind}-{lang}.png'))
        written.append(f'assets/readme/{kind}-{lang}.png')

for path in written:
    compress(os.path.join(ROOT, path))
    print(f'{path}: {os.path.getsize(os.path.join(ROOT, path)) // 1024} KB')
shutil.rmtree(PROFILE, ignore_errors=True)
