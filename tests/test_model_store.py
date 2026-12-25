import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import Mock

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend import models
from backend.device_store import DeviceStore
from backend.main import create_app
from backend.model_store import ChipModelStore
from backend.storage import Store
from engine import resources
from engine.chip_evidence import _digest
from engine.chip_extraction import coupler_config
from engine.device import run
from schema.chip import ChipExtraction, ChipExtractionCreate, ChipExtractionPreflight, ChipLibraryEntry
from schema.device import DeviceConfig


MODELS = '/api/chips/models'
EXTRACT = MODELS + '/extract'
EXTRACTIONS = MODELS + '/extractions'
PORTS = {'a': 'IN1', 'b': 'IN2', 'x': 'OUT1', 'y': 'OUT2'}


@pytest.fixture(scope='module')
def task():
    config = coupler_config()
    names = {value: key for key, value in PORTS.items()}
    for port in config['ports']:
        port['id'] = names[port['id']]
    for guide in config['guides']:
        guide.update(start=names[guide['start']], end=names[guide['end']])
    for case in config['cases']:
        case['inputs'][0]['port'] = names[case['inputs'][0]['port']]
    for objective in config['objectives']:
        objective['outputs'] = [dict(port=p, mode='TE0') for p in ('x', 'y')]
    return run(config, 'device', 'v1', 1, lambda _: None, lambda: False, 'precomputed')


@pytest.fixture
def extraction(tmp_path, task):
    result, arrays = task
    Store(tmp_path / 'data').save_result(result, arrays)
    app = create_app(tmp_path / 'data', examples=tmp_path / 'empty')
    with TestClient(app, base_url='http://localhost') as c:
        project = c.post('/api/devices/projects', json=dict(config=result['config'], taskId='device',
                                                           structureVersion='v1'))
        assert project.status_code == 200, project.text
        yield c, dict(deviceProjectId=project.json()['projectId'], revision=1, taskId='device',
                      structureVersion='v1', id='dc', name='耦合器', version='1', portMap=PORTS,
                      wavelengths=[1550])


def _extract(c, body, **changes):
    response = c.post(EXTRACT, json={**body, **changes})
    assert response.status_code == 200, response.text
    return response.json()


def _preflight(c, body):
    response = c.post(MODELS + '/preflight', json=body)
    assert response.status_code == 200, response.text
    return ChipExtractionPreflight.model_validate(response.json())


def _create_request(body, plan, key='preview'):
    return ChipExtractionCreate(requestId=key, request=body, digest=plan.digest).model_dump()


def _job(response):
    assert response.status_code == 200, response.text
    return ChipExtraction.model_validate(response.json())


def _wait_job(c, path, expected='complete'):
    deadline = time.monotonic() + 30
    while True:
        job = _job(c.get(path))
        if job.status not in ('queued', 'running'):
            assert job.status == expected, job.reason
            return job
        assert time.monotonic() < deadline, (job.status, job.stage, job.done)
        time.sleep(.05)


def test_extraction_publish_once_after_restart(extraction, monkeypatch, tmp_path):
    c, body = extraction
    solve = Mock(wraps=models.extract)
    monkeypatch.setattr(models, 'extract', solve)
    plan = _preflight(c, body)
    assert plan.digest and plan.portMap == PORTS and plan.wavelengths == [1550]
    assert not plan.missing and not plan.issues and plan.resources and plan.solves >= 6
    query = dict(deviceProjectId=body['deviceProjectId'], revision=1)
    assert c.get(EXTRACTIONS, params=query).json() == []
    solve.assert_not_called()
    request = _create_request(body, plan)
    job = _job(c.post(EXTRACTIONS, json=request))
    path = EXTRACTIONS + '/' + job.taskId
    assert _job(c.post(EXTRACTIONS, json=request)).taskId == job.taskId
    changed = dict(body, version='2')
    conflict = _create_request(changed, _preflight(c, changed))
    assert c.post(EXTRACTIONS, json=conflict).status_code == 409
    preview = _wait_job(c, path)
    assert preview.done == preview.total > 0 and preview.previewDigest
    assert preview.entry and set(preview.entry.model.samples) == {'1550'}
    assert c.get(MODELS).json() == []
    solve.assert_called_once()

    app = create_app(tmp_path / 'data', examples=tmp_path / 'empty')
    with TestClient(app, base_url='http://localhost') as reopened:
        assert _job(reopened.get(path)) == preview
        assert reopened.get(EXTRACTIONS, params=query).json() == [preview.model_dump(mode='json')]
        assert reopened.get(EXTRACTIONS, params=dict(query, revision=2)).json() == []
        publish = path + '/publish'
        assert reopened.post(publish, json={'digest': 'stale'}).status_code == 409
        assert reopened.get(MODELS).json() == []
        for _ in range(2):
            response = reopened.post(publish, json={'digest': preview.previewDigest})
            assert response.status_code == 200, response.text
            assert ChipLibraryEntry.model_validate(response.json()) == preview.entry
        assert _job(reopened.get(path)).status == 'published'
        assert reopened.get(MODELS).json() == [response.json()]
        solve.assert_called_once()


def test_extraction_stale_plan_and_version_conflict(extraction, monkeypatch):
    c, body = extraction
    plan = _preflight(c, body)
    stale = _create_request(dict(body, wavelengths=[1551]), plan)
    assert c.post(EXTRACTIONS, json=stale).status_code == 409
    job = _job(c.post(EXTRACTIONS, json=_create_request(body, plan)))
    path = EXTRACTIONS + '/' + job.taskId
    preview = _wait_job(c, path)
    with monkeypatch.context() as patch:
        patch.setattr(models, '_METHOD', 'changed')
        assert c.post(path + '/publish', json={'digest': preview.previewDigest}).status_code == 409
        assert c.get(MODELS).json() == []
    original = _extract(c, body, name='已入库', save=True)
    assert c.post(path + '/publish', json={'digest': preview.previewDigest}).status_code == 409
    assert c.get(MODELS).json() == [original]


def test_extraction_restart_interrupts_unfinished(extraction, tmp_path):
    c, body = extraction
    plan = _preflight(c, body)
    store = ChipModelStore(tmp_path / 'data')
    for status in ('queued', 'running'):
        request = _create_request(body, plan, key=status)
        store.start(ChipExtraction(**request, taskId=status, status=status, done=0, total=plan.solves))
    app = create_app(tmp_path / 'data', examples=tmp_path / 'empty')
    with TestClient(app, base_url='http://localhost') as reopened:
        for status in ('queued', 'running'):
            path = EXTRACTIONS + '/' + status
            job = _job(reopened.get(path))
            assert job.status == 'interrupted' and job.reason and not job.entry
            assert reopened.post(path + '/publish', json={'digest': ''}).status_code == 409
        assert reopened.get(MODELS).json() == []


def test_extraction_cancel_during_solve(extraction, monkeypatch):
    c, body = extraction
    started, resume = Event(), Event()
    extract = models.extract

    def paused(*args, **kwargs):
        started.set()
        assert resume.wait(10)
        return extract(*args, **kwargs)

    monkeypatch.setattr(models, 'extract', paused)
    request = _create_request(body, _preflight(c, body))
    job = _job(c.post(EXTRACTIONS, json=request))
    path = EXTRACTIONS + '/' + job.taskId
    try:
        assert started.wait(10)
        assert _job(c.post(path + '/cancel')).taskId == job.taskId
    finally:
        resume.set()
    cancelled = _wait_job(c, path, 'cancelled')
    assert not cancelled.entry and not cancelled.previewDigest
    assert c.post(path + '/publish', json={'digest': cancelled.previewDigest}).status_code == 409
    assert c.get(MODELS).json() == []


def test_extraction_missing_chip_samples(extraction):
    c, body = extraction
    config = c.get('/api/chips/templates/mzi').json()
    config['test'].update(mode='sweep', centerNm=1550, wavelengths=[1549.25, 1551])
    chip = c.post('/api/chips/projects', json=config).json()
    request = dict(body, chipProjectId=chip['projectId'], chipRevision=1, wavelengths=[1551])
    plan = _preflight(c, request)
    assert plan.missing == [1549.25, 1550] and plan.issues
    assert c.post(EXTRACTIONS, json=_create_request(request, plan)).status_code == 422
    assert not _preflight(c, dict(request, wavelengths=[1549.25, 1550, 1551])).missing
    assert c.get(MODELS).json() == []


def test_merge_recomputes_union_without_updating_source(extraction):
    c, body = extraction
    first = _extract(c, body, save=True)
    next_version = dict(body, version='1.1', wavelengths=[1551], mergeVersion=first['version'])
    plan = _preflight(c, next_version)
    assert plan.wavelengths == [1550, 1551]
    created = _job(c.post(EXTRACTIONS, json=_create_request(next_version, plan)))
    path = EXTRACTIONS + '/' + created.taskId
    job = _wait_job(c, path)
    assert job.status == 'complete' and job.total == plan.solves == job.done
    new = c.post(path+'/publish', json=dict(digest=job.previewDigest)).json()
    assert set(new['model']['samples']) == {'1550', '1551'}
    assert new['model']['samples']['1550'] == first['model']['samples']['1550']
    assert new['model']['id'] != first['model']['id'] and first in c.get(MODELS).json()


def test_extraction_resource_guard(extraction, tmp_path, monkeypatch):
    c, body = extraction
    ready = _preflight(c, body)
    assert not ready.issues
    low = resources.snapshot(tmp_path).model_copy(update={'availableBytes': 2})
    monkeypatch.setattr(resources, 'snapshot', lambda _: low)
    blocked = _preflight(c, body)
    assert blocked.resources and blocked.issues
    assert c.post(EXTRACTIONS, json=_create_request(body, ready)).status_code == 422
    low.availableBytes = 8 * 2**30
    low.diskFreeBytes = 1
    assert any('磁盘' in issue for issue in _preflight(c, body).issues)
    assert c.post(EXTRACTIONS, json=_create_request(body, ready)).status_code == 422
    assert c.get(MODELS).json() == []


def test_extraction_preflight_ports(extraction):
    c, body = extraction
    suggested = _preflight(c, dict(body, portMap={}))
    assert not suggested.issues and suggested.portMap == dict(PORTS, x='OUT2', y='OUT1')
    for mapping in (dict(PORTS, a='OUT1', x='IN1'), dict(PORTS, a='IN2')):
        request = dict(body, portMap=mapping)
        blocked = _preflight(c, request)
        assert blocked.issues
        assert c.post(EXTRACTIONS, json=_create_request(request, blocked)).status_code == 422
    assert c.get(MODELS).json() == []


def test_versions_and_chip_references(extraction):
    c, body = extraction
    first = _extract(c, body)
    assert c.get(MODELS).json() == []
    calibration = first['model']['calibration']
    assert calibration['source']['revision'] == 1
    assert c.post(MODELS + '/source', json=first['model']).json() == dict(
        deviceProjectId=body['deviceProjectId'], revision=1)
    assert calibration['source']['portMap'] == PORTS
    assert first['structureDigest'] == _digest(calibration['structure']) != calibration['digest']
    assert calibration['config'] == DeviceConfig.model_validate(coupler_config()).model_dump(exclude_none=True)
    assert _extract(c, body, save=True) == first
    assert c.post(EXTRACT, json=dict(body, save=True, name='改名')).status_code == 422
    second = _extract(c, body, version='2', save=True)
    assert first['model']['id'] != second['model']['id']
    assert first['structureDigest'] == second['structureDigest']
    assert c.get(MODELS).json() == [first, second]

    config = c.get('/api/chips/templates/mzi').json()
    project = c.post('/api/chips/projects', json=config).json()
    url = '/api/chips/projects/' + project['projectId']
    design = config['design']
    design['models'].extend([first['model'], second['model']])
    design['overrides'] = {'c1': first['model']['id'], 'c2': second['model']['id']}
    saved = c.post(url, json=dict(revision=1, config=config))
    assert saved.status_code == 200, saved.text
    estimate = c.post('/api/chips/estimate', json=saved.json()['config'])
    assert estimate.status_code == 200, estimate.text
    assert estimate.json()['issues'] == [] and estimate.json()['instances'] == 4
    assert [e['references'] for e in c.get(MODELS).json()] == [[config['name']]] * 2
    assert _extract(c, body, save=True)['references'] == [config['name']]
    design['overrides'].clear()
    mzi = next(circuit for circuit in design['circuits'] if circuit['id'] == 'mzi')
    next(i for i in mzi['instances'] if i['id'] == 'c1')['ref'] = first['model']['id']
    config['name'] = '新版芯片'
    assert c.post(url, json=dict(revision=2, config=config)).status_code == 200
    assert [e['references'] for e in c.get(MODELS).json()] == [['新版芯片'], []]


def test_mapping_and_task_checks(extraction, task, tmp_path):
    c, body = extraction
    for mapping in (dict(PORTS, a='OUT1', x='IN1'), dict(PORTS, a='IN2'), dict(PORTS, extra='IN1'),
                    dict(b='IN2', x='OUT1', y='OUT2', z='IN1')):
        response = c.post(EXTRACT, json=dict(body, portMap=mapping, save=True))
        assert response.status_code == 422 and 'portMap' in response.text
    assert c.get(MODELS).json() == []
    normal = _extract(c, body)
    swapped = _extract(c, body, portMap=dict(PORTS, x='OUT2', y='OUT1'))
    assert normal['structureDigest'] == swapped['structureDigest']

    def matrix(entry):
        return np.array([[complex(z['re'], z['im']) for z in row] for row in entry['model']['samples']['1550']])

    assert not np.allclose(matrix(normal), matrix(swapped))
    np.testing.assert_allclose(matrix(normal)[::-1], matrix(swapped), atol=1e-10)
    assert c.post(EXTRACT, json=dict(body, taskId='other')).status_code == 422
    config = DeviceConfig.model_validate(dict(task[0]['config'], name='配置不一致'))
    DeviceStore(tmp_path / 'data').save(body['deviceProjectId'], 1, config, 'device', 'v1')
    assert c.post(EXTRACT, json=dict(body, revision=2)).status_code == 422


def test_concurrent_version_conflict(extraction, tmp_path):
    c, body = extraction
    entry = ChipLibraryEntry.model_validate(_extract(c, body))

    def put(name):
        try:
            return ChipModelStore(tmp_path / 'data').put(entry.model_copy(update={'name': name})).name
        except ValueError:
            return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(put, ['甲', '乙']))
    assert results.count(None) == 1
    assert [e['name'] for e in c.get(MODELS).json()] == [v for v in results if v]


def test_model_store_ignores_json(tmp_path):
    legacy = tmp_path / '.chips' / 'models.json'
    legacy.parent.mkdir()
    legacy.write_text('[{}]', encoding='utf-8')
    assert ChipModelStore(tmp_path).list() == []
    assert legacy.read_text(encoding='utf-8') == '[{}]'
