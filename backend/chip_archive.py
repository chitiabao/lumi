import hashlib
import json

from engine.chip import inspect, SOLVER
from schema.chip import ChipSnapshot, ChipRun, ChipMatrix


def digest(payload):
    # 浏览器 JSON 往返可能把 1.0 写成 1，按相同数值比较。
    def canonical(value):
        if isinstance(value, dict):
            return {k: canonical(v) for k, v in value.items()}
        if isinstance(value, list):
            return [canonical(v) for v in value]
        if isinstance(value, float) and value.is_integer():
            return int(value)
        return value
    data = json.dumps(canonical(payload), sort_keys=True, allow_nan=False, separators=(',', ':'))
    return hashlib.sha256(data.encode()).hexdigest()


def pack(store, pid, revision):
    s = store.get(pid, revision)
    from engine.chip_extraction import check_calibration
    for model in s.config.design.models:
        if model.kind == 'extracted':
            check_calibration(model)
    issues = inspect(s.config)
    if issues:
        raise ValueError('草稿尚不能交付', issues[0])
    runs = store.runs(pid, s.revision)
    package = dict(format='lumi-chip-archive/1', solver=SOLVER, snapshot=s.model_dump(),
                   runs=[r.model_dump() for r in runs],
                   dependencies=[dict(id=m.id, version=m.version, reference=m.reference) for m in s.config.design.models])
    return {**package, 'checksum': digest(package)}


def unpack(package):
    if package.get('format') != 'lumi-chip-archive/1':
        raise ValueError('format 不支持，仅可导入完整芯片归档 v1')
    if package.get('solver') != SOLVER:
        raise ValueError('solver 版本不兼容，不能复算')
    for field in ('snapshot','runs','dependencies','checksum'):
        if field not in package:
            raise ValueError('归档缺失字段 ' + field)
    s = ChipSnapshot.model_validate(package['snapshot'])
    expected = [dict(id=m.id, version=m.version, reference=m.reference) for m in s.config.design.models]
    if package['dependencies'] != expected:
        raise ValueError('dependencies 模型清单、参考面或版本不一致，禁止复算')
    from engine.chip_extraction import check_calibration
    for model in s.config.design.models:
        if model.kind == 'extracted':
            check_calibration(model)
    issues = inspect(s.config)
    if issues:
        raise ValueError('网表或模型引用无法复算', issues[0])
    if not isinstance(package['runs'], list):
        raise ValueError('runs 应为运行记录列表')
    runs = [ChipRun.model_validate(item) for item in package['runs']]
    for r in runs:
        if not r.origin:
            raise ValueError('运行记录缺少来源任务编号')
        if (r.projectId != s.projectId or r.revision != s.revision or r.designVersion != s.designVersion
                or r.solver != SOLVER or r.result.get('solver') != SOLVER or r.result.get('mode') != s.config.test.mode):
            raise ValueError('运行记录与求解器、设计或测试版本不匹配')
        if s.config.test.mode != 'single':
            if not r.result.get('matrices') or not r.result.get('complete'):
                raise ValueError('运行矩阵缺失，不能恢复为完成状态')
            for m in r.result['matrices']:
                ChipMatrix.model_validate(m)
        elif not r.result.get('coherent'):
            raise ValueError('缺失复振幅响应')
    if digest({k:v for k,v in package.items() if k!='checksum'}) != package['checksum']:
        raise ValueError('checksum 校验失败，归档已损坏')
    return s.config, runs
