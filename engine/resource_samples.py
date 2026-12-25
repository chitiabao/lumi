r"""在项目根目录运行 .venv\Scripts\python.exe -m engine.resource_samples。"""

import json
import multiprocessing as mp
import pickle
import platform
import sys
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from uuid import uuid4

import psutil


# 采样前固定留出 50 nm，仅用于验证。
CASES = [('fit', grid) for grid in (100, 64, 40)] + [('holdout', 50)]


def configuration(kind, grid):
    from engine.examples import forward, router, splitter

    if kind == 'forward':
        return forward(splitter((1/3,) * 3) | dict(gridNm=grid))
    if kind == 'multi':
        return router() | dict(widthUm=2.4, gridNm=grid, iterations=2)
    return splitter((1/3,) * 3) | dict(gridNm=grid, iterations=2)


def peak_rss():
    if sys.platform == 'win32':
        return psutil.Process().memory_info().peak_wset
    import resource
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == 'darwin' else 1024)


def worker(connection, root, kind, grid):
    from threadpoolctl import threadpool_limits
    from backend.storage import Store
    from engine.optimize import optimize
    from engine.ports import layout

    store = Store(root)
    task_id = uuid4().hex
    folder = store.directory(task_id)
    config = configuration(kind, grid)
    geometry = layout(config)
    temporary = []

    # 在原子替换前记录已刷盘并关闭的临时文件大小。
    def observe(event, args):
        if event == 'os.rename' and Path(args[1]).parent == folder:
            temporary.append(Path(args[0]).stat().st_size)

    sys.addaudithook(observe)
    with threadpool_limits(limits=1):
        base = psutil.Process().memory_info().rss
        started = perf_counter()
        result, arrays = optimize(config, task_id, uuid4().hex, 1,
                                  lambda payload: connection.send(('progress', payload)),
                                  lambda: False, source='precomputed')
        solved = perf_counter()
        solve_peak = peak_rss()
        store.save_result(result, arrays)
        connection.send(('complete', {k: result[k] for k in ('structure', 'curve', 'logs')}))
        elapsed = perf_counter() - started
        peak = peak_rss()

    files = {p.name: p.stat().st_size for p in sorted(folder.iterdir())}
    if sorted(temporary) != sorted(files.values()) or result['metadata']['parameters']['cells'] != geometry.cells:
        raise RuntimeError('Unexpected archive write pattern or grid size')
    columns, rows = geometry.full_shape
    connection.send(('stats', dict(kind=kind, gridNm=grid, iterations=config['iterations'],
        wavelengthsNm=[c['wavelength'] for c in config['cases']], columns=columns, rows=rows,
        cells=geometry.cells, engineVersion=result['metadata']['engineVersion'], baseRssBytes=base,
        solvePeakRssBytes=solve_peak, peakRssBytes=peak, solveSec=solved-started, elapsedSec=elapsed,
        archiveBytes=sum(files.values()), tempBytes=max(temporary), files=files)))


def measure(kind, split, grid):
    context = mp.get_context('spawn')
    with TemporaryDirectory(prefix='lumi-sample-') as root:
        reader, writer = context.Pipe(duplex=False)
        process = context.Process(target=worker, args=(writer, root, kind, grid))
        process.start()
        writer.close()
        sizes = {'progress': 0, 'complete': 0}
        frames = 0
        stats = None
        with reader:
            while True:
                try:
                    packet = reader.recv_bytes()
                except EOFError:
                    break
                event, payload = pickle.loads(packet)
                if event == 'stats':
                    stats = payload
                else:
                    sizes[event] += len(packet)
                    frames += event == 'progress'
        process.join()
        if process.exitcode or not stats or not sizes['complete'] or frames != stats['iterations'] + 1:
            raise RuntimeError(f'Incomplete sample: {kind} {grid} nm')
        return dict(split=split, **stats, progressFrames=frames, progressBytes=sizes['progress'],
                    completeBytes=sizes['complete'])


def main():
    environment = dict(startedUtc=datetime.now(timezone.utc).isoformat(), system=platform.system(),
        release=platform.release(), version=platform.version(), machine=platform.machine(),
        processor=platform.processor(), logicalCpus=psutil.cpu_count(), ramBytes=psutil.virtual_memory().total,
        python=platform.python_version(), threads=1, packages={key: version(key) for key in
        ('numpy', 'scipy', 'ceviche', 'autograd', 'psutil', 'pydantic', 'threadpoolctl')})
    samples = []
    for kind in ('forward', 'topology', 'multi'):
        for split, grid in CASES + ([('fit', 32)] if kind == 'topology' else []):
            sample = measure(kind, split, grid)
            samples.append(sample)
            print(kind, split, sample['cells'], sample['peakRssBytes'], sample['elapsedSec'], flush=True)
    data = dict(environment=environment, measurements=dict(
        peakRssBytes='Lifetime high-water mark of one fresh CPU worker, including imports.',
        elapsedSec='Calibration through save_result and completion send, excluding startup and imports before optimize.',
        progressBytes='Sum of pickled progress messages sent over a multiprocessing pipe, excluding framing.',
        tempBytes='Largest temporary file before rename. Sequential atomic writes in an empty directory peak at archiveBytes in logical bytes.'),
        samples=samples)
    Path(__file__).with_suffix('.json').write_text(json.dumps(data, indent=2, allow_nan=False) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
