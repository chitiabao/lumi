from copy import deepcopy

import pytest

from engine import resources
from engine.examples import splitter, converter
from engine.solver import _Hz
from test_backend import client
from test_device_service import submit, hold


def preview(c, config):
    response = c.post('/api/estimate', json=dict(configVersion=17, config=config))
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['configVersion'] == 17
    return result


def test_draft_and_read_only(tmp_path, monkeypatch):
    monkeypatch.setattr(_Hz, 'solve', lambda *_: pytest.fail('预检不能求解全场'))
    config = dict(splitter((.2, .3, .5)), iterations=32)
    with client(tmp_path) as c:
        for grid in (None, '', '40', 50.5, 9, 101):
            r = preview(c, dict(config, gridNm=grid))
            assert r['decision'] is r['estimate'] is r['gridNm'] is None
            assert 'gridNm' in r['errors'] and len(r['presets']) == 4
        for grid in (10, 40, 50, 80, 100):
            r = preview(c, dict(config, gridNm=grid))
            assert r['gridNm'] == grid and r['size']['cells'] * 68 == r['estimate']['workload']['cellSolves']
            assert [p['gridNm'] for p in r['presets']] == [90, 54, 38, 27]
        r = preview(c, dict(config, minFeatureNm=50))
        assert 'minFeatureNm' in r['errors'] and len(r['presets']) == 4
        bad = converter()
        bad['ports'][1]['widthNm'] = 320
        r = preview(c, dict(bad, gridNm=80))
        assert '截止' in r['errors']['ports.1.modes']
        assert not c.app.state.scheduler.tasks and not (tmp_path / 'data').exists()


def test_resample_and_duplicate_first(tmp_path, monkeypatch):
    host = resources.snapshot(tmp_path)
    host.availableBytes = host.diskFreeBytes = 8 * 2**30
    monkeypatch.setattr(resources, 'snapshot', lambda _: host)
    config = dict(splitter((.2, .3, .5)), iterations=32, gridNm=40)
    original = deepcopy(config)
    with client(tmp_path, hold) as c:
        before = preview(c, config)
        assert before['decision']['risk'] == 'normal'
        first = submit(c, config).json()
        host.availableBytes = 300 * 2**20
        after = preview(c, config)
        assert after['decision']['risk'] == 'insufficient'
        assert any('nm' in item for item in after['decision']['suggestions'])
        assert before['presets'] == after['presets'] and after['gridNm'] == 40
        host.availableBytes = 1
        assert submit(c, config).json()['taskId'] == first['taskId']
        assert submit(c, config, version=2).status_code == 409
        assert submit(c, config, 'other').json()['detail']['field'] == 'resources'
        assert c.post('/api/tasks', json=dict(config=config, requestId='fake', configVersion=1,
                                             decision=before['decision'])).status_code == 422
        assert config == original
        assert c.app.state.scheduler.requests['split'].request['config'] == original


def test_no_replay_on_low_memory(tmp_path, monkeypatch):
    from backend.main import create_app
    from fastapi.testclient import TestClient
    host = resources.snapshot(tmp_path)
    host.availableBytes = 1
    monkeypatch.setattr(resources, 'snapshot', lambda _: host)
    with TestClient(create_app(tmp_path), base_url='http://127.0.0.1:8000') as c:
        data = c.get('/api/tasks/custom/result').json()
        body = dict(sequence=1, format=data['format'], structureVersion=data['structure']['version'],
                    conditions=data['config']['cases'][0])
        assert c.post('/api/tests', json=body).json()['detail']['field'] == 'resources'
        assert c.get('/api/tasks/custom/result').json() == data


def test_reject_non_device_config(tmp_path):
    config = dict(device='wavelength-router', gridNm=80, iterations=10)
    with client(tmp_path) as c:
        draft = preview(c, config)
        assert draft['errors'] and not draft['presets'] and draft['estimate'] is None
        assert submit(c, config).status_code == 422
        assert not c.app.state.scheduler.tasks
