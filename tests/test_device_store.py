from fastapi.testclient import TestClient

from backend.main import create_app
from engine.examples import splitter


PROJECTS = '/api/devices/projects'
IMPORT = '/api/devices/import'


def client(root, examples=True):
    app = create_app(root) if examples else create_app(root, examples=root / 'empty')
    return TestClient(app, base_url='http://localhost')


def linked_config(c):
    result = c.get('/api/tasks/custom/result').json()
    return dict(config=result['config'], taskId=result['taskId'], structureVersion=result['structure']['version'])


def test_create_edit_reopen_restore_and_copy(tmp_path):
    with client(tmp_path) as c:
        assert c.get(PROJECTS).json() == []
        body = linked_config(c)
        first = c.post(PROJECTS, json=body).json()
        pid = first['projectId']
        path = f'{PROJECTS}/{pid}'
        assert first == dict(body, projectId=pid, revision=1, designVersion=1)
        assert c.get(path).json() == first
        changed = dict(body['config'], name='修改后的器件')
        second = c.post(path, json=dict(revision=1, config=changed)).json()
        assert second == dict(projectId=pid, revision=2, designVersion=2, config=changed)
        assert c.get(PROJECTS).json() == [dict(projectId=pid, revision=2, designVersion=2, name=changed['name'])]

    with client(tmp_path) as c:
        assert c.get(path).json() == second
        assert c.get(path + '?revision=1').json() == first
        assert c.get(path + '/structure?revision=1').json() == c.get('/api/tasks/custom/result').json()['structure']
        assert c.get(path + '/structure?revision=2').status_code == 404
        restored = c.post(path + '/restore', json=dict(revision=2, fromRevision=1)).json()
        assert restored == dict(first, revision=3, designVersion=3)
        history = c.get(path + '/history').json()
        assert [item['revision'] for item in history] == [3, 2, 1]
        assert history[0]['restoredFrom'] == 1 and history[0]['parent'] == 2
        assert history[1]['changes'] == ['config', 'task', 'structure']
        copy = c.post(path + '/copy', json=dict(revision=1, name='副本')).json()
        assert copy['projectId'] != pid
        assert copy == dict(projectId=copy['projectId'], revision=1, designVersion=1,
                            config=dict(body['config'], name='副本'))
        same = c.post(path + '/copy', json=dict(revision=3, name=body['config']['name'])).json()
        assert same == dict(first, projectId=same['projectId'])
        assert c.get(path).json() == restored


def test_missing_project_revision_and_conflicts(tmp_path):
    with client(tmp_path, examples=False) as c:
        config = splitter()
        first = c.post(PROJECTS, json=dict(config=config)).json()
        path = PROJECTS + '/' + first['projectId']
        edit = dict(config=config, revision=1)
        for missing in ['/missing', '/missing/history', '/missing/archive', '/full']:
            assert c.get(PROJECTS + missing).status_code == 404
        assert c.post(PROJECTS + '/missing', json=edit).status_code == 404
        assert c.get(path + '?revision=2').status_code == 404
        assert c.get(path + '/archive?revision=2').status_code == 404
        assert c.post(path + '/copy', json=dict(revision=2, name='副本')).status_code == 404
        assert c.post(path + '/restore', json=dict(revision=1, fromRevision=2)).status_code == 404
        assert c.post(path, json=edit).json() == dict(first, revision=2)
        for url, body in [(path, edit), (path + '/restore', dict(revision=1, fromRevision=1))]:
            conflict = c.post(url, json=body)
            assert conflict.status_code == 409
            assert conflict.json()['detail']['current'] == 2
        assert len(c.get(path + '/history').json()) == 2


def test_invalid_config_and_task_references(tmp_path):
    with client(tmp_path) as c:
        body = linked_config(c)
        config = body['config']
        first = c.post(PROJECTS, json=dict(config=config)).json()
        path = PROJECTS + '/' + first['projectId']
        for invalid in [
            {}, dict(config={}), dict(config=dict(config, gridNm='50')), dict(config=config, extra=True),
            dict(config=config, taskId='custom'), dict(config=config, structureVersion=body['structureVersion']),
            dict(body, taskId=1), dict(body, taskId='../custom'), dict(body, taskId='missing'),
            dict(body, taskId='equal'), dict(body, structureVersion=''), dict(body, structureVersion='wrong'),
            dict(body, config=dict(config, name='配置不一致')),
        ]:
            assert c.post(PROJECTS, json=invalid).status_code == 422
            assert c.post(path, json=dict(invalid, revision=1)).status_code == 422
        assert c.post(path, json=dict(body, revision='1')).status_code == 422
        assert c.post(path + '/copy', json=dict(revision=1, name='  ')).status_code == 422
        assert len(c.get(PROJECTS).json()) == 1
        assert c.get(path).json() == first
        saved = c.post(path, json=dict(body, revision=1)).json()
        assert saved == dict(first, **body, revision=2)


def test_archive_import_across_environments(tmp_path):
    with client(tmp_path) as c:
        body = linked_config(c)
        first = c.post(PROJECTS, json=body).json()
        path = PROJECTS + '/' + first['projectId']
        assert c.post(path, json=dict(config=body['config'], revision=1)).json()['revision'] == 2
        archive = c.get(path + '/archive?revision=1').json()
        assert archive['format'] == 'lumi-device-archive/1'
        assert archive['taskAvailable'] and archive['project'] == first
        local = c.post(IMPORT, json=archive).json()
        assert local['projectId'] != first['projectId']
        assert local == dict(first, projectId=local['projectId'])
        for invalid in [dict(archive, format='unsupported'), dict(archive, project=dict(first, config={}))]:
            assert c.post(IMPORT, json=invalid).status_code == 422

    with client(tmp_path, examples=False) as c:
        missing = c.get(path + '/archive?revision=1').json()
        assert not missing['taskAvailable'] and missing['message']
        assert missing['project'] == first

    with client(tmp_path / 'other', examples=False) as c:
        imported = c.post(IMPORT, json=archive).json()
        assert imported['projectId'] != first['projectId']
        assert imported == dict(projectId=imported['projectId'], config=body['config'], revision=1, designVersion=1)
        assert c.get(PROJECTS + '/' + imported['projectId']).json() == imported
        for field in ('taskId', 'structureVersion', 'designVersion'):
            incomplete = first.copy()
            incomplete.pop(field)
            assert c.post(IMPORT, json=dict(archive, project=incomplete)).status_code == 422
        assert len(c.get(PROJECTS).json()) == 1
