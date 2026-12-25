import json
from uuid import uuid4

from fastapi import HTTPException

from backend import chip_tasks
from backend.chip_archive import digest
from backend.chip_store import Conflict, _changes, _hardware
from engine.chip import SOLVER, wavelengths
from engine.circuit import compile_circuit
from engine.routing import settings
from schema.chip import (ChipBaseline, ChipConfig, ChipModelChange, ChipModelChangeAttempt,
                         ChipModelChangePreview, ChipModelChangeRunRequest)


def _source(store, pid, revision, task_id):
    run = store.run(pid, revision, task_id)
    config = store.get(pid, revision).config
    with store._connection() as db:
        row = db.execute('SELECT execution FROM attempts WHERE projectId=? AND revision=? AND taskId=?',
                         (pid, revision, task_id)).fetchone()
    if row:
        config.control = type(config.control).model_validate_json(row['execution'])
    return config, run


def freeze(store, pid, body):
    from engine.chip_comparison import validate_result
    config, run = _source(store, pid, body.sourceRevision, body.sourceRunId)
    if run.solver != SOLVER:
        raise ValueError('旧求解器结果，请重算后固定')
    data = run.result
    try:
        validate_result(config, data)
    except (KeyError, ValueError, TypeError, IndexError) as exc:
        raise ValueError(f'运行证据不完整，请重算后固定。{exc}') from exc
    net = compile_circuit(config.design, wavelengths(config))
    defaults = {p: m.params['phaseRad'] for p, m in net.models.items() if m.kind == 'phase'}
    table = data.get('table', {})
    phases = {k: defaults | settings(config, word) for k, word in table.items()} if table else {
        'single': defaults | config.control.phases}
    conditions = dict(test=config.test.model_dump(), rules=config.rules.model_dump(),
                      target=config.control.target, table=table, switches=config.design.switches,
                      phases=phases, inputIds=net.inputs, outputIds=net.outputs,
                      samples=data.get('samples', [config.test.centerNm]), hardware=digest(_hardware(config)),
                      solver=run.solver, resultDigest=digest(data))
    baseline = ChipBaseline(**body.model_dump(), baselineId=uuid4().hex, projectId=pid,
                            conditions=conditions, solver=run.solver, digest=digest(conditions))
    with store._connection(write=True) as db:
        db.execute('''INSERT INTO baselines VALUES (?,?,?,?,?) ON CONFLICT(projectId,sourceRunId) DO NOTHING''',
                   (baseline.baselineId, pid, body.sourceRevision, body.sourceRunId, baseline.model_dump_json()))
        row = db.execute('SELECT data FROM baselines WHERE projectId=? AND sourceRunId=?', (pid, run.taskId)).fetchone()
        return ChipBaseline.model_validate_json(row['data'])


def baselines(store, pid):
    with store._connection() as db:
        store._row(db, pid)
        return [ChipBaseline.model_validate_json(r['data']) for r in db.execute(
            'SELECT data FROM baselines WHERE projectId=? ORDER BY rowid DESC', (pid,))]


def _baseline(db, pid, bid):
    row = db.execute('SELECT data FROM baselines WHERE projectId=? AND baselineId=?', (pid, bid)).fetchone()
    if not row:
        raise KeyError(bid)
    return ChipBaseline.model_validate_json(row['data'])


def _change(db, pid, cid, reports=False):
    row = db.execute('SELECT data FROM model_changes WHERE projectId=? AND changeId=?', (pid, cid)).fetchone()
    if not row:
        raise KeyError(cid)
    change = ChipModelChange.model_validate_json(row['data'])
    fields = 'attemptId,taskId,requestId,status,reason,mode' + (',report' if reports else '')
    for item in db.execute(f'SELECT {fields} FROM attempts WHERE changeId=? ORDER BY rowid DESC', (cid,)):
        values = dict(item)
        if values.get('report'):
            values['report'] = json.loads(values['report'])
        change.attempts.append(ChipModelChangeAttempt(**values))
    return change


def changes(store, pid, bid=None):
    with store._connection() as db:
        store._row(db, pid)
        return [_change(db, pid, row['changeId']) for row in db.execute('''SELECT changeId FROM model_changes
                WHERE projectId=? AND (? IS NULL OR baselineId=?) ORDER BY revision DESC''', (pid, bid, bid))]


def _attempt(db, store, pid, change, body, snapshot):
    request_digest = digest([pid, change.changeId, body.model_dump()])
    prior = db.execute('SELECT requestDigest FROM attempts WHERE requestId=?', (body.requestId,)).fetchone()
    if prior:
        if prior['requestDigest'] != request_digest:
            raise HTTPException(409, '请求编号与已有实验不同')
        return None
    if not change.preview.canRetest:
        raise ValueError('该变更没有可复测的基线')
    b = _baseline(db, pid, change.preview.intent.baselineId)
    source, original = _source(store, pid, b.sourceRevision, b.sourceRunId)
    if digest(original.result) != b.conditions['resultDigest'] or digest(b.conditions) != b.digest:
        raise ValueError('来源运行或基线证据已变更')
    execution = chip_tasks.execution_copy(snapshot.config, b.conditions['table'], body.mode)
    tid = uuid4().hex
    db.execute('''INSERT INTO attempts (attemptId,projectId,changeId,revision,requestId,requestDigest,taskId,
                  status,mode,execution) VALUES (?,?,?,?,?,?,?,'queued',?,?)''',
               (uuid4().hex, pid, change.changeId, change.revision, body.requestId, request_digest,
                tid, body.mode, execution.control.model_dump_json()))
    return (snapshot.model_copy(update={'config': execution}), tid, body.mode, source, original.result,
            change.preview.paths)


def retry(store, pid, cid, body):
    with store._connection(write=True) as db:
        change = _change(db, pid, cid)
        return _attempt(db, store, pid, change, body, store.get(pid, change.revision))


def _state(config, path):
    design = config.design
    ref = design.root
    for part in path.split('/'):
        circuit = next((v for v in design.circuits if v.id == ref), None)
        instance = circuit and next((v for v in circuit.instances if v.id == part), None)
        if not instance:
            raise ValueError(f'找不到实例 {path}')
        ref = instance.ref
    override = design.overrides.get(path)
    model = next((v for v in design.models if v.id == (override or ref)), None)
    if model is None:
        raise ValueError(f'{path} 未指向叶模型')
    return dict(ref=ref, override=override, model=model.id, version=model.version,
                digest=digest(model.model_dump()), params=instance.params)


def _undo(config, prior, change):
    preview = change.preview
    if preview.intent.operation != 'replace':
        raise ValueError('只能撤销替换操作')
    for p in preview.after:
        try:
            active = _state(config, p)
        except ValueError as exc:
            raise HTTPException(409, f'{p} 路径已被移动或移除') from exc
        if active != preview.after[p]:
            raise HTTPException(409, f'{p} 已变更，请保留当前编辑')
        value = preview.before[p]['override']
        if value is None:
            config.design.overrides.pop(p, None)
        else:
            config.design.overrides[p] = value
    old = {m.id: m for m in prior.design.models}
    present = {m.id for m in config.design.models}
    for state in preview.before.values():
        if state['model'] not in present:
            config.design.models.append(old[state['model']])
            present.add(state['model'])
    used = set(config.design.overrides.values()) | {i.ref for c in config.design.circuits for i in c.instances}
    added = {state['model'] for state in preview.after.values()} - old.keys()
    config.design.models = [m for m in config.design.models if m.id not in added or m.id in used]
    for p, expected in preview.before.items():
        if _state(config, p) != expected:
            raise HTTPException(409, f'{p} 原模型已被编辑')


def _same_design(a, b):
    left, right = _hardware(a), _hardware(b)
    left.pop('layout')
    right.pop('layout')
    return left == right and a.test == b.test and a.rules == b.rules and a.control == b.control


def _place(config, parent, entry):
    from engine.chip_extraction import check_calibration
    from schema.chip import ChipInstance
    design = config.design
    model = entry.model
    check_calibration(model)
    circuits = {c.id: c for c in design.circuits}
    scopes = {}

    def visit(ref, path, stack):
        if ref in stack or len(scopes) >= 2048 or len(stack) > 32:
            raise ValueError('电路递归或超出展开限制')
        scopes[path] = circuits[ref]
        for inst in circuits[ref].instances:
            if inst.ref in circuits:
                visit(inst.ref, f'{path}/{inst.id}'.lstrip('/'), stack | {ref})

    visit(design.root, '', set())
    if parent not in scopes:
        raise ValueError('目标层级不存在')
    layer = scopes[parent]
    existing = next((m for m in design.models if m.id == model.id), None)
    if model.id in circuits or (existing is not None and existing != model):
        raise ValueError('快照标识冲突')
    if existing is None:
        design.models.append(model)
    ids = {i.id for i in layer.instances}
    uid = next(f'u{k}' for k in range(1, len(ids)+2) if f'u{k}' not in ids)
    layer.instances.append(ChipInstance(id=uid, ref=model.id, name=entry.name))
    return uid, [f'{path}/{uid}'.lstrip('/') for path, circuit in scopes.items() if circuit is layer]


def from_model(store, library, body):
    from engine.chip import inspect
    from engine.chip_templates import template
    from schema.chip import ChipTest, ChipModelChangeIntent
    key = digest(body.model_dump())
    with store._connection(write=True) as db:
        row = db.execute('SELECT projectId,requestDigest FROM model_changes WHERE requestId=?', (body.requestId,)).fetchone()
        if row:
            if row['requestDigest'] != key:
                raise HTTPException(409, '请求编号已用于其他工程')
            return store.get(row['projectId'], 1)
        entry = library.get(body.modelId, body.version)
        if entry.model.calibration.get('digest') != body.digest:
            raise HTTPException(409, '模型摘要不匹配')
        config = template('blank')
        config.name = body.name
        config.assumptions[-1] = '端面校准提取模型，仅支持已采样波长'
        uid, paths = _place(config, '', entry)
        root = next(c for c in config.design.circuits if c.id == config.design.root)
        root.ports = entry.model.ports.copy()
        root.bindings = {p.id: f'{uid}.{p.id}' for p in root.ports}
        samples = sorted(map(float, entry.model.samples))
        first = next(p.id for p in root.ports if p.direction == 'in')
        config.test = ChipTest(centerNm=min(samples, key=lambda n: abs(n-1550)), wavelengths=samples,
                               inputs={first: dict(re=1, im=0)})
        errors = inspect(config)
        if errors:
            raise ValueError(errors)
        pid = uuid4().hex
        snapshot = store._insert(db, pid, 1, 1, config, ['create'])
        intent = ChipModelChangeIntent(expectedRevision=1, operation='place', modelId=entry.id, version=entry.version)
        preview = ChipModelChangePreview(intent=intent, paths=paths, before={}, after={uid: _state(config, uid)},
            instanceId=uid, conflicts=[], missing=[], staleRuns=[], canRetest=False, digest=body.digest)
        change = ChipModelChange(changeId=uuid4().hex, projectId=pid, revision=1, preview=preview)
        db.execute('INSERT INTO model_changes VALUES (?,?,?,?,?,?,?)', (change.changeId, pid, None,
                   body.requestId, key, 1, change.model_dump_json()))
        return snapshot


def _candidate(store, db, pid, intent, current):
    from backend.model_store import ChipModelStore
    from engine.chip_extraction import check_calibration
    from engine.chip import inspect
    candidate = current.model_copy(deep=True)
    restored, conflicts, missing = [], [], []
    uid = ''
    if intent.operation == 'place':
        if intent.baselineId:
            raise ValueError('放置改变拓扑，不能绑定复测基线')
        entry = ChipModelStore(store.path.parent.parent).get(intent.modelId, intent.version)
        uid, paths = _place(candidate, intent.path, entry)
        missing = sorted(set(wavelengths(candidate)) - set(map(float, entry.model.samples)))
    elif intent.operation == 'revert':
        change = _change(db, pid, intent.revertId)
        prior = store.get(pid, change.preview.intent.expectedRevision).config
        _undo(candidate, prior, change)
        paths = list(change.preview.after)
    elif intent.operation == 'replace':
        if intent.baselineId:
            b = _baseline(db, pid, intent.baselineId)
            base = store.get(pid, b.sourceRevision).config
            if not _same_design(current, base):
                siblings = db.execute('''SELECT changeId,revision FROM model_changes
                    WHERE projectId=? AND baselineId=? ORDER BY revision DESC''', (pid, b.baselineId))
                for sibling in siblings:
                    if _same_design(store.get(pid, sibling['revision']).config, current):
                        previous = _change(db, pid, sibling['changeId'])
                        restored = previous.preview.paths
                        candidate.design.overrides = base.design.overrides.copy()
                        candidate.design.models = base.design.models.copy()
                        break
                else:
                    raise HTTPException(409, '当前拓扑、模型、控制或测试条件不属于该基线，请重选基线')
        entry = ChipModelStore(store.path.parent.parent).get(intent.modelId, intent.version)
        model = entry.model
        check_calibration(model)
        design = candidate.design
        net = compile_circuit(design, wavelengths(candidate))
        if intent.path not in net.models:
            raise ValueError('请选择叶实例')
        old = net.models[intent.path]
        paths = [p for p, item in net.models.items() if item.id == old.id] if intent.scope == 'all' else [intent.path]
        if old.kind == 'phase' or old.ports != model.ports or old.reference != model.reference:
            conflicts.append('端口顺序、方向、模式或参考面不匹配，不能替换受控移相器')
        missing = sorted(set(wavelengths(candidate)) - {float(n) for n in model.samples})
        for p in paths:
            for name in _state(candidate, p)['params']:
                conflicts.append(f'{p}.params.{name} 请先在原理图中移除冲突参数')
        existing = next((m for m in design.models if m.id == model.id), None)
        if existing is not None and existing != model:
            raise ValueError('快照标识冲突')
        if existing is None:
            design.models.append(model)
        design.overrides.update(dict.fromkeys(paths, model.id))
    else:
        raise ValueError('不支持此操作')
    if not uid and not conflicts and not missing:
        conflicts.extend(f"{v['path']}.{v['field']} {v['message']}" for v in inspect(candidate))
    affected = sorted(set(paths + restored))
    preview = ChipModelChangePreview(intent=intent, paths=paths, restoredPaths=restored,
        instanceId=uid, before={} if uid else {p: _state(current, p) for p in affected},
        after={p: _state(candidate, p) for p in affected},
        missing=missing, conflicts=conflicts, staleRuns=[row[0] for row in db.execute(
            '''SELECT taskId FROM runs WHERE projectId=? AND revision=? UNION
               SELECT taskId FROM attempts WHERE projectId=? AND revision=? AND status='complete' ''',
            (pid, intent.expectedRevision) * 2)],
        canRetest=bool(intent.baselineId and intent.operation == 'replace' and not missing and not conflicts), digest='')
    preview.digest = digest([pid, preview.model_dump(), candidate.model_dump()])
    return preview, candidate


def preview_change(store, db, pid, intent):
    latest = store._row(db, pid)
    if latest['revision'] != intent.expectedRevision:
        raise Conflict(latest['revision'])
    current = ChipConfig.model_validate_json(latest['config'])
    preview, candidate = _candidate(store, db, pid, intent, current)
    return preview, candidate, current, latest['designVersion']


def commit(store, pid, body):
    key = digest([pid, body.model_dump()])
    with store._connection(write=True) as db:
        prior = db.execute('SELECT changeId,requestDigest FROM model_changes WHERE requestId=?', (body.requestId,)).fetchone()
        if prior:
            if prior['requestDigest'] != key:
                raise HTTPException(409, '请求编号已用于其他变更')
            return _change(db, pid, prior['changeId']), None
        preview, config, current, version = preview_change(store, db, pid, body.intent)
        if body.digest != preview.digest:
            raise HTTPException(409, '预览已过期，请重新核对')
        if preview.conflicts or preview.missing:
            raise ValueError('变更被阻止', preview.conflicts, preview.missing)
        revision = body.intent.expectedRevision + 1
        fields = _changes(current, config)
        snapshot = store._insert(db, pid, revision, version + int('design' in fields), config, fields)
        change = ChipModelChange(changeId=uuid4().hex, projectId=pid, revision=revision, preview=preview)
        db.execute('INSERT INTO model_changes VALUES (?,?,?,?,?,?,?)', (change.changeId, pid,
                   body.intent.baselineId or None, body.requestId, key, revision, change.model_dump_json()))
        job = None
        if body.retest:
            job = _attempt(db, store, pid, change, ChipModelChangeRunRequest(requestId=uuid4().hex, mode='fixed'), snapshot)
        return _change(db, pid, change.changeId), job
