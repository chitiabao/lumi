import json
from threading import Event

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocket, WebSocketDisconnect

from backend.main import create_app
from backend.storage import Store
from backend.tasks import Scheduler, worker
from engine.examples import router

CONFIG = router()
ORIGIN = 'http://localhost:3000'


def progress(version):
    structure = dict(version=version, widthUm=4, heightUm=3.2, gridNm=80, ports=CONFIG['ports'],
                     guides=[], mask=dict(columns=50, rows=40, values=[0.5] * 2000))
    point = dict(iteration=0, elapsedSec=0.1, structure=structure, valuesNm=[], cases=[], terms=[], loss=1)
    log = dict(sequence=1, iteration=0, level='info', message='开始计算')
    return dict(format='photonic-v1', iteration=0, total=CONFIG['iterations'], point=point, log=log, structure=structure)


def controlled(job, messages, stop):
    for _ in range(2):
        messages.put(('progress', progress(job['structureVersion'])))
    if job['requestId'] == 'hold':
        stop.wait(10)
        messages.put(('complete', {}))
    else:
        messages.put(('failed', {'reason': '求解失败，请重试'}))


def client(path, target=controlled):
    app = create_app(path / 'data', path / 'examples', target)
    return TestClient(app, base_url='http://127.0.0.1:8000', headers={'origin': ORIGIN})


def submit(c, key='hold', version=1, **config):
    return c.post('/api/tasks', json=dict(requestId=key, configVersion=version, config={**CONFIG, **config}))


def solve(c, version, wavelength=1470, phase=10):
    case = CONFIG['cases'][0]
    conditions = dict(case, wavelength=wavelength, inputs=[dict(case['inputs'][0], phaseDeg=phase)])
    return c.post('/api/tests', json=dict(sequence=2, format='photonic-v1', structureVersion=version,
                                         conditions=conditions))


def events(c, path, **kwargs):
    return c.websocket_connect('ws://127.0.0.1:8000' + path + '/events', **kwargs)


def terminal(c, path):
    with events(c, path) as ws:
        snap = ws.receive_json()
        assert snap['kind'] == 'snapshot'
        if snap['status'] in ('failed', 'complete', 'cancelled'):
            return snap['status']
        sequence = snap['sequence']
        while True:
            event = ws.receive_json()
            sequence += 1
            assert event['sequence'] == sequence
            if event['kind'] != 'progress':
                with pytest.raises(WebSocketDisconnect):
                    ws.receive_json()
                return event['kind']


def test_origins_and_limits(tmp_path):
    with client(tmp_path) as c:
        assert c.get('/api/health').headers['access-control-allow-origin'] == ORIGIN
        assert c.get('/api/health', headers={'origin': 'http://evil.invalid'}).status_code == 403
        assert c.get('/api/health', headers={'host': 'evil.invalid'}).status_code == 400
        for config, field in [({'gridNm': 9}, 'gridNm'), ({'iterations': 301}, 'iterations'),
                              ({'widthUm': -1}, 'widthUm'), ({'ports': []}, 'ports'),
                              ({'minFeatureNm': 50}, 'minFeatureNm')]:
            response = submit(c, **config)
            assert response.status_code == 422
            assert response.json()['detail']['field'] == field
        assert solve(c, 'unknown').status_code == 404
        task_id = submit(c).json()['taskId']
        with pytest.raises(WebSocketDisconnect) as denied:
            with events(c, f'/api/tasks/{task_id}', headers={'origin': 'null'}):
                pass
        assert denied.value.code == 1008


def test_cancel_queue_and_running_race(tmp_path):
    with client(tmp_path) as c:
        first = submit(c).json()
        path = '/api/tasks/' + first['taskId']
        assert submit(c).json()['taskId'] == first['taskId']
        assert submit(c, version=2).status_code == submit(c, widthUm=3).status_code == 409
        assert solve(c, first['structureVersion']).status_code == 409
        assert c.get(path + '/result').status_code == 409
        queued = '/api/tasks/' + submit(c, 'queued').json()['taskId']
        assert c.post(queued + '/cancel').json()['status'] == 'cancelled'
        with events(c, path) as ws:
            snap = ws.receive_json()
            if not snap['curve']:
                assert ws.receive_json()['kind'] == 'progress'
            with events(c, path) as reconnect:
                recovered = reconnect.receive_json()
                assert recovered['sequence'] == 1 and recovered['curve'][0]['loss'] == 1
                assert c.post(path + '/cancel').json()['status'] == 'cancelling'
                assert ws.receive_json() == reconnect.receive_json() == dict(
                    kind='cancelled', sequence=2, taskId=first['taskId'])
                with pytest.raises(WebSocketDisconnect):
                    ws.receive_json()
        assert c.post(path + '/cancel').json() == c.get(path).json()
        assert c.get(path + '/result').status_code == 409
        assert terminal(c, '/api/tasks/' + submit(c, 'after').json()['taskId']) == 'failed'
        assert c.get(queued).json()['sequence'] == 1
    with client(tmp_path) as c:
        for url, seq in ((queued, 1), (path, 2)):
            assert terminal(c, url) == 'cancelled'
            assert c.get(url).json()['sequence'] == seq


def test_snapshot_handoff(tmp_path, monkeypatch):
    with client(tmp_path) as c:
        submit(c)
        queued = submit(c, 'queued').json()
        task = c.app.state.scheduler.tasks[queued['taskId']]
        send = WebSocket.send_json

        async def cancel_during_snapshot(socket, data):
            if data['kind'] == 'snapshot':
                task.cancel()
            await send(socket, data)

        monkeypatch.setattr(WebSocket, 'send_json', cancel_during_snapshot)
        with events(c, '/api/tasks/' + queued['taskId']) as ws:
            assert ws.receive_json() == queued
            assert ws.receive_json() == dict(kind='cancelled', taskId=queued['taskId'], sequence=1)
            with pytest.raises(WebSocketDisconnect):
                ws.receive_json()


def test_restart_during_cancellation(tmp_path):
    store, examples = Store(tmp_path / 'data'), Store(tmp_path / 'examples')
    scheduler = Scheduler(store, examples)
    snap = scheduler.submit(dict(requestId='hold', configVersion=1, config=CONFIG))
    task = scheduler.tasks[snap['taskId']]
    task.stop = Event()
    snap['status'] = 'running'
    payload = progress(snap['structureVersion'])
    for _ in range(2):
        task.progress(payload)
    assert task.cancel()['status'] == 'cancelling' and task.stop.is_set()
    restored = Scheduler(store, examples).tasks[snap['taskId']]
    assert restored.snapshot['status'] == 'cancelled'
    assert restored.snapshot['curve'] == [payload['point']] and restored.snapshot['sequence'] == 2
    task.finish('complete', {'logs': [{'invalid': True}]})
    assert task.snapshot == restored.snapshot


def test_restart_and_retry(tmp_path):
    with client(tmp_path) as c:
        old = submit(c).json()
        submit(c, 'queued')
    with client(tmp_path) as c:
        recovered = submit(c).json()
        assert recovered['taskId'] == old['taskId'] and recovered['status'] == 'failed'
        assert '重启' in submit(c, 'queued').json()['reason']
        for key in ('failure', 'retry'):
            task = submit(c, key).json()
            assert task['taskId'] != old['taskId']
            assert terminal(c, '/api/tasks/' + task['taskId']) == 'failed'
            assert '重试' in submit(c, key).json()['reason']


def test_real_result_example_and_fixed_structure(tmp_path):
    with client(tmp_path, worker) as c:
        task = submit(c).json()
        path = '/api/tasks/' + task['taskId']
        assert terminal(c, path) == 'complete', c.get(path).json()
        result = c.get(path + '/result').json()
        assert result['source'] == 'live' and len(result['curve']) == 11
        assert c.post(path + '/cancel').json()['status'] == 'complete'
        archive = tmp_path / 'data' / task['taskId'] / 'arrays.npz'
        with np.load(archive, allow_pickle=False) as data:
            arrays = dict(data)
            assert json.loads(data['config'].item()) == result['config']
            assert json.loads(data['parameters'].item()) == result['metadata']['parameters']
            assert data['engineVersion'].item() == result['metadata']['engineVersion']
            assert np.iscomplexobj(data['Ey_1310'])
            sample = dict(result, taskId='example', source='precomputed',
                          structure=dict(result['structure'], version='example-v1'))
            sample['curve'] = [dict(p, structure=dict(p['structure'], version='example-v1')) for p in result['curve']]
            Store(tmp_path / 'examples').save_result(sample, arrays)
    with client(tmp_path, worker) as c:
        assert c.get('/api/tasks/example/result').json() == sample
        assert c.get(path + '/result').json() == result
        assert submit(c).json()['status'] == 'complete'
        for version in (task['structureVersion'], 'example-v1'):
            output = solve(c, version).json()
            assert output['source'] == 'live' and output['structureVersion'] == version
            assert output['conditions']['wavelength'] == 1470 and output['sequence'] == 2
        version = task['structureVersion']
        for case in result['cases']:
            for phase, sign in ((0, 1), (180, -1)):
                output = solve(c, version, case['wavelength'], phase).json()
                assert output['structureVersion'] == version and output['source'] == 'live'
                assert output['conditions']['inputs'][0]['phaseDeg'] == phase
                replay = output['result']
                assert [m['power'] for m in replay['outputs']] == pytest.approx([m['power'] for m in case['outputs']])
                field = case['field']
                np.testing.assert_allclose(replay['field']['intensity'], field['intensity'], atol=1e-10)
                np.testing.assert_allclose(replay['field']['real'], sign * np.array(field['real']), atol=1e-10)
        assert c.get(path + '/result').json() == result
        store = Store(tmp_path / 'data')
        for key, value in dict(config='{}', parameters='{}', engineVersion='other',
                               structureVersion='other', configVersion=99,
                               density=np.zeros_like(arrays['density'])).items():
            np.savez_compressed(archive, **{**arrays, key: value})
            with pytest.raises(ValueError):
                store.density(task['taskId'])
        assert solve(c, version).status_code == 503
