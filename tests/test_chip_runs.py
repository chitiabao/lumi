import asyncio
import json
from copy import deepcopy
from types import SimpleNamespace
from uuid import uuid4

import numpy as np
import pytest
from test_chip_api import client
from backend import chip_tasks
from backend.chip_store import ChipStore
from engine import chip_comparison
from engine.chip_templates import template
from schema.chip import ChipComparison


def task(c, snap, fresh=True):
    body = dict(projectId=snap['projectId'], revision=snap['revision'], requestId=uuid4().hex, fresh=fresh)
    res = c.post('tasks', json=body)
    assert res.status_code == 200, res.text
    assert c.post('tasks', json=body).json()['taskId']==res.json()['taskId']
    return 'tasks/'+res.json()['taskId']


def wait(c, path, expected='complete'):
    with c.websocket_connect('ws://127.0.0.1:8000/api/chips/'+path+'/events',headers={'origin':'http://localhost:3000'}) as ws:
        prev = -1
        while True:
            update=ws.receive_json()
            assert update['sequence']>prev
            prev=update['sequence']
            if update['status'] in ('complete','cancelled','failed'):
                assert update['status']==expected, update
                break
    assert c.get(path).json()['status']==expected
    res=c.get(path+'/result')
    assert res.status_code==(200 if expected=='complete' else 409)
    return res.json()


def test_execution_copy():
    config = template('benes')
    config.control.word = '000000'
    config.control.table = {'old': '000000'}
    table = {'new': '111111'}
    fixed = chip_tasks.execution_copy(config, table, 'fixed')
    reroute = chip_tasks.execution_copy(config, table, 'reroute')
    assert fixed.control.table == table and not fixed.control.word
    assert not reroute.control.table and not reroute.control.word
    fixed.control.table.clear()
    fixed.design.switches.clear()
    assert table and config.design.switches and config.control.word == '000000'
    assert config.control.table == {'old': '000000'}
    with pytest.raises(ValueError):
        chip_tasks.execution_copy(config, {}, 'fixed')
    single = template('mzi')
    copy = chip_tasks.execution_copy(single, None, 'fixed')
    assert copy == single and copy.control.phases is not single.control.phases
    with pytest.raises(ValueError):
        chip_tasks.execution_copy(single, {}, 'reroute')


@pytest.mark.parametrize('scenario', ['complete', 'fixed', 'reroute', 'queue_full', 'queued_cancel', 'running_cancel',
                                      'failed', 'interrupted', 'queued_interrupt'])
def test_experiment_job(tmp_path, monkeypatch, scenario):
    store = ChipStore(tmp_path)
    routing = scenario in ('fixed', 'reroute')
    mode = 'reroute' if scenario == 'reroute' else 'fixed'
    paths = ['s1/c1'] if routing else ['c1']
    before = template('benes' if routing else 'mzi')
    if routing:
        before.control.word = '000000'
    before_result = chip_tasks.simulate(before)
    design = store.create(before)
    project = design.projectId
    design.config = chip_tasks.execution_copy(design.config, before_result.get('table'), mode)
    scheduler = SimpleNamespace(chip_jobs={}, jobs=asyncio.Queue(maxsize=1), chip_requests={})
    with store._connection(write=True) as db:
        db.execute("INSERT INTO model_changes VALUES ('c', ?, NULL, 'req', 'digest', 1, '{}')", (project,))
        db.execute('''INSERT INTO attempts (attemptId, projectId, changeId, revision, requestId, requestDigest,
                                           taskId, status, mode, execution)
                      VALUES ('a', ?, 'c', 1, 'r', 'digest', 't', 'queued', ?, ?)''',
                   (project, mode, design.config.control.model_dump_json()))

    def attempt():
        with store._connection() as db:
            return db.execute("SELECT * FROM attempts WHERE taskId='t'").fetchone()

    original_compare = chip_comparison.compare

    def compare(config, result, after, data, paths, mode):
        assert config is before and result is before_result and after is design.config
        assert data['mode'] == result['mode']
        assert attempt()['status'] == 'running'
        if scenario == 'interrupted':
            store.interrupt_attempts()
        if scenario == 'failed':
            raise ValueError('对照异常')
        return original_compare(config, result, after, data, paths, mode)

    monkeypatch.setattr(chip_comparison, 'compare', compare)
    if scenario == 'queue_full':
        scheduler.jobs.put_nowait(None)
    snap = chip_tasks.enqueue_experiment(scheduler, store, design, 't', mode, before, before_result, paths)
    job = scheduler.chip_jobs['t']
    if scenario != 'queue_full':
        assert scheduler.jobs.get_nowait() == (job, None, None)
        assert attempt()['status'] == snap['status'] == 'queued'
        if scenario == 'queued_cancel':
            job.cancel()
        if scenario == 'queued_interrupt':
            store.interrupt_attempts()

        async def execute():
            running = asyncio.create_task(job.execute_chip(tmp_path))
            await asyncio.sleep(0)
            if scenario == 'running_cancel':
                job.cancel()
                assert attempt()['status'] == 'cancelling'
            await running

        asyncio.run(execute())
    row = attempt()
    assert not store.runs(project) and not scheduler.chip_requests
    if scenario == 'complete' or routing:
        assert row['status'] == snap['status'] == 'complete'
        assert store.run(project, 1, 't') == job.result and job.result.source == 'live'
        assert ChipComparison.model_validate_json(row['report']).kind == mode
        if routing:
            assert store.get(project).config == before
            expected = before_result if mode == 'fixed' else chip_tasks.simulate(template('benes'))
            assert job.result.result['table'] == expected['table']
    else:
        assert row['report'] is row['run'] is job.result is None
        if scenario in ('queued_interrupt', 'interrupted'):
            assert row['status'] == 'interrupted' and '重启' in row['reason']
        elif scenario in ('queued_cancel', 'running_cancel'):
            assert row['status'] == snap['status'] == 'cancelled'
        else:
            assert row['status'] == snap['status'] == 'failed' and row['reason']
            assert ('排队' if scenario == 'queue_full' else '对照异常') in row['reason']


def test_blank_coupler_runs_survive_restart(tmp_path):
    with client(tmp_path) as c:
        blank = c.get('templates/blank').json()
        first = c.post('projects', json=dict(blank, name='分光芯片')).json()
        second = c.post('projects', json=blank).json()
        path = 'projects/' + first['projectId']
        other = 'projects/' + second['projectId']
        assert path != other
        empty = dict(blank, name='备用芯片')
        saved = c.post(other, json=dict(revision=1, config=empty)).json()
        assert saved['revision'] == 2 and saved['config'] == empty
        assert c.get(path).json() == first

        config = deepcopy(first['config'])
        design = config['design']
        top = next(v for v in design['circuits'] if v['id'] == design['root'])
        assert not top['instances'] and not top['ports'] and not top['links']
        coupler = next(m for m in design['models'] if m['kind'] == 'coupler')
        top['ports'] = coupler['ports']
        top['bindings'] = {p['id']: 'c1.' + p['id'] for p in top['ports']}
        top['instances'].append(dict(id='c1', ref=coupler['id'], params={}))
        config['test']['inputs'] = {'IN1': dict(re=1, im=0)}
        runs = {}
        for revision, ratio in [(2, .25), (3, .7)]:
            top['instances'][0]['params']['ratio'] = ratio
            snap = c.post(path, json=dict(revision=revision - 1, config=config)).json()
            assert snap['revision'] == snap['designVersion'] == revision
            run = wait(c, task(c, snap))
            assert run['source'] == 'live' and run['projectId'] == first['projectId']
            assert run['revision'] == revision
            outputs = run['result']['coherent']['outputs']
            np.testing.assert_allclose([outputs[p]['power'] for p in ('OUT1', 'OUT2')],
                                       [1 - ratio, ratio], atol=1e-9, rtol=0)
            runs[revision] = (snap, run)

    with client(tmp_path) as c:
        assert c.get(path).json() == runs[3][0]
        assert c.get(path + '?revision=1').json() == first
        assert c.get(path + '/runs?revision=1').json() == []
        for revision, (snap, run) in runs.items():
            assert c.get(f'{path}?revision={revision}').json() == snap
            assert c.get(f'{path}/runs?revision={revision}').json() == [run]
        assert c.get(other).json() == saved
        assert c.get(other + '/runs').json() == []


def test_archive_restart(tmp_path):
    with client(tmp_path/'a') as c:
        config=c.get('templates/benes').json()
        config['test']['mode']='sweep'
        assert c.post('estimate',json=config).json()['records']==2016
        assert not c.app.state.scheduler.chip_jobs
        snap=c.post('projects',json=config).json()
        r=wait(c,task(c,snap))
        print('sweep',r['result']['execution'])
        package=c.get('projects/'+snap['projectId']+'/archive').json()
        print('archive bytes',len(json.dumps(package,ensure_ascii=False,separators=(',',':')).encode()))
        assert len(package['runs'])==1
    with client(tmp_path/'b') as c:
        for broken in [{},config,dict(package,solver='other'),dict(package,format='bad'),dict(package,checksum='bad')]:
            assert c.post('import',json=broken).status_code==422
        damaged=deepcopy(package)
        damaged['snapshot']['config']['design']['models'].pop(0)
        assert '模型' in c.post('import',json=damaged).text
        assert c.get('projects').json()==[]
        other=c.post('import',json=package).json()
        assert other['projectId']!=snap['projectId']
    with client(tmp_path/'b') as c:
        replay=wait(c,task(c,other))
        assert replay['source']=='live' and replay['origin']!=r['origin']
        a,b=r['result'],replay['result']
        for k in ('inputIds','outputIds','table'):
            assert a[k]==b[k]
        diff=np.max(np.abs(np.array([m['powers'] for m in a['matrices']])-np.array([m['powers'] for m in b['matrices']])))
        print('matrix max error',diff)
        assert diff<=1e-9


def test_cancel_retry_cache(tmp_path, monkeypatch):
    with client(tmp_path) as c:
        config=c.get('templates/benes').json()
        pid=(snap:=c.post('projects',json=config).json())['projectId']
        original=wait(c,task(c,snap))
        cache=wait(c,task(c,snap,False))
        assert cache['source']=='cache' and cache['origin']==original['taskId']
        for revision in range(2,6):
            if revision==2: config['test']['centerNm']=1551
            if revision==3: config['design']['models'][0]['params']['ratio']=.68
            if revision==4: config['control']['target']=[1,2,3,4]
            if revision==5: config['test'].update(mode='sweep',wavelengths=list(range(1200,1701)))
            snap=c.post('projects/'+pid,json=dict(revision=revision-1,config=config)).json()
            if revision<5:
                assert wait(c,task(c,snap,False))['source']=='live'
        path=task(c,snap)
        c.post(path+'/cancel')
        wait(c,path,'cancelled')
        with monkeypatch.context() as m:
            def fail(*args):
                raise ValueError('异常分支')
            m.setattr(chip_tasks,'simulate',fail)
            wait(c,task(c,snap),'failed')
        assert not c.get('projects/'+pid+'/runs?revision=5').json()
        assert wait(c,task(c,{**snap,'revision':1}))['result']['matrices']==original['result']['matrices']
        with monkeypatch.context() as m:
            old=chip_tasks.resources.snapshot(tmp_path)
            m.setattr(chip_tasks.resources,'snapshot',lambda _:old.model_copy(update={'availableBytes':2}))
            assert c.post('estimate',json=config).json()['issues'][0]['field']=='resources'
            assert c.post('tasks',json=dict(projectId=pid,revision=1,requestId='blocked')).status_code==422
