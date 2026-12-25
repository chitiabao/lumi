import gzip
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

import pytest
from fastapi import HTTPException

from backend.model_store import ChipModelStore
from engine.chip_evidence import _digest
from schema.chip import ChipExtraction, ChipLibraryEntry


def job(tid='a', **changes):
    request = dict(deviceProjectId='device', revision=1, taskId='source', structureVersion='v1',
                   id='dc', version='1', name='耦合器', wavelengths=[1550])
    return ChipExtraction(taskId=tid, requestId='request-' + tid, request={**request, **changes},
                          digest='preflight', status='queued', done=0, total=2)


@pytest.fixture
def preview():
    with gzip.open(Path(__file__).with_name('benes_v1.json.gz')) as stream:
        model = json.load(stream)['model']
    task = job()
    task.entry = ChipLibraryEntry(**task.request.model_dump(exclude={'revision', 'wavelengths', 'chipProjectId',
                                                                     'chipRevision', 'mergeVersion'}),
                                  model=model, structureDigest=_digest(model['calibration']['structure']), references=[])
    task.status = 'complete'
    task.done = task.total
    task.previewDigest = _digest(task.entry.model_dump())
    return task


def conflict(operation, *args):
    with pytest.raises(HTTPException) as error:
        operation(*args)
    assert error.value.status_code == 409


def test_concurrent_start_and_history(tmp_path):
    store = ChipModelStore(tmp_path)
    tasks = [job(str(i)).model_copy(update={'requestId': 'same'}) for i in range(4)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(store.start, tasks))
    first = results[0][0]
    assert sum(created for _, created in results) == 1
    assert all(saved == first for saved, _ in results)
    conflict(store.start, first.model_copy(update={'digest': 'changed'}))
    conflict(store.start, first.model_copy(update={'request': job(version='2').request}))
    store.start(job('b', revision=2))
    store.start(job('c', deviceProjectId='other'))
    store.start(job('d'))
    running = store.update(first.model_copy(update={'status': 'running', 'done': 1}))
    assert store.update(first) == running
    assert store.update(first.model_copy(update={'status': 'running'})) == running
    assert ChipModelStore(tmp_path).extractions('device', 1) == [job('d'), running]
    assert store.start(first) == (running, False)


def test_cancel_and_interrupt_protect_terminal_states(tmp_path):
    store = ChipModelStore(tmp_path)
    for tid in 'abcd':
        store.start(job(tid))
    for tid in 'ab':
        store.update(job(tid).model_copy(update={'status': 'running'}))
    cancelled = store.cancel('a')
    assert cancelled.status == 'cancelled' and store.cancel('a') == cancelled
    store.update(job('d').model_copy(update={'status': 'failed'}))
    store.interrupt_extractions()
    reopened = ChipModelStore(tmp_path)
    for tid, status in zip('abcd', ['cancelled', 'interrupted', 'interrupted', 'failed']):
        saved = reopened.extraction(tid)
        assert saved.status == status
        assert reopened.update(job(tid).model_copy(update={'status': 'complete'})) == saved
        assert reopened.cancel(tid) == saved
        conflict(reopened.publish, tid, 'invalid')
    assert reopened.list() == []


def test_publish_idempotent(tmp_path, preview):
    store = ChipModelStore(tmp_path)
    store.start(job())
    assert store.update(preview) == preview
    assert store.cancel('a') == store.update(job()) == preview
    conflict(store.publish, 'a', 'wrong')
    assert store.list() == []
    with ThreadPoolExecutor(max_workers=2) as pool:
        entries = list(pool.map(store.publish, ['a', 'a'], [preview.previewDigest] * 2))
    assert entries == [preview.entry] * 2
    assert store.list() == [preview.entry]
    assert store.update(preview).status == 'published'
    conflict(store.publish, 'a', 'wrong')
    assert ChipModelStore(tmp_path).extraction('a').status == 'published'


@pytest.mark.parametrize('change', ['preview', 'calibration', 'version'])
def test_publish_rejects_conflicts(tmp_path, preview, change):
    store = ChipModelStore(tmp_path)
    if change == 'preview':
        preview.entry.name = '改名'
    elif change == 'calibration':
        preview.entry.model.calibration['verified'] = False
        preview.previewDigest = _digest(preview.entry.model_dump())
        with pytest.raises(ValueError):
            store.put(preview.entry)
    else:
        store.put(preview.entry.model_copy(update={'name': '已有模型'}))
    before = store.list()
    store.start(preview)
    conflict(store.publish, 'a', preview.previewDigest)
    assert store.extraction('a') == preview
    assert store.list() == before


def test_publish_rolls_back_insert_on_status_failure(tmp_path, preview):
    store = ChipModelStore(tmp_path)
    store.start(preview)
    with closing(sqlite3.connect(store.path)) as db:
        db.execute("""CREATE TRIGGER fail_publish BEFORE UPDATE ON extractions
                      BEGIN SELECT RAISE(ABORT, 'status failed'); END""")
    with pytest.raises(sqlite3.IntegrityError, match='status failed'):
        store.publish('a', preview.previewDigest)
    assert store.list() == []
    assert store.extraction('a') == preview
