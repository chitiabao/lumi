import os
from time import sleep

import psutil
import pytest

from backend.tasks import Guard
from engine import resources
from engine.examples import splitter
from test_backend import client, terminal
from test_device_service import submit


def guarded_worker(job, messages, stop):
    if job['requestId'] == 'crash':
        os._exit(3)
    if job['requestId'] == 'next':
        messages.put(('failed', {'reason': '下一任务已启动'}))
        return
    if job['requestId'] == 'unresponsive':
        sleep(15)
    stop.wait(10)
    messages.put(('complete', {}))


def test_emergency_boundary_and_transient(tmp_path):
    c = splitter()
    host = resources.snapshot(tmp_path)
    host.availableBytes = host.diskFreeBytes = 10**10
    guard = Guard(resources.decide(c, host, resources.estimate(c)))
    for free in (999999999, 1000000000, 1, 10**10):
        guard.sample(host.model_copy(update={'availableBytes': free}), os.getpid())
        assert not guard.reason
    host.diskFreeBytes = 499999999
    guard.sample(host, os.getpid())
    guard.sample(host, os.getpid())
    assert '磁盘' in guard.reason and guard.peak > 0


def test_dequeue_refuses_before_spawn(tmp_path, monkeypatch):
    host = resources.snapshot(tmp_path)
    with client(tmp_path, guarded_worker) as c:
        calls = []

        def measured(_):
            calls.append(True)
            return host if len(calls) == 1 else host.model_copy(update={'availableBytes': 1})

        monkeypatch.setattr(resources, 'snapshot', measured)
        scheduler = c.app.state.scheduler
        monkeypatch.setattr(scheduler.context, 'Process', lambda **_: pytest.fail('复检失败禁止启动工作进程'))
        path = '/api/tasks/' + submit(c, splitter()).json()['taskId']
        assert terminal(c, path) == 'failed'
        assert '复检' in c.get(path).json()['reason'] and len(calls) == 2
        assert c.get(path + '/result').status_code == 409


@pytest.mark.parametrize('key', ['cooperative', 'unresponsive', 'crash'])
def test_guard_and_queue_recovery(tmp_path, monkeypatch, key):
    host = resources.snapshot(tmp_path)
    calls = []

    def measured(_):
        calls.append(True)
        return host if len(calls) <= 2 else host.model_copy(update={'availableBytes': 1})

    with client(tmp_path, guarded_worker) as c:
        original = {child.pid for child in psutil.Process().children()}
        monkeypatch.setattr(resources, 'snapshot', measured)
        path = '/api/tasks/' + submit(c, splitter(), key).json()['taskId']
        assert terminal(c, path) == 'failed'
        expected = '异常退出' if key == 'crash' else '资源保护停止'
        assert expected in c.get(path).json()['reason']
        assert c.get(path + '/result').status_code == 409
        assert not ({child.pid for child in psutil.Process().children()} - original)
        monkeypatch.setattr(resources, 'snapshot', lambda _: host)
        next_path = '/api/tasks/' + submit(c, splitter(), 'next').json()['taskId']
        assert terminal(c, next_path) == 'failed'
        assert '下一任务已启动' in c.get(next_path).json()['reason']
    with client(tmp_path) as c:
        assert terminal(c, path) == 'failed' and c.get(path + '/result').status_code == 409
