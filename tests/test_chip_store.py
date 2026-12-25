import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from backend.chip_store import ChipStore, Conflict
from backend.storage import Store
from schema.chip import ChipConfig, ChipRun


@pytest.fixture
def config():
    ports = [dict(id='a', direction='in'), dict(id='b', direction='out')]
    return ChipConfig(format='chip-v1', name='串联波导', design=dict(
        root='root', models=[dict(id='wg', kind='waveguide', version='1', ports=ports)],
        circuits=[dict(id='root', ports=ports, bindings={'a': 'x.a', 'b': 'y.b'},
                       instances=[dict(id='x', ref='wg'), dict(id='y', ref='wg')],
                       links=[dict(id='xy', source='x.b', target='y.a')])]))


def _run(snapshot, task_id):
    return ChipRun(taskId=task_id, projectId=snapshot.projectId, revision=snapshot.revision,
                   designVersion=snapshot.designVersion, solver='test-v1', source='live',
                   origin=task_id, result={'powers': [[0.5]], 'lossDb': 3.010299956639812})


def test_blank_template_save_as_and_reopen(tmp_path, config):
    device = Store(tmp_path)
    store = ChipStore(device.root)
    blank = store.create(ChipConfig(format='chip-v1', name='空白', design=dict(root='root', circuits=[], models=[])))
    first = store.create(config)
    config.design.circuits[0].instances[0].ref = 'missing'
    draft = store.save(first.projectId, 1, config)
    copy = store.save_as(first.projectId, 1, '副本')
    assert copy.config == first.config.model_copy(update={'name': '副本'})
    assert (copy.revision, copy.designVersion, copy.parent) == (1, 1, 0)
    reopened = ChipStore(tmp_path)
    assert reopened.list() == [dict(projectId=s.projectId, name=s.config.name, revision=s.revision,
                                    designVersion=s.designVersion) for s in (copy, draft, blank)]
    assert len({s.projectId for s in (blank, draft, copy)}) == 3
    for snapshot in (blank, first, draft, copy):
        assert reopened.get(snapshot.projectId, snapshot.revision) == snapshot
    assert reopened.get(first.projectId) == draft
    assert list(device.records()) == []
    assert ChipStore(tmp_path / 'other').list() == []
    for read in (reopened.get, reopened.history, reopened.runs):
        with pytest.raises(KeyError):
            read('missing')
    with pytest.raises(KeyError):
        reopened.get(blank.projectId, 2)


def test_change_categories_and_raw_data(tmp_path, config):
    store = ChipStore(tmp_path)
    head = store.create(config)
    project = head.projectId
    run = _run(head, 'raw')
    store.put_run(run)

    def save(change, version):
        nonlocal head
        head = store.save(project, head.revision, config)
        assert head.designVersion == version
        assert store.history(project)[0]['changes'] == [change]

    config.control.word = '1'
    save('control', 1)
    config.test.centerNm = 1549
    save('test', 1)
    config.rules.maxLossDb = 3.1
    save('rules', 1)
    loss = store.runs(project, 1)[0].result['lossDb']
    assert store.get(project, 1).config.rules.maxLossDb < loss <= head.config.rules.maxLossDb
    config.view['pan'] = [3, 5]
    save('view', 1)
    circuit = config.design.circuits[0]
    circuit.instances[0].name = '新名称'
    save('view', 1)
    circuit.instances.reverse()
    save('view', 1)
    circuit.links[0].target = 'x.a'
    save('design', 2)
    config.design.models[0].version = '2'
    save('design', 3)
    circuit.instances[0].params['lengthUm'] = 12
    save('design', 4)
    config.design.layout['path'] = [[0, 0], [1, 2]]
    save('design', 5)
    assert store.runs(project) == [run]
    assert store.runs(project, head.revision) == []


def test_concurrent_edit_and_restore(tmp_path, config):
    store = ChipStore(tmp_path)
    first = store.create(config)
    project = first.projectId
    ready = Barrier(2)

    def edit(length):
        editor = ChipStore(tmp_path)
        base = editor.get(project)
        base.config.design.circuits[0].links[0].lengthUm = length
        ready.wait(timeout=10)
        try:
            return editor.save(project, base.revision, base.config)
        except Conflict as error:
            return error.current

    with ThreadPoolExecutor(max_workers=2) as pool:
        answers = list(pool.map(edit, [1, 2]))
    winner = store.get(project)
    assert answers.count(2) == answers.count(winner) == 1
    assert winner.revision == winner.designVersion == 2
    run = _run(winner, 'winner')
    store.put_run(run)
    with pytest.raises(Conflict) as error:
        store.restore(project, 1, 1)
    assert error.value.current == 2
    with pytest.raises(KeyError):
        store.restore(project, 2, 9)
    restored = store.restore(project, 2, 1)
    assert restored.config == first.config
    assert (restored.revision, restored.designVersion, restored.parent) == (3, 3, 2)
    reopened = ChipStore(tmp_path)
    assert reopened.get(project) == restored
    assert reopened.get(project, 2) == winner
    assert reopened.runs(project, 2) == [run]
    history = reopened.history(project)
    assert [entry['revision'] for entry in history] == [3, 2, 1]
    assert history[0]['restoredFrom'] == 1


def test_runs_and_atomic_import(tmp_path, config):
    store = ChipStore(tmp_path)
    first = store.create(config)
    config.design.models[0].version = '2'
    second = store.save(first.projectId, 1, config)
    live = _run(second, 'live')
    cache = live.model_copy(update={'source': 'cache', 'taskId': 'cache'})
    with pytest.raises(KeyError):
        store.put_run(live.model_copy(update={'revision': 3}))
    with pytest.raises(ValueError):
        store.put_run(live.model_copy(update={'designVersion': 1}))
    for run in (live, cache):
        store.put_run(run)
    original = store.runs(first.projectId)
    assert original == [cache, live]
    before = store.list()
    bad = cache.model_copy(update={'result': {'power': float('nan')}})
    with pytest.raises(ValueError):
        store.import_project(config, [bad, live])
    assert store.list() == before
    imported = store.import_project(config, original)
    assert imported.projectId != first.projectId
    reopened = ChipStore(tmp_path)
    assert reopened.get(imported.projectId) == imported
    copies = reopened.runs(imported.projectId)
    assert len(copies) == 2
    assert len({r.taskId for r in original + copies}) == 4
    for new, old in zip(copies, original):
        assert new == old.model_copy(update={'taskId': new.taskId, 'projectId': imported.projectId,
                                             'revision': 1, 'designVersion': 1, 'source': 'archive'})
    assert [r.origin for r in copies] == [live.taskId, live.taskId]
    assert reopened.runs(first.projectId) == [cache, live]


def test_append_migration_and_exact_run(tmp_path, config):
    store = ChipStore(tmp_path)
    first = store.create(config)
    project = first.projectId
    original = _run(first, 'original')
    store.put_run(original)
    store.put_run(_run(first, 'later'))
    store.save(project, 1, config)
    other = store.create(config)
    with store._connection(write=True) as db:
        db.execute('DROP TABLE attempts')
        db.execute('DROP TABLE model_changes')
        db.execute('DROP TABLE baselines')

    store = ChipStore(tmp_path)
    assert store.get(project, 1) == first
    assert store.run(project, 1, 'original') == original
    for key in [(other.projectId, 1, 'original'), (project, 2, 'original'), (project, 1, 'missing')]:
        with pytest.raises(KeyError):
            store.run(*key)
    with store._connection(write=True) as db:
        db.execute("INSERT INTO baselines VALUES ('base', ?, 1, 'original', '{}')", (project,))
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO baselines VALUES ('duplicate', ?, 1, 'original', '{}')", (project,))
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO model_changes VALUES ('c', ?, 'base', 'req', 'digest', 1, '{}')",
                       (other.projectId,))
        db.execute("INSERT INTO model_changes VALUES ('c', ?, 'base', 'req', 'digest', 2, '{}')", (project,))
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO model_changes VALUES ('d', ?, NULL, 'req', 'digest', 2, '{}')", (project,))
    for field, value in [('projectId', other.projectId), ('revision', 2), ('taskId', 'later'), ('designVersion', 2)]:
        bad = original.model_copy(update={field: value})
        with store._connection(write=True) as db:
            db.execute("UPDATE runs SET data=? WHERE taskId='original'", (bad.model_dump_json(),))
        with pytest.raises(ValueError):
            store.run(project, 1, 'original')


def test_attempt_lookup_and_explicit_interruption(tmp_path, config):
    store = ChipStore(tmp_path)
    snapshot = store.create(config)
    project = snapshot.projectId
    active = ('queued', 'running', 'cancelling')
    terminal = ('complete', 'failed', 'cancelled', 'interrupted')
    insert = '''INSERT INTO attempts (attemptId, projectId, changeId, revision, requestId, requestDigest,
                                       taskId, status, mode, run)
                VALUES (?, ?, 'c', ?, ?, 'digest', ?, ?, 'fixed', ?)'''
    with store._connection(write=True) as db:
        db.execute("INSERT INTO model_changes VALUES ('c', ?, NULL, 'req', 'digest', 1, '{}')", (project,))
        for status in active + terminal:
            db.execute(insert, (status, project, 1, status, status, status, _run(snapshot, status).model_dump_json()))
        for revision, request, task in [(2, 'new', 'new'), (1, 'queued', 'new'), (1, 'new', 'queued')]:
            with pytest.raises(sqlite3.IntegrityError):
                db.execute(insert, ('new', project, revision, request, task, 'queued', None))

    reopened = ChipStore(tmp_path)
    assert reopened.runs(project) == []
    assert reopened.run(project, 1, 'complete') == _run(snapshot, 'complete')
    for status in active + terminal[1:]:
        with pytest.raises(KeyError):
            reopened.run(project, 1, status)

    def states():
        with reopened._connection() as db:
            return {row['attemptId']: (row['status'], row['reason']) for row in db.execute('SELECT * FROM attempts')}

    assert states() == {status: (status, '') for status in active + terminal}
    reopened.interrupt_attempts()
    after = states()
    for status in active:
        assert after[status][0] == 'interrupted' and after[status][1]
    for status in terminal:
        assert after[status] == (status, '')
    reopened.interrupt_attempts()
    assert states() == after
