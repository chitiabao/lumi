from __future__ import annotations

import asyncio
from time import monotonic
from uuid import uuid4

import psutil
from fastapi import APIRouter, HTTPException
from pydantic import Field

from backend.device_store import DeviceStore
from backend.chip_store import ChipStore
from backend.model_store import ChipModelStore
from engine import resources
from engine.chip import wavelengths
from engine.chip_extraction import _device, _digest, _METHOD, check_calibration, extract, suggested_mapping
from engine.chip_evidence import _digest as structure_digest
from engine.device import MODEL
from schema.chip import (ChipModel, ChipLibraryEntry, Id, ChipExtraction, ChipExtractionCreate, ChipExtractionRequest,
                         ChipExtractionPreflight, ChipExtractionPublish)
from schema.models import Contract, Size


class ExtractModelRequest(Contract):
    deviceProjectId: str = Field(min_length=1)
    revision: Size
    taskId: str = Field(min_length=1)
    structureVersion: str = Field(min_length=1)
    id: Id
    name: str = Field(min_length=1, max_length=128)
    version: str = Field(min_length=1, max_length=128)
    portMap: dict[str, str]
    wavelengths: list[float] = Field(min_length=1, max_length=501)
    save: bool = False


def library(app):
    if app.state.models is None:
        app.state.models = ChipModelStore(app.state.scheduler.store.root)
    return app.state.models


def _source(body, app):
    scheduler = app.state.scheduler
    project = DeviceStore(scheduler.store.root).get(body.deviceProjectId, body.revision)
    if project.taskId != body.taskId or project.structureVersion != body.structureVersion:
        raise ValueError('器件项目、任务和结构版本不匹配')
    task = scheduler.tasks.get(body.taskId)
    store = task.store if task else scheduler.store
    try:
        result, density = store.replay(body.taskId)
    except FileNotFoundError as exc:
        raise ValueError('缺少器件任务结果或复算数据') from exc
    if result.taskId != body.taskId or result.config != project.config:
        raise ValueError('任务结果与器件工程配置不匹配')
    if result.structure.version != body.structureVersion:
        raise ValueError('任务结果与结构版本不匹配')
    return result.config.model_dump(exclude_none=True), density


def _preflight(body, app):
    config, density = _source(body, app)
    mapping = body.portMap or suggested_mapping(config['ports'])
    issues = []
    try:
        _device(config, mapping)
    except ValueError as exc:
        issues.append(str(exc))
    samples = set(body.wavelengths)
    if len(samples) != len(body.wavelengths) or any(round(n, 2) != n for n in samples):
        issues.append('波长必须互异，最多两位小数')
    if body.mergeVersion:
        previous = library(app).get(body.id, body.mergeVersion)
        if previous.version == body.version:
            issues.append('补采样请使用新的发布版本')
        samples.update(map(float, previous.model.samples))
    required = set()
    if body.chipProjectId:
        if not body.chipRevision:
            raise ValueError('请选择来源芯片修订')
        store = app.state.chips or ChipStore(app.state.scheduler.store.root)
        required = set(wavelengths(store.get(body.chipProjectId, body.chipRevision).config))
    missing = sorted(required - samples)
    if len(required | samples) > 501:
        issues.append('合并后超过 501 点，请缩减测试集')
    if missing:
        issues.append('来源芯片缺少采样 ' + '、'.join(f'{n:g}' for n in missing) + ' nm')
    estimate = resources.extraction_estimate(config, len(samples))
    host = resources.snapshot(app.state.scheduler.store.root)
    decision = resources.decide(dict(config, iterations=0), host, estimate)
    if decision.risk == 'insufficient':
        issues.extend(decision.reasons)
    key = structure_digest(dict(request=body.model_dump(), config=config, density=density.tolist(),
                                method=_METHOD, solver=MODEL, samples=sorted(samples), required=sorted(required)))
    info = ChipExtractionPreflight(portMap=mapping, wavelengths=sorted(samples), missing=missing,
             solves=estimate.workload.forward + estimate.workload.calibrations, digest=key, issues=issues,
             resources=dict(estimate=estimate.model_dump(), decision=decision.model_dump(), host=host.model_dump()))
    return info, config, density


def _checked(body, app, expected=None):
    info, config, density = _preflight(body, app)
    if expected is not None and expected != info.digest:
        raise HTTPException(409, '提取条件已变化，请重新预检')
    if info.issues:
        raise ValueError('；'.join(info.issues))
    return info, config, density


def _entry(body, info, config, density, progress=None, evidence=None):
    model = extract(config, density, body.structureVersion, info.wavelengths, port_map=info.portMap,
                    progress=progress, calibration_progress=progress)
    source = body.model_dump(exclude={'wavelengths', 'chipProjectId', 'chipRevision', 'mergeVersion'})
    model.calibration['source'] = dict(source, portMap=info.portMap)
    digest = _digest(model)
    model.id = 'extracted_' + digest[:24]
    model.calibration['digest'] = digest
    if evidence is not None:
        evidence.update(failures=model.calibration['failures'], tolerances=model.calibration['tolerances'],
                        method=_METHOD, modelDigest=digest)
    check_calibration(model)
    return ChipLibraryEntry(id=body.id, version=body.version, name=body.name, model=model,
                            deviceProjectId=body.deviceProjectId, taskId=body.taskId,
                            structureVersion=body.structureVersion,
                            structureDigest=structure_digest(model.calibration['structure']),
                            portMap=info.portMap, references=[])


class ExtractionJob:
    snapshot = {'kind': 'extraction'}

    def __init__(self, job, app):
        self.job = job
        self.app = app

    def execute(self):
        job, store = self.job, self.app.state.models
        start = monotonic()
        done = 0
        try:
            job.status = 'running'
            if store.update(job).status != 'running':
                return
            info, config, density = _checked(job.request, self.app, job.digest)

            def progress(nm, stage):
                nonlocal done
                job.done = done
                job.stage = f'{nm:g} nm · {stage}'
                if store.update(job).status != 'running':
                    raise InterruptedError
                done += 1

            entry = _entry(job.request, info, config, density, progress, job.evidence)
            if done != job.total:
                raise ValueError('场求解计数与预检不一致，请重新核对端口标定')
            job.done = done
            job.status = 'complete'
            job.entry = entry
            job.previewDigest = structure_digest(entry.model_dump())
        except InterruptedError:
            return
        except Exception as exc:
            if job.evidence.get('failures'):
                job.done = done
            job.status = 'failed'
            job.reason = str(exc)
            job.entry = None
        mem = psutil.Process().memory_info()
        job.evidence.update(elapsedSec=monotonic()-start, processPeakBytes=getattr(mem, 'peak_wset', mem.rss))
        store.update(job)


def attach_models(app):
    router = APIRouter(prefix='/api/chips/models')

    @router.get('', response_model=list[ChipLibraryEntry])
    def models():
        return library(app).list()

    @router.post('/source')
    def editable_source(model: ChipModel):
        check_calibration(model)
        try:
            source = model.calibration['source']
            request = ChipExtractionRequest(**source, wavelengths=list(map(float, model.samples)))
            config, density = _source(request, app)
            task = app.state.scheduler.tasks.get(request.taskId)
            if not task or task.snapshot['status'] != 'complete':
                raise ValueError('来源任务不可打开')
            if (_device(config, request.portMap) != model.calibration['config']
                    or request.structureVersion != model.version
                    or model.calibration.get('portMap', request.portMap) != request.portMap
                    or model.calibration['structure']['density'] != density.T.ravel().tolist()):
                raise ValueError('来源不一致')
        except (KeyError, ValueError, TypeError, OSError) as exc:
            raise ValueError('仅模型快照，无法打开来源') from exc
        return dict(deviceProjectId=request.deviceProjectId, revision=request.revision)

    @router.post('/extract', response_model=ChipLibraryEntry)
    def extract_model(body: ExtractModelRequest):
        request = ChipExtractionRequest(**body.model_dump(exclude={'save'}))
        if not body.portMap:
            raise ValueError('portMap 不能为空')
        entry = _entry(request, *_checked(request, app))
        if body.save:
            return library(app).put(entry)
        return library(app).with_references([entry])[0]

    @router.post('/preflight')
    def preflight(body: ChipExtractionRequest) -> ChipExtractionPreflight:
        return _preflight(body, app)[0]

    @router.post('/extractions')
    async def create(body: ChipExtractionCreate) -> ChipExtraction:
        info, _, _ = await asyncio.to_thread(_checked, body.request, app, body.digest)
        job = ChipExtraction(**body.model_dump(), taskId=uuid4().hex, status='queued', done=0, total=info.solves)
        job, created = library(app).start(job)
        if created:
            try:
                app.state.scheduler.jobs.put_nowait((ExtractionJob(job.model_copy(deep=True), app), None, None))
            except asyncio.QueueFull:
                job.status = 'failed'
                job.reason = '队列已满，请重试'
                library(app).update(job)
        return job

    @router.get('/extractions')
    def jobs(deviceProjectId: str, revision: int) -> list[ChipExtraction]:
        return library(app).extractions(deviceProjectId, revision)

    @router.get('/extractions/{tid}')
    def read(tid: str) -> ChipExtraction:
        return library(app).extraction(tid)

    @router.post('/extractions/{tid}/cancel')
    def cancel(tid: str) -> ChipExtraction:
        return library(app).cancel(tid)

    @router.post('/extractions/{tid}/publish')
    def publish(tid: str, body: ChipExtractionPublish) -> ChipLibraryEntry:
        job = read(tid)
        if job.status != 'published':
            info, _, _ = _preflight(job.request, app)
            if job.digest != info.digest:
                raise HTTPException(409, '提取来源已变化，请重新预览')
        return library(app).publish(tid, body.digest)

    app.include_router(router)
