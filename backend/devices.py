from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import Field, ValidationError, model_validator

from backend.device_store import Conflict, DeviceStore, check_reference
from schema.device import DeviceConfig, DeviceProject, DeviceStructure, Identifier
from schema.models import Contract, Size


class Create(Contract):
    config: DeviceConfig
    taskId: Identifier | None = None
    structureVersion: str | None = Field(default=None, min_length=1)

    @model_validator(mode='after')
    def paired_reference(self):
        check_reference(self.taskId, self.structureVersion)
        return self


class Save(Create):
    revision: Size


class Restore(Contract):
    revision: Size
    fromRevision: Size


class Copy(Contract):
    revision: Size
    name: str = Field(min_length=1, max_length=128, pattern=r'\S')


def attach_devices(app):
    router = APIRouter(prefix='/api/devices')

    @app.exception_handler(Conflict)
    async def conflict(request, exc):
        return JSONResponse({'detail': {'message': str(exc), 'current': exc.current}}, 409)

    def store():
        if getattr(app.state, 'devices', None) is None:
            app.state.devices = DeviceStore(app.state.scheduler.store.root)
        return app.state.devices

    def validate_task(project):
        task_id = project.taskId
        if task_id is None:
            return
        scheduler = app.state.scheduler
        task = scheduler.tasks.get(task_id)
        try:
            result = (task.store if task else scheduler.store).result(task_id)
        except (KeyError, OSError, ValueError) as exc:
            raise HTTPException(422, f'任务 {task_id} 不存在、未完成或结果无效') from exc
        if result.taskId != task_id or result.config != project.config:
            raise HTTPException(422, f'任务 {task_id} 的结果配置与工程配置不一致')
        if result.structure.version != project.structureVersion:
            raise HTTPException(422, f'任务 {task_id} 的结构版本与引用不一致')
        return result.structure

    @router.get('/projects', response_model=list[dict])
    def projects():
        return [dict(projectId=p['projectId'], revision=p['revision'], designVersion=p['designVersion'],
                     name=p['config']['name']) for p in store().list()]

    @router.post('/projects', response_model=DeviceProject, response_model_exclude_none=True)
    def create(body: Create):
        validate_task(body)
        return store().create(body.config, body.taskId, body.structureVersion)

    @router.get('/projects/{pid}', response_model=DeviceProject, response_model_exclude_none=True)
    def open_project(pid: str, revision: int | None = None):
        return store().get(pid, revision)

    @router.get('/projects/{pid}/structure')
    def preview_structure(pid: str, revision: int) -> DeviceStructure:
        structure = validate_task(store().get(pid, revision))
        if structure is None:
            raise HTTPException(404, '该修订没有已求解的结构')
        return structure

    @router.post('/projects/{pid}', response_model=DeviceProject, response_model_exclude_none=True)
    def save(pid: str, body: Save):
        validate_task(body)
        return store().save(pid, body.revision, body.config, body.taskId, body.structureVersion)

    @router.post('/projects/{pid}/restore', response_model=DeviceProject, response_model_exclude_none=True)
    def restore(pid: str, body: Restore):
        project = store().get(pid, body.fromRevision)
        validate_task(project)
        return store().restore(pid, body.revision, body.fromRevision)

    @router.post('/projects/{pid}/copy', response_model=DeviceProject, response_model_exclude_none=True)
    def copy(pid: str, body: Copy):
        project = store().get(pid, body.revision)
        if project.config.name == body.name:
            validate_task(project)
        return store().save_as(pid, body.revision, body.name)

    @router.get('/projects/{pid}/history')
    def history(pid: str):
        return store().history(pid)

    def has_valid_task(project):
        if project.taskId is None:
            return False
        try:
            validate_task(project)
        except HTTPException:
            return False
        return True

    @router.get('/projects/{pid}/archive')
    def archive(pid: str, revision: int | None = None):
        project = store().get(pid, revision)
        task_available = has_valid_task(project)
        return dict(format='lumi-device-archive/1', project=project.model_dump(exclude_none=True),
                    taskAvailable=task_available,
                    message=None if task_available or not project.taskId else '本环境缺少任务结果，已保留可导入配置')

    @router.post('/import', response_model=DeviceProject, response_model_exclude_none=True)
    def import_device(package: dict):
        if package.get('format') != 'lumi-device-archive/1':
            raise HTTPException(422, '归档格式不支持，仅可导入器件归档 v1')
        try:
            project = DeviceProject.model_validate(package.get('project'))
        except ValidationError as exc:
            raise HTTPException(422, '归档缺少有效工程配置') from exc
        check_reference(project.taskId, project.structureVersion)
        if project.taskId is not None and not has_valid_task(project):
            project = project.model_copy(update={'taskId': None, 'structureVersion': None})
        return store().import_project(project)

    app.include_router(router)
