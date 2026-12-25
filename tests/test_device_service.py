import json

import numpy as np

from backend.tasks import worker
from engine.examples import forward, splitter
from test_backend import client, events, terminal


def submit(c, config, key='split', version=1):
    return c.post('/api/tasks', json=dict(requestId=key, configVersion=version, config=config))


def hold(job, messages, stop):
    stop.wait(15)
    messages.put(('complete', {}))


def test_device_error_paths(tmp_path):
    with client(tmp_path) as c:
        config = splitter()
        config['ports'][1]['widthNm'] = 0
        assert submit(c, config).json()['detail']['field'] == 'ports.1.widthNm'
        config = splitter()
        config['ports'][1]['id'] = config['ports'][0]['id']
        assert submit(c, config).json()['detail']['field'] == 'ports.1'
        config = splitter()
        config['cases'][0]['inputs'][0]['port'] = 'unknown'
        assert submit(c, config).json()['detail']['field'] == 'cases.0.inputs.0'
        config = splitter()
        config['mode'] = 'forward'
        assert submit(c, config).json()['detail']['field'] == 'iterations'
        request = dict(sequence=1, structureVersion='unknown', conditions=config['cases'][0])
        assert c.post('/api/tests', json=request).json()['detail']['field'] == 'format'
        request['format'] = 'photonic-v1'
        request['conditions']['inputs'][0]['amplitude'] = -1
        assert c.post('/api/tests', json=request).json()['detail']['field'] == 'conditions.inputs.0.amplitude'
        assert not c.app.state.scheduler.tasks


def test_device_budget(tmp_path, monkeypatch):
    from engine import resources
    host = resources.snapshot(tmp_path).model_copy(update={'availableBytes': None})
    monkeypatch.setattr(resources, 'snapshot', lambda _: host)
    with client(tmp_path) as c:
        config = splitter()
        many = [dict(config['cases'][0], id=f'case-{i}') for i in range(10)]
        for changes in (dict(iterations=300), dict(cases=config['cases'] + many), dict(gridNm=10)):
            response = submit(c, config | changes)
            assert response.status_code == 422
            detail = response.json()['detail']
            assert detail['field'] == 'resources' and detail['retryable'] and '保守模式' in detail['message']
        assert not c.app.state.scheduler.tasks


def test_device_identity_cancel_restart(tmp_path):
    config = forward(splitter((0.7, 0.3)))
    with client(tmp_path, hold) as c:
        task = submit(c, config).json()
        assert task['format'] == 'photonic-v1' and task['total'] == 0
        path = '/api/tasks/' + task['taskId']
        del config['cases'][0]['normalization']
        assert submit(c, config).json()['taskId'] == task['taskId']
        assert submit(c, config, version=2).status_code == 409
        assert submit(c, config | dict(seed=10)).status_code == 409
        queued = '/api/tasks/' + submit(c, config, 'queued').json()['taskId']
        assert c.post(queued + '/cancel').json()['status'] == 'cancelled'
        with events(c, path) as ws:
            snapshot = ws.receive_json()
            assert snapshot['format'] == 'photonic-v1' and snapshot['status'] == 'running'
            assert c.post(path + '/cancel').json()['status'] == 'cancelling'
            assert ws.receive_json() == dict(kind='cancelled', sequence=1, taskId=task['taskId'])
        interrupted = submit(c, config, 'interrupted').json()
    with client(tmp_path, hold) as c:
        for url in (path, queued):
            assert terminal(c, url) == 'cancelled'
            assert c.get(url + '/result').status_code == 409
        restored = submit(c, config, 'interrupted').json()
        assert restored['taskId'] == interrupted['taskId'] and restored['status'] == 'failed'
        assert submit(c, config).json()['taskId'] == task['taskId']


def test_device_archive_and_replay(tmp_path):
    config = forward(splitter())
    case = config['cases'][0]
    config['cases'].append(dict(case, id='reverse', inputs=[dict(case['inputs'][0], phaseDeg=180)]))
    with client(tmp_path, worker) as c:
        task = submit(c, config).json()
        path = '/api/tasks/' + task['taskId']
        assert terminal(c, path) == 'complete', c.get(path).json()
        snapshot = c.get(path).json()
        assert snapshot['sequence'] == 2 and snapshot['curve'][0]['iteration'] == 0
        result = c.get(path + '/result').json()
        assert result['curve'] == snapshot['curve']
        assert [item['id'] for item in result['cases']] == ['main', 'reverse']
    with client(tmp_path, worker) as c:
        request = dict(format='photonic-v1', sequence=7, structureVersion=task['structureVersion'], conditions=case)
        invalid = dict(case, inputs=[dict(case['inputs'][0], port='unknown')])
        assert c.post('/api/tests', json=dict(request, conditions=invalid)).status_code == 422
        replay = c.post('/api/tests', json=request).json()
        assert replay['sequence'] == 7 and replay['conditions'] == case
        np.testing.assert_allclose(replay['result']['field']['real'], result['cases'][0]['field']['real'], atol=1e-10)
        assert c.get(path + '/result').json() == result
        folder = tmp_path / 'data' / task['taskId']
        state_path = folder / 'state.json'
        original = state_path.read_bytes()
        state = json.loads(original)
        state['request']['config']['seed'] += 1
        state_path.write_text(json.dumps(state), encoding='utf-8')
        assert c.get(path + '/result').status_code == 503
        state_path.write_bytes(original)
        archive = folder / 'arrays.npz'
        with np.load(archive, allow_pickle=False) as data:
            arrays = dict(data)
        for component in ('Ex', 'Ey', 'Hz'):
            main, reverse = arrays[f'{component}_main'], arrays[f'{component}_reverse']
            assert np.iscomplexobj(main) and np.iscomplexobj(reverse)
            np.testing.assert_allclose(main, -reverse, atol=1e-10)
        arrays['Ey_main'].flat[0] += 1j
        np.savez_compressed(archive, **arrays)
        assert c.get(path + '/result').status_code == 503
        assert c.post('/api/tests', json=request).status_code == 503
