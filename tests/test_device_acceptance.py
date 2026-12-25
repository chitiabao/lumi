import json
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest

from backend.tasks import worker
from engine.examples import bend, converter, forward, router, splitter, xor
from schema.device import DeviceRequest
from test_backend import client, events


CUSTOM = Path(__file__).parents[1] / 'examples' / 'splitter-20-30-50.json'


def run_service(c, request):
    response = c.post('/api/tasks', json=request)
    assert response.status_code == 200, response.text
    task = response.json()
    path = '/api/tasks/' + task['taskId']
    with events(c, path) as ws:
        snapshot = ws.receive_json()
        points = snapshot['curve']
        sequence = snapshot['sequence']
        if snapshot['status'] != 'complete':
            assert snapshot['status'] in ('queued', 'running'), snapshot.get('reason')
            while True:
                event = ws.receive_json()
                sequence += 1
                assert event['sequence'] == sequence
                if event['kind'] == 'complete':
                    break
                assert event['kind'] == 'progress', event.get('reason')
                assert event['point']['structure'] == event['structure']
                points.append(event['point'])
    response = c.get(path + '/result')
    assert response.status_code == 200, response.text
    result = response.json()
    assert points == result['curve'] == c.get(path).json()['curve']
    assert len(points) == request['config']['iterations'] + 1
    assert result['source'] == 'live' and result['metadata']['elapsedSec'] > 0
    assert result['structure']['version'] == task['structureVersion']
    assert all(abs(k['balance']['residual']) < 1e-10 for k in result['cases'])
    return result


def retest(c, result, case, sequence):
    request = dict(format='photonic-v1', sequence=sequence,
                   structureVersion=result['structure']['version'], conditions=case)
    response = c.post('/api/tests', json=request)
    assert response.status_code == 200, response.text
    payload = response.json()
    assert all(payload[k] == v for k, v in request.items())
    return payload['result']


def powers(case):
    return {(o['port'], o['mode']): o['power'] for o in case['outputs']}


@pytest.mark.parametrize('name,config', [
    ('router', router()), ('equal', splitter()), ('biased', splitter((0.7, 0.3))),
    ('converter', converter()), ('xor', xor()), ('custom', None),
    ('geometry', bend()), ('joint', bend('joint'))])
def test_cpu_service(tmp_path, name, config):
    if config is None:
        request = json.loads(CUSTOM.read_text(encoding='utf-8'))
        config = DeviceRequest.model_validate(request).config.model_dump(exclude_none=True)
    else:
        request = dict(requestId=name, configVersion=1, config=config)
    with client(tmp_path, worker) as c:
        initial = run_service(c, dict(requestId=f'{name}-forward', configVersion=1, config=forward(config)))
        result = run_service(c, request)
        first, final = result['curve'][0], result['curve'][-1]
        assert initial['structure']['mask'] == first['structure']['mask']
        assert initial['curve'][0]['loss'] == pytest.approx(first['loss'], abs=1e-10)
        assert final['loss'] < first['loss']
        assert result['config'] == config
        assert result['structure']['mask'] != initial['structure']['mask']
        assert result['metadata']['seed'] == 42
        assert result['metadata']['parameters']['cells'] > 0
        assert len(result['cases']) == len(config['cases'])
        print(name, first['loss'], final['loss'], [powers(k) for k in result['cases']],
              final['valuesNm'], result['metadata']['elapsedSec'])
    with client(tmp_path, worker) as c:
        for index, (case, expected) in enumerate(zip(config['cases'], result['cases']), 1):
            replay = retest(c, result, case, index)
            assert powers(replay) == pytest.approx(powers(expected), abs=1e-10)
            np.testing.assert_allclose(replay['field']['intensity'], expected['field']['intensity'], atol=1e-10)
        if name == 'xor':
            assert [t['decision'] for t in final['terms']] == [False, True, True, False]
            assert final['met'] and final['highLowGap'] > 0.15
            assert all(k['referencePower'] == 1 for k in result['cases'])
            assert not any(result['cases'][0]['field']['intensity'])
            bright = deepcopy(config['cases'][-1])
            bright['inputs'][1]['phaseDeg'] = 0
            comparison = retest(c, result, bright, 5)
            assert 1 < comparison['total'] < 2
            print('XOR 同相输出', comparison['total'])
        elif name in ('equal', 'biased', 'custom'):
            assert final['met'] and final['terms'][0]['loss'] < first['terms'][0]['loss']
            assert result['cases'][0]['total'] >= 0.55
            assert len(result['cases']) == 1 and result['cases'][0]['wavelength'] == 1550
            assert [o['power'] / result['cases'][0]['total'] for o in result['cases'][0]['outputs']] == pytest.approx(
                config['objectives'][0]['ratios'], abs=0.03)
        elif name == 'converter':
            modes = powers(result['cases'][0])
            assert final['met'] and modes['OUT', 'TE1'] > modes['OUT', 'TE0']
            assert modes['OUT', 'TE1'] > powers(initial['cases'][0])['OUT', 'TE1']
        elif name == 'router':
            assert not final['met']
            for case, target, leak in zip(result['cases'], ('A', 'B'), ('B', 'A')):
                assert powers(case)[target, 'TE0'] > powers(case)[leak, 'TE0']
        else:
            changed = dict(config['cases'][0], wavelength=1500)
            assert retest(c, result, changed, 9)['wavelength'] == 1500
        assert c.get('/api/tasks/' + result['taskId'] + '/result').json() == result


def test_bundled_archive(tmp_path):
    from backend.main import create_app
    from fastapi.testclient import TestClient

    app = create_app(root=tmp_path)
    with TestClient(app, base_url='http://127.0.0.1:8000') as c:
        assert c.get('/api/templates/custom').json()['meta']['example'] == 'custom'
        result = c.get('/api/tasks/custom/result').json()
        assert result['source'] == 'precomputed'
        assert result['config'] == DeviceRequest.model_validate_json(CUSTOM.read_bytes()).config.model_dump(exclude_none=True)
        replay = retest(c, result, result['config']['cases'][0], 17)
        assert powers(replay) == pytest.approx(powers(result['cases'][0]), abs=1e-10)


def test_reject_invalid_physics_before_enqueue(tmp_path):
    cutoff = converter()
    cutoff['gridNm'] = 80
    cutoff['ports'][1]['widthNm'] = 320
    cutoff['iterations'] = 1
    near = splitter()
    near['ports'][1]['centerNm'] = near['ports'][2]['centerNm']
    outside = splitter()
    outside['ports'][0]['centerNm'] = 100
    invalid = bend()
    invalid['variables'][1]['upper'] = 3100
    mismatch = dict(splitter(), initialMask=dict(columns=1, rows=1, values=[0.5]))
    with client(tmp_path, worker) as c:
        for config, field in [(cutoff, 'ports.1.modes'), (near, 'ports.2.centerNm'),
                              (outside, 'ports.0.centerNm'), (invalid, 'variables.1.upper'),
                              (mismatch, 'initialMask')]:
            response = c.post('/api/tasks', json=dict(requestId='bad', configVersion=1, config=config))
            assert response.status_code == 422, response.text
            assert response.json()['detail']['field'] == field
        assert not c.app.state.scheduler.tasks


def test_input_mode_and_port_replay(tmp_path):
    config = forward(xor())
    config['ports'][0].update(widthNm=800, modes=['TE0', 'TE1'])
    config.update(cases=[config['cases'][1]], objectives=[])
    with client(tmp_path, worker) as c:
        result = run_service(c, dict(requestId='modes', configVersion=1, config=config))
        case = dict(config['cases'][0], inputs=[dict(port='L', mode='TE1', amplitude=1, phaseDeg=45)])
        replay = retest(c, result, case, 23)
        assert replay['total'] > 0
        assert replay['total'] != pytest.approx(result['cases'][0]['total'])
