"""Build from the repository root with a locked npm install and Go on PATH."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import os
import re
import shutil
import subprocess

here = Path(__file__).resolve().parent
root = here.parent
output = root / 'delivery' / 'TradeFinance-R6.1-win-x64.zip'


def build_site(work):
    site = work / 'site'
    subprocess.run([shutil.which('npm'), 'run', 'build', '--', '--outDir', site, '--emptyOutDir'],
                   cwd=root, check=True)
    index = site / 'index.html'
    html = index.read_text(encoding='utf8')
    bundle, = re.findall(r'src="/(assets/index-[\w-]+\.js)"', html)
    css, = re.findall(r'href="/(assets/index-[\w-]+\.css)"', html)
    files = {p.relative_to(site).as_posix() for p in site.rglob('*') if p.is_file()}
    if files != {'index.html', bundle, css}:
        raise ValueError('Unexpected static files')
    index.write_bytes(html.replace('/'+bundle, '/entry.js').encode())
    entry = (here / 'entry.js').read_text(encoding='utf8')
    (site / 'entry.js').write_bytes(entry.replace('APP_BUNDLE', bundle).encode())
    for p in sorted(site.rglob('*')):
        if p.is_file():
            print(sha256(p.read_bytes()).hexdigest(), p.relative_to(work).as_posix())
    for name in ['server.go', 'profile.go', 'main_windows.go']:
        shutil.copyfile(here / name, work / name)


def package(work):
    build_site(work)
    env = dict(os.environ, GOOS='windows', GOARCH='amd64', CGO_ENABLED='0', GOAMD64='v1',
               GO111MODULE='off', GOTOOLCHAIN='local', GOFLAGS='')
    subprocess.run(['go', 'version'], env=env, check=True)
    subprocess.run(['go', 'build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w -buildid=',
                    '-o', 'TradeFinance.exe', 'main_windows.go', 'profile.go', 'server.go'], cwd=work, env=env, check=True)
    goroot = subprocess.check_output(['go','env','GOROOT'], env=env, text=True).strip()
    files = {'TradeFinance.exe': (work / 'TradeFinance.exe').read_bytes(),
             '使用说明.html': (here / 'guide.html').read_text(encoding='utf8').encode(),
             'Go-LICENSE.txt': (Path(goroot) / 'LICENSE').read_bytes()}
    output.parent.mkdir(exist_ok=True)
    with ZipFile(output, 'w') as archive:
        for name, data in files.items():
            print(sha256(data).hexdigest(), name)
            entry = ZipInfo('TradeFinance-R6.1/' + name)
            entry.create_system = 0
            entry.external_attr = 32
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    print(sha256(output.read_bytes()).hexdigest(), output.name, output.stat().st_size, 'bytes')


if __name__ == '__main__':
    with TemporaryDirectory() as tmp:
        package(Path(tmp))
