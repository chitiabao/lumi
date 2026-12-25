from math import pi

import pytest
from fastapi.testclient import TestClient
from backend.chip_archive import digest
from backend.main import create_app


def client(root):
    return TestClient(create_app(root, examples=root / 'empty'), base_url='http://127.0.0.1:8000/api/chips/')


def test_chip_roundtrip(tmp_path):
    with client(tmp_path) as c:
        draft = c.get('templates/mzi').json()
        assert c.post('validate', json=draft).json() == []
        snap = c.post('projects', json=draft).json()
        path = 'projects/' + snap['projectId']
        assert c.get(path).json() == snap
        draft['control']['phases']['p'] = pi / 3
        edit = dict(config=draft, revision=1)
        updated = c.post(path, json=edit).json()
        assert updated['revision'] == 2 and updated['designVersion'] == 1
        assert c.post(path, json=edit).status_code == 409
        assert c.post(path + '/copy', json=dict(revision=2, name='另存')).json()['projectId'] != snap['projectId']
        mzi = next(v for v in draft['design']['circuits'] if v['id'] == 'mzi')
        mzi['links'].pop()
        assert c.post('validate', json=draft).json()
        invalid = c.post('projects', json=draft).json()
        assert c.post('tasks', json=dict(projectId=invalid['projectId'], revision=1, requestId='bad')).status_code == 422
        assert not c.app.state.scheduler.chip_jobs
        assert c.post(path, json=dict(config=draft, revision=2)).json()['designVersion'] == 2
    with client(tmp_path) as c:
        assert len(c.get('projects').json()) == 3
        assert c.get(path + '?revision=2').json() == updated
        restored = c.post(path + '/restore', json=dict(revision=3, fromRevision=1)).json()
        assert restored['config'] == snap['config'] and restored['revision'] == 4
        assert len(c.get(path + '/history').json()) == 4
        assert c.get('projects/missing').status_code == 404


def test_chip_archive_requires_current_references(tmp_path):
    from engine.chip import SOLVER, simulate
    from schema.chip import ChipConfig, ChipRun

    with client(tmp_path) as c:
        config = c.get('templates/mzi').json()
        snap = c.post('projects', json=config).json()
        c.app.state.chips.put_run(ChipRun(taskId='task', projectId=snap['projectId'], revision=1,
                                          designVersion=1, source='live', origin='task', solver=SOLVER,
                                          result=simulate(ChipConfig.model_validate(config))))
        archive = c.get('projects/' + snap['projectId'] + '/archive').json()
        imported = c.post('import', json=archive).json()
        archive.pop('checksum')
        run, = archive['runs']
        assert imported['config'] == config and imported['projectId'] != snap['projectId']
        copied, = c.get('projects/' + imported['projectId'] + '/runs').json()
        assert copied['origin'] == 'task' and copied['source'] == 'archive'
        for invalid in (dict(archive, runs=[dict(run, origin='')]), dict(archive, dependencies=[]),
                        dict(archive, snapshot=dict(snap, config=dict(config, format='chip-v0')))):
            response = c.post('import', json=dict(invalid, checksum=digest(invalid)))
            assert response.status_code == 422
        assert len(c.get('projects').json()) == 2


def test_chip_phase():
    from engine.chip_templates import template
    from engine.chip import simulate
    config = template('mzi')
    for phase, same in [(0, 0), (pi / 2, .5), (pi, 1), (pi / 3, .25)]:
        config.control.phases['p'] = phase
        obs = simulate(config)['coherent']
        assert obs['outputs']['OUT1']['power'] == pytest.approx(same, abs=1e-9)
        assert obs['outputs']['OUT2']['power'] == pytest.approx(1 - same, abs=1e-9)
        assert 'c1.OUT1' in obs['internal']


@pytest.fixture
def benes_library(tmp_path):
    import gzip
    import json
    from pathlib import Path
    from backend.model_store import ChipModelStore
    from schema.chip import ChipLibraryEntry

    with gzip.open(Path(__file__).with_name('benes_v1.json.gz')) as stream:
        frozen = json.load(stream)
    model = frozen['model']
    entry = ChipLibraryEntry(id=model['id'], version=model['version'], name='冻结耦合器', model=model,
                             deviceProjectId='device', taskId='extraction', structureVersion=model['version'],
                             structureDigest=digest(model['calibration']['structure']), references=[],
                             portMap={p['id']: p['id'] for p in model['ports']})
    ChipModelStore(tmp_path).put(entry)
    return frozen


def _post(c, url, body):
    response = c.post(url, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _baseline(c, config):
    from test_chip_runs import task, wait

    snap = _post(c, 'projects', config)
    path = 'projects/' + snap['projectId']
    run = wait(c, task(c, snap))
    source = dict(sourceRevision=1, sourceRunId=run['taskId'])
    baseline = _post(c, path + '/baselines', source)
    assert _post(c, path + '/baselines', source) == baseline
    assert baseline['conditions']['resultDigest'] == digest(run['result'])
    return path, baseline, run


def _preview(c, changes, intent, request_id, retest=False):
    preview = _post(c, changes + '/preview', intent)
    assert not preview['missing'] and not preview['conflicts']
    assert preview['canRetest'] == bool(intent.get('baselineId'))
    return dict(intent=intent, digest=preview['digest'], requestId=request_id, retest=retest)


def test_a3_benes_replace_and_revert(tmp_path, benes_library):
    import numpy as np
    from backend.chip_tasks import execution_copy
    from schema.chip import ChipConfig
    from test_chip_runs import task, wait

    frozen = benes_library
    config = dict(frozen['config'], control=dict(frozen['config']['control'], table={}))
    model = frozen['model']

    def check(run, index):
        result = run['result']
        assert result['table'] == frozen['config']['control']['table']
        assert len(result['matrices']) == 504
        np.testing.assert_allclose([row for m in result['matrices'] for row in m['powers']],
                                   frozen['powers'][index], rtol=0, atol=1e-9)

    with client(tmp_path) as c:
        path, baseline, original = _baseline(c, config)
        changes = path + '/model-changes'
        check(original, 0)
        assert '仅模型快照' in c.post('models/source', json=model).text
        archive = c.get(path + '/archive').json()
        archive.pop('checksum')
        archive['snapshot']['config']['design']['models'].append(dict(model, calibration={'verified': True}))
        archive['dependencies'].append({k: model[k] for k in ('id', 'version', 'reference')})
        assert c.post('import', json=dict(archive, checksum=digest(archive))).status_code == 422
        intent = dict(expectedRevision=1, baselineId=baseline['baselineId'], path='s1/c1',
                      modelId=model['id'], version=model['version'])
        body = _preview(c, changes, intent, 'single', True)
        single = _post(c, changes, body)
        assert single['preview']['paths'] == ['s1/c1']
        assert single['preview']['staleRuns'] == [original['taskId']]
        attempt, = single['attempts']
        check(wait(c, 'tasks/' + attempt['taskId']), 1)
        one = c.get(path).json()
        assert one['config']['design']['overrides'] == {'s1/c1': model['id']}
        assert one['config']['control'] == config['control']
        ordinary = wait(c, task(c, one))

    with client(tmp_path) as c:
        assert c.get(path + '/baselines').json() == [baseline]
        replay = _post(c, changes, body)
        assert replay['changeId'] == single['changeId']
        assert [a['taskId'] for a in replay['attempts']] == [attempt['taskId']]
        assert c.post(changes, json=dict(body, retest=False)).status_code == 409
        renamed = _post(c, path, dict(revision=2, config=dict(one['config'], name='保留名称')))
        assert renamed['designVersion'] == one['designVersion']
        all_intent = dict(intent, expectedRevision=3, scope='all')
        all_body = _preview(c, changes, all_intent, 'all', True)
        full = _post(c, changes, all_body)
        paths = {f's{s}/c{i}' for s in range(1, 7) for i in (1, 2)}
        assert set(full['preview']['paths']) == paths
        assert full['preview']['restoredPaths'] == ['s1/c1']
        assert c.get(path).json()['config']['design']['overrides'] == dict.fromkeys(paths, model['id'])
        check(wait(c, 'tasks/' + full['attempts'][0]['taskId']), 2)
        for change, passed, failures in [(single, 0, 1806), (full, 24, 0)]:
            detail = c.get(changes + '/' + change['changeId']).json()
            report = detail['attempts'][0]['report']
            assert report['kind'] == 'fixed' and len(report['rows']) == 2016
            assert (report['before']['passed'], report['before']['failures']) == (1, 1554)
            assert (report['after']['passed'], report['after']['failures']) == (passed, failures)
        listed = c.get(changes, params={'baselineId': baseline['baselineId']}).json()
        assert [v['changeId'] for v in listed] == [full['changeId'], single['changeId']]
        assert all(v['attempts'][0]['report'] is None for v in listed)
        assert c.get(path + '/runs').json() == [ordinary, original]

        for revision, change, expected, reference in [
            (4, full, renamed['config'], ordinary), (5, single, dict(config, name='保留名称'), original)
        ]:
            undo = dict(expectedRevision=revision, operation='revert', revertId=change['changeId'])
            request = _preview(c, changes, undo, f'undo-{revision}')
            url = changes + '/' + change['changeId'] + '/revert'
            reverted = _post(c, url, request)
            assert _post(c, url, request) == reverted
            snap = c.get(path).json()
            assert snap['revision'] == revision + 1 and snap['config'] == expected
            automatic = wait(c, task(c, snap))
            assert automatic['result']['table'] == reference['result']['table']
            assert automatic['result']['matrices'] == reference['result']['matrices']
            if change == full:
                fixed = execution_copy(ChipConfig.model_validate(snap['config']), baseline['conditions']['table'], 'fixed')
                control = _post(c, 'projects', fixed.model_dump(mode='json'))
                check(wait(c, task(c, control)), 1)
            else:
                check(automatic, 0)
        assert c.get(path + '?revision=2').json() == one
        assert [v['revision'] for v in c.get(path + '/history').json()] == [6, 5, 4, 3, 2, 1]
        assert [v['revision'] for v in c.get(changes).json()] == [6, 5, 4, 2]
        assert c.get(path + '/baselines').json() == [baseline]


def test_v2_stale_preview_and_intervening_edits(tmp_path, benes_library):
    model = benes_library['model']
    with client(tmp_path) as c:
        config = c.get('templates/benes').json()
        path, baseline, _ = _baseline(c, config)
        changes = path + '/model-changes'
        intent = dict(expectedRevision=1, baselineId=baseline['baselineId'], path='s1/c1',
                      modelId=model['id'], version=model['version'])
        stale = _preview(c, changes, intent, 'stale')
        assert c.post(changes, json=dict(stale, digest='expired')).status_code == 409
        renamed = _post(c, path, dict(revision=1, config=dict(config, name='改名')))
        assert c.post(changes, json=stale).status_code == 409
        assert c.get(path).json() == renamed and c.get(changes).json() == []
        change = _post(c, changes, _preview(c, changes, dict(intent, expectedRevision=2), 'replace'))
        assert not change['attempts']
        edited = c.get(path).json()['config']
        edited['test']['power'] *= 2
        saved = _post(c, path, dict(revision=3, config=edited))
        assert c.post(changes + '/preview', json=dict(intent, expectedRevision=4, scope='all')).status_code == 409
        undo = dict(operation='revert', revertId=change['changeId'], expectedRevision=4)
        request = _preview(c, changes, undo, 'revert')
        edited['design']['overrides'].clear()
        latest = _post(c, path, dict(revision=saved['revision'], config=edited))
        assert c.post(changes + '/' + change['changeId'] + '/revert', json=request).status_code == 409
        assert c.post(changes + '/preview', json=dict(undo, expectedRevision=5)).status_code == 409
        assert c.get(path).json() == latest and c.get(changes).json() == [change]


def test_v3_failed_retest_recovers_without_overwriting_edits(tmp_path, benes_library, monkeypatch):
    from backend import chip_tasks
    from test_chip_runs import wait
    model = benes_library['model']
    with client(tmp_path) as c:
        config = c.get('templates/benes').json()
        path, baseline, original = _baseline(c, config)
        changes = path + '/model-changes'
        intent = dict(expectedRevision=1, baselineId=baseline['baselineId'], path='s1/c1',
                      modelId=model['id'], version=model['version'])
        body = _preview(c, changes, intent, 'try', True)
        with monkeypatch.context() as patch:
            host = chip_tasks.resources.snapshot(tmp_path)
            patch.setattr(chip_tasks.resources, 'snapshot', lambda _: host.model_copy(update={'availableBytes': 2}))
            change = _post(c, changes, body)
        url = changes + '/' + change['changeId']
        assert c.get(url).json()['attempts'][0]['status'] == 'failed'
        edited = c.get(path).json()['config']
        edited['design']['layout']['s1'] = {'x': 15, 'y': 10}
        edited['rules']['maxLossDb'] += 0.1
        edited['name'] = '保留改名'
        edited['test']['centerNm'] = 1551
        _post(c, path, dict(revision=2, config=edited))
        retry = _post(c, url + '/runs', dict(mode='fixed', requestId='again'))
        run = wait(c, 'tasks/' + retry['attempts'][0]['taskId'])
        assert run['revision'] == 2 and run['result']['table'] == original['result']['table']
        assert len(c.get(url).json()['attempts']) == 2
        assert c.get(path).json()['revision'] == 3
        undo = dict(expectedRevision=3, operation='revert', revertId=change['changeId'])
        _post(c, url + '/revert', _preview(c, changes, undo, 'undo'))
        restored = c.get(path).json()['config']
        assert restored['design']['overrides'] == {} and restored['design']['models'] == config['design']['models']
        for field in ('name', 'rules', 'test'):
            assert restored[field] == edited[field]
        assert restored['design']['layout'] == edited['design']['layout']


def test_v3_reroute_and_freeze_experiment(tmp_path, benes_library):
    from test_chip_runs import wait

    model = benes_library['model']
    with client(tmp_path) as c:
        config = c.get('templates/benes').json()
        config['control']['word'] = '000000'
        path, baseline, original = _baseline(c, config)
        changes = path + '/model-changes'
        intent = dict(expectedRevision=1, baselineId=baseline['baselineId'], path='s1/c1',
                      modelId=model['id'], version=model['version'])
        change = _post(c, changes, _preview(c, changes, intent, 'manual', True))
        url = changes + '/' + change['changeId']
        fixed = wait(c, 'tasks/' + change['attempts'][0]['taskId'])
        assert fixed['result']['word'] == original['result']['word'] == '000000'
        request = dict(mode='reroute', requestId='reroute')
        retry = _post(c, url + '/runs', request)
        rerouted = wait(c, 'tasks/' + retry['attempts'][0]['taskId'])
        assert rerouted['result']['word'] != fixed['result']['word']
        assert c.get(path).json()['config']['control'] == config['control']

    with client(tmp_path) as c:
        replay = _post(c, url + '/runs', request)
        assert [a['taskId'] for a in replay['attempts']] == [rerouted['taskId'], fixed['taskId']]
        assert all(a['report'] is None for a in replay['attempts'])
        assert c.post(url + '/runs', json=dict(request, mode='fixed')).status_code == 409
        attempts = c.get(url).json()['attempts']
        for attempt, run, mode in zip(attempts, [rerouted, fixed], ['reroute', 'fixed'], strict=True):
            assert attempt['status'] == 'complete' and attempt['taskId'] == run['taskId']
            assert attempt['report']['kind'] == attempt['mode'] == mode
            assert c.get(path + '/runs/' + run['taskId'] + '?revision=2').json() == run
        source = dict(sourceRunId=rerouted['taskId'], sourceRevision=2)
        assert c.post(path + '/baselines', json=dict(source, sourceRevision=1)).status_code == 404
        new = _post(c, path + '/baselines', source)
        assert new['conditions']['table'] == rerouted['result']['table'] != baseline['conditions']['table']
        assert new['conditions']['resultDigest'] == digest(rerouted['result'])
        assert c.get(changes, params={'baselineId': new['baselineId']}).json() == []
        again = dict(intent, expectedRevision=2, baselineId=new['baselineId'], path='s1/c2')
        second = _post(c, changes, _preview(c, changes, again, 'refrozen', True))
        run = wait(c, 'tasks/' + second['attempts'][0]['taskId'])
        assert run['result']['table'] == new['conditions']['table']
        assert c.get(changes + '/' + second['changeId']).json()['attempts'][0]['report']['kind'] == 'fixed'
        assert c.get(url).json()['attempts'] == attempts
        assert c.get(path + '/runs').json() == [original]
