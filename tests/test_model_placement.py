import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.main import create_app
from backend.storage import Store
from engine import examples
from engine.chip_extraction import coupler_config
from engine.device import run
from test_chip_api import _post, _preview
from test_chip_runs import task, wait
from test_model_store import EXTRACTIONS, MODELS, _create_request, _preflight, _wait_job
from test_single_mode import _complex


@pytest.fixture
def published(tmp_path, request):
    config = getattr(request, 'param', examples.bend)()
    result, arrays = run(config, 'device', 'v1', 1, lambda _: None, lambda: False, 'precomputed')
    Store(tmp_path).save_result(result, arrays)
    samples = sorted({case['wavelength'] for case in config['cases']})
    with TestClient(create_app(tmp_path, examples=tmp_path / 'empty'), base_url='http://localhost') as c:
        device = _post(c, '/api/devices/projects', dict(config=result['config'], taskId='device', structureVersion='v1'))
        body = dict(deviceProjectId=device['projectId'], revision=device['revision'], taskId='device',
                    structureVersion='v1', id='measured', name=config['name'], version='1', wavelengths=samples)
        plan = _preflight(c, body)
        assert not plan.issues and plan.wavelengths == samples
        start = _create_request(body, plan)
        job = _post(c, EXTRACTIONS, start)
        assert _post(c, EXTRACTIONS, start)['taskId'] == job['taskId']
        path = EXTRACTIONS + '/' + job['taskId']
        preview = _wait_job(c, path)
        assert preview.done == preview.total == plan.solves
        assert c.get(MODELS).json() == []
        confirm = dict(digest=preview.previewDigest)
        entry = _post(c, path + '/publish', confirm)
        assert _post(c, path + '/publish', confirm) == entry
        assert c.get(MODELS).json() == [entry]
        model = entry['model']
        assert sorted(map(float, model['samples'])) == samples
        print(config['name'], 'calibration', model['calibration']['digest'], 'preview', preview.previewDigest,
              'solves', plan.solves, 'estimate', plan.resources['estimate'], 'measured', preview.evidence)
        c.base_url = 'http://127.0.0.1:8000/api/chips/'
        yield c, entry


@pytest.mark.parametrize('published', [examples.bend, examples.splitter, lambda: examples.splitter((1/3,)*3),
                                       coupler_config, examples.low_reflection_router, examples.low_reflection_xor],
                         indirect=True, ids=['bend', 'splitter2', 'splitter3', 'coupler', 'router', 'xor'])
def test_from_model(published):
    c, entry = published
    model = entry['model']
    calibration = model['calibration']
    create = dict(modelId=entry['id'], version=entry['version'], name=entry['name'],
                  digest=calibration['digest'], requestId='create')
    url = 'projects/from-model'
    assert c.post(url, json=dict(create, digest='expired', requestId='old')).status_code == 409
    snap = _post(c, url, create)
    assert _post(c, url, create) == snap
    assert c.post(url, json=dict(create, name='其他工程')).status_code == 409
    assert len(c.get('projects').json()) == 1
    path = 'projects/' + snap['projectId']
    design = snap['config']['design']
    root = next(layer for layer in design['circuits'] if layer['id'] == design['root'])
    instance, = root['instances']
    assert instance['id'] == 'u1' and instance['ref'] == model['id']
    assert model in design['models'] and root['ports'] == model['ports']
    assert root['bindings'] == {p['id']: 'u1.' + p['id'] for p in model['ports']}
    assert _post(c, 'validate', snap['config']) == []
    inputs, outputs = [[p['id'] for p in model['ports'] if p['direction'] == side] for side in ('in', 'out')]
    assert set(calibration['records']) == set(model['samples'])
    for record in calibration['records'].values():
        nm = record['wavelengthNm']
        stage = record['solid']
        coherent = stage['coherent']
        vectors = [(coherent['inputs'], coherent['fdfd'])]
        vectors.extend(zip(zip(*stage['incident'], strict=True), zip(*stage['transmitted'], strict=True), strict=True))
        assert len(vectors) == len(inputs) + 1
        for index, (source, reference) in enumerate(vectors):
            config = snap['config']
            config['test'].update(centerNm=nm, inputs=dict(zip(inputs, source, strict=True)))
            snap = _post(c, path, dict(config=config, revision=snap['revision']))
            result = wait(c, task(c, snap))['result']
            obs = result['coherent']
            assert obs['wavelengthNm'] == nm and result['models']['u1']['id'] == model['id']
            values = [obs['outputs'][key] for key in outputs]
            actual, expected = _complex(values), _complex(reference)
            strong = abs(expected)**2 > 1e-12
            amplitude = np.max(abs(actual - expected))
            power = np.max(abs([v['power'] for v in values] - abs(expected)**2))
            phase = np.max(abs(np.angle(actual[strong] / expected[strong])), initial=0)
            print(entry['name'], nm, 'nm', index, 'amplitudeError', amplitude, 'powerError', power, 'phaseError', phase)
            assert amplitude <= 1e-6 and power <= 1e-6 and phase <= 1e-6


@pytest.mark.parametrize('parent', ['', 's1'], ids=['root', 'shared'])
def test_place_in_existing_project(published, parent):
    c, entry = published
    config = c.get('templates/benes').json()
    snap = _post(c, 'projects', config)
    path = 'projects/' + snap['projectId']
    changes = path + '/model-changes'
    intent = dict(operation='place', path=parent, expectedRevision=1, modelId=entry['id'], version=entry['version'])
    body = _preview(c, changes, intent, 'place')
    assert c.get(path).json() == snap
    change = _post(c, changes, body)
    assert _post(c, changes, body) == change
    assert c.post(changes, json=dict(body, requestId='stale')).status_code == 409
    expected = {f's{i}/u1' for i in range(1, 7)} if parent else {'u1'}
    assert change['preview']['instanceId'] == 'u1' and set(change['preview']['paths']) == expected
    updated = c.get(path).json()
    assert updated['revision'] == change['revision'] == 2
    assert c.get(path + '?revision=1').json() == snap
    issues = _post(c, 'validate', updated['config'])
    assert any('悬空' in issue['message'] and 'u1' in issue['field'] for issue in issues), issues
    response = c.post('tasks', json=dict(projectId=snap['projectId'], revision=2, requestId='dangling'))
    assert response.status_code == 422 and not c.app.state.scheduler.chip_jobs
    assert c.get(path + '/runs').json() == []
