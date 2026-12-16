"""Write a per-user launchd job for the signed Remote Shell server."""
import plistlib
import sys
from pathlib import Path

app, output, label = sys.argv[1:]
app = Path(app).resolve()
binary = app / 'Contents/MacOS/RemoteShell'
if not binary.is_file():
    raise SystemExit(f'Missing {binary}')
log = str(Path.home() / 'Library/Logs' / (label.removeprefix('com.') + '.log'))
job = {
    'Label': label,
    'ProgramArguments': [str(binary)],
    'AssociatedBundleIdentifiers': ['com.thinkoff.remoteshell'],
    'RunAtLoad': True,
    'KeepAlive': True,
    'StandardOutPath': log,
    'StandardErrorPath': log,
}
with open(output, 'wb') as f:
    plistlib.dump(job, f)
