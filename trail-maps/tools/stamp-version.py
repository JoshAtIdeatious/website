#!/usr/bin/env python3
"""Stamp a fresh version on every JS/CSS URL in index.html and builder/index.html so browsers never mix
cached old modules with new ones after a deploy. Run before committing changes:
    python3 trail-maps/tools/stamp-version.py
"""
import pathlib, re, time
root = pathlib.Path(__file__).resolve().parent.parent
html = root / 'index.html'
v = time.strftime('%Y%m%d%H%M%S')
mods = sorted(p.name for p in (root / 'js').glob('*.js'))
imap = ',\n'.join(f'      "./js/{m}": "./js/{m}?v={v}"' for m in mods)
block = f'<script type="importmap">\n  {{\n    "imports": {{\n{imap}\n    }}\n  }}\n  </script>'
s = html.read_text()
s = re.sub(r'<script type="importmap">.*?</script>', '', s, flags=re.S)
s = re.sub(r'css/app\.css(\?v=\w+)?', f'css/app.css?v={v}', s)
s = re.sub(r'<script type="module" src="js/main\.js(\?v=\w+)?"></script>',
           f'{block}\n  <script type="module" src="js/main.js?v={v}"></script>', s)
html.write_text(s)

# The map builder: same modules, one folder down.
html = root / 'builder' / 'index.html'
imap = ',\n'.join(f'      "../js/{m}": "../js/{m}?v={v}"' for m in mods)
block = f'<script type="importmap">\n  {{\n    "imports": {{\n{imap}\n    }}\n  }}\n  </script>'
s = html.read_text()
s = re.sub(r'\s*<script type="importmap">.*?</script>', '', s, flags=re.S)
s = re.sub(r'"(builder\.css|config\.js)(\?v=\w+)?"', rf'"\1?v={v}"', s)
s = re.sub(r'<script type="module" src="builder\.js(\?v=\w+)?"></script>',
           lambda m: f'{block}\n  <script type="module" src="builder.js?v={v}"></script>', s)
html.write_text(s)
print('stamped', v, 'modules:', ', '.join(mods))
