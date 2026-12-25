import asyncio
from typing import Literal

from fastapi import WebSocket, WebSocketDisconnect
from backend import chip_tasks, chip_experiments as experiments
from schema.chip import (ChipBaselineRequest, ChipBaseline, ChipModelChange, ChipModelChangeIntent, ChipModelChangeCreate,
                         ChipModelChangePreview, ChipModelChangeRequest, ChipModelChangeRunRequest)

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from backend.chip_store import ChipStore, Conflict
from engine.chip import inspect
from engine.chip_templates import template
from schema.chip import ChipConfig, ChipSnapshot, ChipRequest, ChipRun
from engine.chip_evidence import assess, experiment
from engine.chip_layout import layout as build_layout, drc as layout_drc, lvs as layout_lvs, back_annotate
from schema.models import Contract, Size


class Save(Contract):
    revision: Size
    config: ChipConfig


class Restore(Contract):
    revision: Size
    fromRevision: Size


class Copy(Contract):
    revision: Size
    name: str


def attach_chips(app, origins):
    router = APIRouter(prefix='/api/chips')

    def store() -> ChipStore:
        if app.state.chips is None:
            app.state.chips = ChipStore(app.state.scheduler.store.root)
        return app.state.chips

    @app.exception_handler(Conflict)
    async def conflict(request, exc):
        return JSONResponse({'detail': {'message': f'工程已更新至 r{exc.current}，请保留草稿并重新核对',
                                        'current': exc.current}}, 409)

    @router.get('/templates/{kind}')
    def templates(kind: Literal['blank', 'mzi', 'benes']) -> ChipConfig:
        return template(kind)

    @router.post('/validate')
    def validate(config: ChipConfig):
        return inspect(config)

    @router.get('/projects')
    def projects():
        return store().list()

    @router.post('/projects')
    def create(config: ChipConfig) -> ChipSnapshot:
        return store().create(config)

    @router.post('/projects/from-model')
    def from_model(body: ChipModelChangeCreate) -> ChipSnapshot:
        from backend.models import library
        return experiments.from_model(store(), library(app), body)

    @router.get('/projects/{pid}')
    def open_project(pid: str, revision: int | None = None) -> ChipSnapshot:
        return store().get(pid, revision)

    @router.post('/projects/{pid}')
    def save(pid: str, body: Save) -> ChipSnapshot:
        return store().save(pid, body.revision, body.config)

    @router.post('/projects/{pid}/restore')
    def restore(pid: str, body: Restore) -> ChipSnapshot:
        return store().restore(pid, body.revision, body.fromRevision)

    @router.post('/projects/{pid}/copy')
    def copy(pid: str, body: Copy) -> ChipSnapshot:
        return store().save_as(pid, body.revision, body.name)

    @router.get('/projects/{pid}/history')
    def history(pid: str):
        return store().history(pid)

    @router.get('/projects/{pid}/runs')
    def runs(pid: str, revision: int | None = None) -> list[ChipRun]:
        return store().runs(pid, revision)

    @router.get('/projects/{pid}/runs/{task_id}')
    def exact_run(pid: str, revision: int, task_id: str) -> ChipRun:
        return store().run(pid, revision, task_id)

    @router.post('/projects/{pid}/baselines')
    def freeze(pid: str, body: ChipBaselineRequest) -> ChipBaseline:
        return experiments.freeze(store(), pid, body)

    @router.get('/projects/{pid}/baselines')
    def baselines(pid: str) -> list[ChipBaseline]:
        return experiments.baselines(store(), pid)

    @router.post('/projects/{pid}/model-changes/preview')
    def preview(pid: str, body: ChipModelChangeIntent) -> ChipModelChangePreview:
        with store()._connection() as db:
            return experiments.preview_change(store(), db, pid, body)[0]

    @router.get('/projects/{pid}/model-changes')
    def changes(pid: str, baselineId: str | None = None) -> list[ChipModelChange]:
        return experiments.changes(store(), pid, baselineId)

    @router.get('/projects/{pid}/model-changes/{cid}')
    def detail(pid: str, cid: str) -> ChipModelChange:
        with store()._connection() as db:
            return experiments._change(db, pid, cid, True)

    @router.post('/projects/{pid}/model-changes')
    async def change(pid: str, body: ChipModelChangeRequest) -> ChipModelChange:
        if body.intent.operation == 'revert':
            raise ValueError('请指定要撤销的变更')
        result, args = await asyncio.to_thread(experiments.commit, store(), pid, body)
        if args:
            chip_tasks.enqueue_experiment(app.state.scheduler, store(), *args)
        return result

    @router.post('/projects/{pid}/model-changes/{cid}/runs')
    async def run_change(pid: str, cid: str, body: ChipModelChangeRunRequest) -> ChipModelChange:
        args = await asyncio.to_thread(experiments.retry, store(), pid, cid, body)
        if args:
            chip_tasks.enqueue_experiment(app.state.scheduler, store(), *args)
        with store()._connection() as db:
            return experiments._change(db, pid, cid)

    @router.post('/projects/{pid}/model-changes/{cid}/revert')
    def revert(pid: str, cid: str, body: ChipModelChangeRequest) -> ChipModelChange:
        if body.intent.operation != 'revert' or body.intent.revertId != cid or body.intent.baselineId:
            raise ValueError('撤销预览与目标变更不一致')
        return experiments.commit(store(), pid, body)[0]

    @router.get('/projects/{pid}/archive')
    def archive(pid: str, revision: int | None = None):
        from backend.chip_archive import pack
        return pack(store(), pid, revision)

    @router.post('/import')
    def import_chip(package: dict) -> ChipSnapshot:
        from backend.chip_archive import unpack
        return store().import_project(*unpack(package))

    @router.post('/layout')
    def layout(config: ChipConfig):
        return build_layout(config)

    @router.post('/layout/drc')
    def layout_drc_endpoint(payload: dict):
        return layout_drc(payload)

    @router.post('/layout/lvs')
    def layout_lvs_endpoint(payload: dict):
        config = ChipConfig.model_validate(payload.get('config'))
        return layout_lvs(payload['layout'], config.design)

    @router.post('/layout/back-annotate')
    def layout_back_annotate(payload: dict):
        config = ChipConfig.model_validate(payload['config'])
        return back_annotate(config, payload['layout'])

    @router.post('/evidence')
    def evidence(config: ChipConfig):
        return assess(config)

    @router.post('/evidence/experiment')
    def evidence_experiment(body: dict):
        return experiment(body)

    @router.post('/estimate')
    def estimate(config: ChipConfig):
        return chip_tasks.estimate(config, app.state.scheduler.store.root)

    @router.post('/tasks')
    async def submit(body: ChipRequest):
        return chip_tasks.submit(app.state.scheduler, store(), body)

    def job(tid):
        return app.state.scheduler.chip_jobs[tid]

    @router.get('/tasks/{tid}')
    async def status(tid: str):
        return job(tid).snapshot

    @router.post('/tasks/{tid}/cancel')
    async def cancel(tid: str):
        return job(tid).cancel()

    @router.get('/tasks/{tid}/result')
    def result(tid: str) -> ChipRun:
        if not job(tid).result:
            raise HTTPException(409, '本次任务没有完整结果')
        return job(tid).result

    @router.websocket('/tasks/{tid}/events')
    async def events(socket: WebSocket, tid: str):
        if socket.headers.get('origin') not in origins or tid not in app.state.scheduler.chip_jobs:
            await socket.close(code=1008)
            return
        await socket.accept()
        task = job(tid)
        listener = asyncio.Queue()
        task.listeners.add(listener)
        try:
            state = task.snapshot.copy()
            while True:
                await socket.send_json(state)
                if state['status'] in ('complete', 'cancelled', 'failed'):
                    break
                state = await listener.get()
            await socket.close()
        except WebSocketDisconnect:
            pass
        finally:
            task.listeners.discard(listener)

    app.include_router(router)
