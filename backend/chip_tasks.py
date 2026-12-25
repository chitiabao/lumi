import asyncio
from dataclasses import dataclass, field
from math import factorial
from threading import Event
from time import monotonic
from uuid import uuid4

import psutil
from fastapi import HTTPException

from engine import resources
from engine.chip import inspect, simulate, SOLVER
from engine.circuit import compile_circuit
from schema.chip import ChipConfig, ChipRun


def execution_copy(config, table, mode) -> ChipConfig:
    copy = config.model_copy(deep=True)
    if copy.test.mode == 'single':
        if mode == 'reroute':
            raise ValueError('单次相干测试不支持重新选路')
        return copy
    if mode == 'fixed' and not table:
        raise ValueError('固定复测缺少基线控制表')
    copy.control.table = dict(table) if mode == 'fixed' else {}
    copy.control.word = ''
    return copy


def estimate(config, root):
    issues = inspect(config)
    states = channels = instances = records = 0
    mode = config.test.mode
    samples = len(config.test.wavelengths) if mode == 'sweep' else 1
    if not issues:
        net = compile_circuit(config.design, [config.test.centerNm])
        instances, channels = len(net.models), len(net.inputs)
        states = 2**len(config.design.switches) if mode != 'single' else 1
        records = (factorial(channels) if mode in ('all', 'sweep') else 1) * samples * channels
    size = len(config.model_dump_json().encode()) + instances * 1800 + (records + states * channels) * (1200 + 100 * channels)
    host = resources.snapshot(root)
    if (host.availableBytes is None or host.diskFreeBytes is None or
            size * 10 > host.availableBytes * .8 or size * 3 > host.diskFreeBytes * .9):
        issues.append(dict(path=config.design.root, field='resources', message='内存或磁盘预算不足或不可测',
                           action='减少采样点，检查可用资源后重试'))
    return dict(kind='chip', instances=instances, channels=channels, states=states, samples=samples,
                records=records, bytes=size, issues=issues)


@dataclass
class ChipJob:
    snapshot: dict
    design: object
    store: object
    stop: Event = field(default_factory=Event)
    result: ChipRun | None = None
    listeners: set = field(default_factory=set)

    def update(self, **values):
        self.snapshot.update(sequence=self.snapshot['sequence'] + 1, **values)
        for queue in self.listeners:
            queue.put_nowait(self.snapshot.copy())

    def cancel(self):
        if self.snapshot['status'] in ('queued', 'running'):
            self.stop.set()
            self.update(status='cancelled' if self.snapshot['status'] == 'queued' else 'cancelling')
        return self.snapshot

    def make_run(self, data, origin=None):
        s = self.snapshot
        return ChipRun(projectId=s['projectId'], revision=s['revision'], designVersion=self.design.designVersion,
                       taskId=s['taskId'], source='cache' if origin else 'live', origin=origin or s['taskId'],
                       solver=SOLVER, result=data)

    async def finish(self, data):
        self.publish(data)

    def publish(self, data, origin=None):
        run = self.make_run(data, origin)
        self.store.put_run(run)
        self.result = run
        self.update(status='complete', done=self.snapshot['total'])

    async def execute_chip(self, root):
        if self.stop.is_set():
            return
        loop = asyncio.get_running_loop()
        start = monotonic()
        last = start

        def progress(done, total):
            nonlocal last
            if self.stop.is_set():
                raise InterruptedError
            if monotonic() - last > .05 or done == total:
                last = monotonic()
                loop.call_soon_threadsafe(lambda: self.update(done=done, total=total))

        try:
            self.update(status='running')
            if self.stop.is_set():
                return
            check = estimate(self.design.config, root)
            if check['issues']:
                raise ValueError(check['issues'][0]['message'])
            data = await asyncio.to_thread(simulate, self.design.config, progress)
            if self.stop.is_set():
                raise InterruptedError
            mem = psutil.Process().memory_info()
            data['execution'] = dict(elapsedSec=monotonic() - start, processPeakBytes=getattr(mem, 'peak_wset', mem.rss),
                                     estimate=check)
            await self.finish(data)
        except InterruptedError:
            self.update(status='cancelled')
        except Exception as exc:
            self.update(status='failed', reason=f'{exc}，请检查条件后重试')


@dataclass(kw_only=True)
class ExperimentJob(ChipJob):
    mode: str
    before_config: ChipConfig
    before_result: dict
    paths: list[str]

    def update(self, *, run=None, report=None, **values):
        if 'status' in values:
            with self.store._connection(write=True) as db:
                changed = db.execute('''UPDATE attempts SET status=?, reason=?, run=?, report=?
                                        WHERE taskId=? AND status=?''',
                                     (values['status'], values.get('reason', ''),
                                      run.model_dump_json() if run else None,
                                      report.model_dump_json() if report else None,
                                      self.snapshot['taskId'], self.snapshot['status']))
                if not changed.rowcount:
                    self.stop.set()
                    super().update(status='cancelled', reason='实验已中断，停止写入')
                    return
            self.result = run
        super().update(**values)

    async def finish(self, data):
        from engine.chip_comparison import compare

        report = await asyncio.to_thread(compare, self.before_config, self.before_result,
                                         self.design.config, data, self.paths, self.mode)
        if self.stop.is_set():
            raise InterruptedError
        self.update(status='complete', done=self.snapshot['total'], run=self.make_run(data), report=report)


def enqueue_experiment(scheduler, store, design, task_id, mode, before_config, before_result, paths):
    total = 1 if design.config.test.mode == 'single' else 2**len(design.config.design.switches)
    snap = dict(taskId=task_id, kind='chip', projectId=design.projectId, revision=design.revision,
                designVersion=design.designVersion, status='queued', sequence=0, done=0, total=total)
    job = ExperimentJob(snap, design, store, mode=mode, before_config=before_config,
                        before_result=before_result, paths=paths)
    scheduler.chip_jobs[task_id] = job
    try:
        check = estimate(design.config, store.path.parent.parent)
        if check['issues']:
            job.update(status='failed', reason=check['issues'][0]['message'])
            return snap
        scheduler.jobs.put_nowait((job, None, None))
    except Exception as exc:
        job.update(status='failed', reason=f'实验排队失败，请重试。{exc}')
    return snap


def submit(scheduler, store, body):
    if body.requestId in scheduler.chip_requests:
        request, job = scheduler.chip_requests[body.requestId]
        if request != body:
            raise HTTPException(409, '请求编号已用于另一组条件')
        return job.snapshot
    design = store.get(body.projectId, body.revision)
    check = estimate(design.config, scheduler.store.root)
    if check['issues']:
        issue = check['issues'][0]
        raise HTTPException(422, dict(field=issue['field'], message=f"{issue['path']} {issue['message']}，{issue['action']}"))
    task_id = uuid4().hex
    snap = dict(taskId=task_id, kind='chip', projectId=body.projectId, revision=body.revision,
                designVersion=design.designVersion, status='queued', sequence=0, done=0, total=check['states'])
    job = ChipJob(snap, design, store)
    if not body.fresh:
        previous = next((r for r in store.runs(body.projectId, body.revision)
                         if r.source == 'live' and r.solver == SOLVER and 'test' in r.result
                         and 'switches' in r.result), None)
        if previous:
            job.publish(previous.result, previous.taskId)
    scheduler.chip_requests[body.requestId] = (body, job)
    scheduler.chip_jobs[task_id] = job
    if not job.result:
        scheduler.jobs.put_nowait((job, None, None))
    return snap
