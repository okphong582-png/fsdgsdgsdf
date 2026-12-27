// Chạy Python bằng Pyodide (WebAssembly): Python chỉ thấy thư mục làm việc, gắn ở /workspace.
import { loadPyodide } from '../node_modules/pyodide/pyodide.mjs';
import { writeSync, readFileSync } from 'node:fs';

const workspace = process.argv[2];
const py = await loadPyodide({
  jsglobals: { setTimeout, clearTimeout, setInterval, clearInterval, Object, Array, Promise, Error, Uint8Array, performance, crypto: globalThis.crypto },
  env: { HOME: '/workspace', PYTHONIOENCODING: 'utf-8' },
});
const out = (fd) => ({ write: (b) => { let n = 0; while (n < b.length) { try { n += writeSync(fd, b, n); } catch (e) { if (e.code !== 'EAGAIN') throw e; } } return b.length; } });
py.setStdout(out(1));
py.setStderr(out(2));
py.setStdin({ stdin: () => null });
py.FS.mkdirTree('/workspace');
py.FS.mount(py.FS.filesystems.NODEFS, { root: workspace }, '/workspace');
const lockKey = Symbol.for('sandbox.lock');
globalThis[lockKey](); delete globalThis[lockKey];

// Khởi động xong mới nhận việc, nhờ vậy server giữ sẵn được một tiến trình đã nạp Python.
const { script, args } = JSON.parse(readFileSync(0, 'utf8') || 'null') ?? process.exit(0);
py.globals.set('_argv', py.toPy([script, ...args]));
const code = py.runPython(`
import sys, os, runpy, traceback
os.chdir('/workspace')
sys.argv = list(_argv)
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[0])))
sys.path.insert(0, '/workspace')
sys.dont_write_bytecode = True
def _main():
    try:
        runpy.run_path(sys.argv[0], run_name='__main__')
        return 0
    except SystemExit as e:
        if e.code is None: return 0
        if isinstance(e.code, int): return e.code
        print(e.code, file=sys.stderr); return 1
    except BaseException as e:
        tb = e.__traceback__
        while tb and ('runpy' in tb.tb_frame.f_code.co_filename or tb.tb_frame.f_code.co_name == '_main'): tb = tb.tb_next
        traceback.print_exception(type(e), e, tb)
        return 1
_rc = _main()
sys.stdout.flush(); sys.stderr.flush()
_rc
`);
process.exit(code);
