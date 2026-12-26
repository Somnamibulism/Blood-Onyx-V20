"""Build only tracked Foundry files. No push, tags, or uploads."""
import json
import pathlib
import re
import subprocess
import sys
import zipfile

root = pathlib.Path(__file__).resolve().parents[1]
manifest = json.loads((root / 'system.json').read_text(encoding='utf-8'))
version = manifest['version']
match = re.fullmatch(r'\d+\.\d+\.\d+-ru\.(\d+)', version)
if not match or manifest['id'] != 'vtm-v20':
    raise SystemExit('Wrong version or system id')
rev = match[1]
name = f'blood-onyx-v20-ru{rev}.zip'
repo = 'Somnamibulism/Blood-Onyx-V20'
if (manifest['download'] != f'https://github.com/{repo}/releases/download/v{version}/{name}'
        or manifest['manifest'] != f'https://raw.githubusercontent.com/{repo}/main/system.json'):
    raise SystemExit('Foundry manifest and release are inconsistent')
paths = subprocess.check_output(['git', 'ls-files', '-z'], cwd=root).decode().split('\0')
dirs = ('module/', 'templates/', 'styles/', 'assets/', 'fonts/', 'lang/', 'VTM icons/', 'Compendium header images/', 'tests/')
files = {'system.json', 'template.json', 'vtm-v20.mjs', 'BUILD-INFO.json', 'LICENSE', '.gitignore'}
use = sorted(p for p in paths if p and (p in files or p.startswith(dirs) or
    ('/' not in p and p.endswith('.md')) or re.fullmatch(r'packs/[^/]+/\.gitkeep',p)))
required = files.union(manifest['styles'],manifest['esmodules'],
    [l['path'] for l in manifest['languages']], [p['path']+'/.gitkeep' for p in manifest['packs']],
    [p['banner'].removeprefix('systems/vtm-v20/') for p in manifest['packs']],
    ['module/chronicle.mjs','module/blood-ledger.mjs','templates/vampire-sheet.hbs',f'CHANGELOG-RU.{rev}.md'])
if required.difference(use):
    raise SystemExit(f'Missing {required.difference(use)}')
out = pathlib.Path(sys.argv[1] if len(sys.argv)>1 else '/tmp') / name
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
    z.writestr('vtm-v20/','')
    for p in use:
        z.write(root/p, 'vtm-v20/'+p)
with zipfile.ZipFile(out) as z:
    if z.testzip() or json.loads(z.read('vtm-v20/system.json')) != manifest:
        raise SystemExit('ZIP verification failed')
print(f'{out}: {out.stat().st_size} bytes, {len(use)} files')
