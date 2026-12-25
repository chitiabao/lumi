import asyncio
import os
import re
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from backend.chips import attach_chips, ChipStore
from backend.devices import attach_devices
from backend.models import attach_models
from backend.chip_verification import attach_chip_verifications
from backend.storage import EXAMPLES, Store, data_dir
from backend.tasks import TERMINAL, Scheduler, worker
from backend.templates import catalog
from schema.template import TemplateDetail, TemplateMeta
from backend import preflight
from engine.resources import REFERENCE_CELLS, REFERENCE_WORK
from schema.estimate import EstimateRequest, EstimateResponse
from engine.device import validate_config, validate_test
from schema.device import DeviceRequest, DeviceResult, DeviceSnapshot, DeviceTestRequest, DeviceTestResult
from schema.models import Health


def error(status, field, message, retryable=False):
    return HTTPException(status, detail=dict(field=field, message=message, retryable=retryable))


def create_app(root=None, examples=EXAMPLES, target=worker):
    port = int(os.environ.get('LUMI_STUDIO_PORT', '3000'))
    origins = [f'http://{host}:{port}' for host in ('localhost', '127.0.0.1')]

    @asynccontextmanager
    async def lifespan(app):
        app.state.scheduler = Scheduler(Store(root or data_dir()), Store(examples), target)
        app.state.templates = catalog(app.state.scheduler)
        app.state.chips = None
        app.state.models = None
        data = app.state.scheduler.store.root
        if (data / '.chips' / 'projects.sqlite3').is_file():
            app.state.chips = ChipStore(data)
            app.state.chips.interrupt_attempts()
        if (data / '.chips' / 'models.sqlite3').is_file():
            from backend.model_store import ChipModelStore
            app.state.models = ChipModelStore(data)
            app.state.models.interrupt_extractions()
        runner = asyncio.create_task(app.state.scheduler.run())
        try:
            yield
        finally:
            runner.cancel()
            with suppress(asyncio.CancelledError):
                await runner

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=['GET', 'POST'],
                       allow_headers=['Content-Type'])
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=['localhost', '127.0.0.1'])

    @app.middleware('http')
    async def check_origin(request, call_next):
        origin = request.headers.get('origin')
        if origin is not None and origin not in origins:
            return JSONResponse({'detail': '仅允许本地工作台访问'}, 403)
        if request.url.path.startswith(('/api/chips/', '/api/devices/')):
            try:
                return await call_next(request)
            except KeyError as exc:
                return JSONResponse({'detail': {'message': f'工程、版本或引用不存在 {exc}'}}, 404)
            except ValueError as exc:
                return JSONResponse({'detail': {'message': '，'.join(map(str, exc.args))}}, 422)
        return await call_next(request)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        issue = exc.errors()[0]
        message = issue['msg'].removeprefix('Value error, ')
        loc = issue['loc']
        field = loc[-1]
        if request.url.path in ('/api/tasks', '/api/tests'):
            path = list(loc[1:])
            if path and path[0] == 'config':
                path.pop(0)
            prefix = message.partition(' ')[0]
            if issue['type'] == 'value_error' and re.fullmatch(r'[A-Za-z][A-Za-z0-9.]*', prefix):
                path.append(prefix)
            field = '.'.join(map(str, path)) or 'config'
        return JSONResponse({'detail': dict(field=str(field), message=f'{message}，请修正后重试',
                                            retryable=False)}, 422)

    def get_task(task_id):
        task = app.state.scheduler.tasks.get(task_id)
        if task is None:
            raise error(404, 'taskId', '找不到任务，请检查任务编号')
        return task

    @app.get('/api/health')
    async def health() -> Health:
        return Health(status='ok', model='2D FDFD TE0', maxCells=REFERENCE_CELLS, maxWork=REFERENCE_WORK)

    @app.get('/api/templates', response_model_exclude_none=True)
    async def templates() -> list[TemplateMeta]:
        return [item.meta for item in app.state.templates.values()]

    @app.get('/api/templates/{id}', response_model_exclude_none=True)
    async def template_detail(id: str) -> TemplateDetail:
        item = app.state.templates.get(id)
        if item is None:
            raise error(404, 'id', '找不到模板，请检查模板编号')
        return item

    @app.post('/api/estimate')
    def estimate(body: EstimateRequest) -> EstimateResponse:
        scheduler = app.state.scheduler
        return preflight.preview(body, scheduler.store.root, scheduler.timings)

    def require_resources(config, conditions=None):
        _, decision = preflight.check(config, app.state.scheduler.store.root, conditions)
        if decision.risk == 'insufficient':
            raise error(422, 'resources', '；'.join(decision.reasons + decision.suggestions), True)

    @app.post('/api/tasks', response_model_exclude_none=True)
    async def submit(body: DeviceRequest) -> DeviceSnapshot:
        scheduler = app.state.scheduler
        request = body.model_dump(exclude_none=True)
        if not body.requestId.strip():
            raise error(422, 'requestId', '请提供非空请求编号')
        previous = scheduler.requests.get(body.requestId)
        if previous:
            if previous.request != request:
                raise error(409, 'requestId', '请求编号已用于其他配置或版本，请更换编号')
            return previous.snapshot
        try:
            validate_config(request['config'])
            require_resources(request['config'])
            return scheduler.submit(request)
        except ValueError as exc:
            raise error(422, *exc.args) from exc
        except OSError as exc:
            raise error(503, 'requestId', '保存任务失败，请检查磁盘空间后重试', True) from exc

    @app.get('/api/tasks/{task_id}', response_model_exclude_none=True)
    async def snapshot(task_id: str) -> DeviceSnapshot:
        return get_task(task_id).snapshot

    @app.post('/api/tasks/{task_id}/cancel', response_model_exclude_none=True)
    async def cancel(task_id: str) -> DeviceSnapshot:
        return get_task(task_id).cancel()

    @app.get('/api/tasks/{task_id}/result', response_model_exclude_none=True)
    def result(task_id: str) -> DeviceResult:
        task = get_task(task_id)
        if task.snapshot['status'] != 'complete':
            raise error(409, 'taskId', '仅已完成任务可读取结果', task.snapshot['status'] not in TERMINAL)
        try:
            return task.store.result(task_id)
        except (OSError, ValueError) as exc:
            raise error(503, 'taskId', '结果文件无法读取，请检查数据目录后重试', True) from exc

    @app.post('/api/tests', response_model_exclude_none=True)
    async def test_structure(body: DeviceTestRequest) -> DeviceTestResult:
        scheduler = app.state.scheduler
        task = scheduler.versions.get(body.structureVersion)
        if not task:
            raise error(404, 'structureVersion', '请选用已完成的真实结构版本')
        if task.snapshot['status'] != 'complete':
            raise error(409, 'structureVersion', '结构尚未完成', task.snapshot['status'] not in TERMINAL)
        request = body.model_dump(exclude_none=True)
        try:
            config = (task.request['config'] if task.request else
                      task.store.result(task.snapshot['taskId']).config.model_dump(exclude_none=True))
        except (OSError, ValueError) as exc:
            raise error(503, 'structureVersion', '结构文件无法读取，请检查数据目录后重试', True) from exc
        try:
            validate_test(config, request['conditions'])
        except ValueError as exc:
            raise error(422, *exc.args) from exc
        require_resources(config, request['conditions'])
        kind, payload = await scheduler.test(task, request, config)
        if kind != 'test':
            raise error(503, 'structureVersion', payload.get('reason', '测试失败，请重试'), True)
        return payload

    @app.websocket('/api/tasks/{task_id}/events')
    async def events(socket: WebSocket, task_id: str):
        task = app.state.scheduler.tasks.get(task_id)
        if socket.headers.get('origin') not in origins or not task:
            await socket.close(code=1008)
            return
        await socket.accept()
        listener = asyncio.Queue()
        task.listeners.add(listener)
        snap = DeviceSnapshot.model_validate(task.snapshot).model_dump(exclude_none=True)
        receive = asyncio.create_task(socket.receive())
        pending = None
        try:
            await socket.send_json(snap)
            if snap['status'] not in TERMINAL:
                while True:
                    pending = asyncio.create_task(listener.get())
                    await asyncio.wait((receive, pending), return_when=asyncio.FIRST_COMPLETED)
                    if receive.done():
                        return
                    event = pending.result()
                    await socket.send_json(event)
                    if event['kind'] in TERMINAL:
                        break
            await socket.close()
        except WebSocketDisconnect:
            pass
        finally:
            task.listeners.discard(listener)
            receive.cancel()
            if pending:
                pending.cancel()

    attach_chips(app, origins)
    attach_devices(app)
    attach_models(app)
    attach_chip_verifications(app)
    return app


app = create_app()

if __name__ == '__main__':
    import uvicorn

    uvicorn.run(app, host='127.0.0.1', workers=1)
