import asyncio
import multiprocessing as mp
import os
from dataclasses import dataclass, field
from queue import Empty
from time import monotonic

import psutil

from backend import preflight
from engine import resources
from uuid import uuid4

from backend.storage import Store
from schema.device import DeviceProgress, DeviceTestResult
from schema.models import Cancelled, Complete, Failed

TERMINAL = {'complete', 'cancelled', 'failed'}
FAILURE = '计算失败，请检查参数并使用新的 requestId 重试'


def worker(job, messages, stop):
    try:
        from engine.optimize import fixed_test, optimize

        store = Store(job['root'])
        task_id = job['taskId']
        if 'test' in job:
            result, density = store.replay(task_id)
            if result.structure.version != job['test']['structureVersion']:
                raise ValueError('结构版本不可用')
            config = result.config.model_dump(exclude_none=True)
            output = fixed_test(config, density, job['test'])
            if output['source'] != 'live' or any(output[k] != v for k, v in job['test'].items()):
                raise ValueError('测试结果与请求不匹配')
            messages.put(('test', DeviceTestResult.model_validate(output).model_dump(exclude_none=True)))
            return

        def progress(payload):
            messages.put(('progress', payload))

        result, arrays = optimize(job['config'], task_id, job['structureVersion'],
                                  job['configVersion'], progress, stop.is_set)
        if stop.is_set():
            raise InterruptedError
        if (result['source'] != 'live' or result['structure']['version'] != job['structureVersion']
                or any(result[k] != job[k] for k in ('taskId', 'configVersion', 'config'))):
            raise ValueError('优化结果与请求不匹配')
        store.write_artifacts(result, arrays)
        messages.put(('complete', {k: result[k] for k in ('structure', 'curve', 'logs')}))
    except InterruptedError:
        messages.put(('cancelled', {}))
    except Exception as exc:
        reason = FAILURE
        if type(exc) is ValueError and len(exc.args) == 2:
            reason = f'{exc.args[0]}：{exc.args[1]}，请修正后重试'
        messages.put(('failed', {'reason': reason}))


@dataclass
class Task:
    snapshot: dict
    request: dict | None
    store: Store
    listeners: set = field(default_factory=set)
    stop: object = None

    def publish(self, event):
        data = event.model_dump(exclude_none=True)
        self.snapshot['sequence'] = event.sequence
        for listener in self.listeners:
            listener.put_nowait(data)

    def identity(self):
        return dict(taskId=self.snapshot['taskId'], sequence=self.snapshot['sequence'] + 1)

    def progress(self, payload):
        snap = self.snapshot
        if snap['status'] != 'running':
            return
        event = DeviceProgress(kind='progress', **self.identity(), **payload)
        if (event.iteration < snap['iteration'] or event.total != snap['total']
                or event.iteration > event.total or event.point.iteration != event.iteration):
            raise ValueError('迭代进度无效')
        if snap['curve'] and event.iteration == snap['iteration']:
            return
        snap['iteration'] = event.iteration
        snap['curve'].append(event.point.model_dump(exclude_none=True))
        snap['logs'].append(event.log.model_dump())
        snap['structure'] = event.structure.model_dump(exclude_none=True)
        self.publish(event)

    def finish(self, kind, payload):
        snap = self.snapshot
        if snap['status'] in TERMINAL:
            return
        identity = self.identity()
        if snap['status'] == 'cancelling' or kind == 'cancelled':
            event = Cancelled(kind='cancelled', **identity)
            payload = {}
        elif kind == 'complete':
            event = Complete(kind='complete', **identity, structureVersion=snap['structureVersion'])
            payload['iteration'] = snap['total']
        else:
            event = Failed(kind='failed', **identity, reason=payload['reason'])
        state = {**snap, **payload, 'status': event.kind, 'sequence': event.sequence}
        try:
            self.store.save_state(state, self.request)
        except OSError:
            event = Failed(kind='failed', **identity, reason='保存失败，请检查磁盘空间后重试')
            state = dict(snap, status='failed', reason=event.reason)
        self.snapshot = state
        self.publish(event)

    def cancel(self):
        if self.snapshot['status'] == 'queued':
            self.finish('cancelled', {})
        elif self.snapshot['status'] == 'running':
            self.snapshot['status'] = 'cancelling'
            self.stop.set()
            try:
                self.store.save_state(self.snapshot, self.request)
            except OSError:
                self.finish('cancelled', {})
        return self.snapshot


@dataclass
class Guard:
    decision: object
    consecutive: int = 0
    reason: str = ''
    peak: int = 0

    def sample(self, host, pid):
        try:
            info = psutil.Process(pid).memory_info()
            self.peak = max(self.peak, getattr(info, 'peak_wset', info.rss))
        except (psutil.Error, OSError):
            pass
        pressure = [name for name, free, budget in (
            ('内存', host.availableBytes, self.decision.memory),
            ('磁盘', host.diskFreeBytes, self.decision.disk))
            if budget and free is not None and free < budget.reserved / 2]
        self.consecutive = self.consecutive + 1 if pressure else 0
        if self.consecutive >= 2 and not self.reason:
            self.reason = '资源保护停止，' + '、'.join(pressure) + '余量持续过低，请释放资源后重试'


class Scheduler:
    def __init__(self, store, examples, target=worker):
        for key in ('OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'OMP_NUM_THREADS', 'NUMEXPR_NUM_THREADS', 'BLIS_NUM_THREADS'):
            os.environ[key] = '1'
        self.context = mp.get_context('spawn')
        self.target = target
        self.store = store
        self.timings = {}
        self.tasks = {}
        self.requests = {}
        self.versions = {}
        self.jobs = asyncio.Queue()
        self.chip_jobs = {}
        self.chip_requests = {}
        for snap, request in store.records():
            task = self.register(Task(snap, request, store))
            if snap['status'] not in TERMINAL:
                task.finish('failed', {'reason': '服务重启导致任务中断，请使用新的 requestId 重试'})
        self.load_examples(examples)

    def load_examples(self, examples):
        for snap, _ in examples.records():
            if snap['status'] != 'complete':
                continue
            try:
                result = examples.result(snap['taskId'])
            except (OSError, ValueError):
                continue
            if result.source == 'precomputed':
                self.register(Task(snap, None, examples))

    def register(self, task):
        self.tasks[task.snapshot['taskId']] = task
        self.versions[task.snapshot['structureVersion']] = task
        if task.request:
            self.requests[task.request['requestId']] = task
        return task

    def submit(self, request):
        snap = dict(kind='snapshot', taskId=uuid4().hex, structureVersion=uuid4().hex,
                    configVersion=request['configVersion'], status='queued', sequence=0,
                    iteration=0, total=request['config']['iterations'], curve=[], logs=[], format='photonic-v1')
        self.store.save_state(snap, request)
        task = self.register(Task(snap, request, self.store))
        self.jobs.put_nowait((task, None, None))
        return snap

    async def test(self, task, request, config):
        future = asyncio.get_running_loop().create_future()
        self.jobs.put_nowait((task, (request, config), future))
        return await future

    async def run(self):
        while True:
            task, test, future = await self.jobs.get()
            if task.snapshot['kind'] == 'extraction':
                await asyncio.to_thread(task.execute)
                continue
            if task.snapshot['kind'] == 'chip':
                await task.execute_chip(self.store.root)
                continue
            snap = task.snapshot
            if (future is None and snap['status'] != 'queued') or (future is not None and future.cancelled()):
                continue
            try:
                kind, payload = await self.execute(task, test)
                if future is None:
                    task.finish(kind, payload)
                    continue
            except Exception:
                kind, payload = 'failed', {'reason': FAILURE}
                if future is None:
                    task.finish(kind, payload)
                    continue
            if not future.done():
                future.set_result((kind, payload))

    async def execute(self, task, test):
        snap = task.snapshot
        config = test[1] if test else task.request['config']
        prediction, decision = preflight.check(config, self.store.root, test[0]['conditions'] if test else None)
        if decision.risk == 'insufficient':
            return 'failed', {'reason': '启动前复检未通过，请重试。' + '；'.join(decision.reasons + decision.suggestions)}
        guard = Guard(decision)
        job = dict(taskId=snap['taskId'], root=task.store.root)
        stop = self.context.Event()
        if test:
            job['test'] = test[0]
        else:
            job.update(task.request, structureVersion=snap['structureVersion'])
            task.stop = stop
            snap['status'] = 'running'
        messages = self.context.Queue()
        process = self.context.Process(target=self.target, args=(job, messages, stop), daemon=True)
        started = monotonic()
        due = started + 1
        process.start()
        try:
            while True:
                now = monotonic()
                if now >= due:
                    due = now + 1
                    guard.sample(resources.snapshot(self.store.root), process.pid)
                    if guard.reason:
                        if stop.is_set():
                            return 'failed', {'reason': guard.reason}
                        stop.set()
                try:
                    kind, payload = await asyncio.to_thread(messages.get, True, 0.1)
                except Empty:
                    if process.is_alive():
                        continue
                    try:
                        kind, payload = messages.get_nowait()
                    except Empty:
                        return 'failed', {'reason': guard.reason or '计算进程异常退出，请检查资源并重试'}
                if guard.reason:
                    if kind != 'progress':
                        return 'failed', {'reason': guard.reason}
                    continue
                if kind != 'progress':
                    if kind in ('complete', 'test') and not stop.is_set():
                        work = prediction.workload
                        count = work.calibrations + work.forward + work.adjoint
                        if count:
                            key = resources.timing_key(config, work, bool(test))
                            samples = self.timings.setdefault(key, [])
                            samples.append((work.cellSolves // count, count, monotonic() - started))
                            del samples[:-16]
                    return kind, payload
                task.progress(payload)
        finally:
            if process.is_alive():
                process.terminate()
            await asyncio.to_thread(process.join)
            process.close()
            messages.close()
            task.stop = None
